import { fetchJSON } from "./request.js?v=distance-1";
import { inSingapore } from "./border.js";
// Driving routes and a 100 m fare comparison via OSRM,
// strictly limited within Singapore's borders, with straight-line haversine fallback.

export function haversineKm([lng1, lat1], [lng2, lat2]) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function haversineMeters(a, b) {
  return haversineKm(a, b) * 1000;
}

/** Offset a [lng, lat] point by east/north metres using local equirectangular approximation. */
export function offsetLngLat([lng, lat], eastMeters, northMeters) {
  const dLat = northMeters / 111_320;
  const dLng = eastMeters / (111_320 * Math.cos((lat * Math.PI) / 180));
  return [lng + dLng, lat + dLat];
}

function fallbackRoute(waypoints) {
  let straightKm = 0;
  for (let i = 1; i < waypoints.length; i++) {
    straightKm += haversineKm(waypoints[i - 1], waypoints[i]);
  }
  const distanceKm = Math.max(straightKm * 1.3, 0.5);
  const durationMin = Math.max(Math.round((distanceKm / 38) * 60), 3);
  return {
    geometry: { type: "LineString", coordinates: waypoints },
    distanceKm,
    durationMin,
    fallback: true,
  };
}

// Only the pricing calculation can use this point. It never becomes a stop.
async function findFareReference(pickupLngLat, nextLngLat, signal) {
  const radiusMeters = 100;
  if (!inSingapore(pickupLngLat) || !inSingapore(nextLngLat)) return null;

  const candidates = [pickupLngLat];
  // 4 inner points at 45% radius + 8 outer points at 90% radius.
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    candidates.push(offsetLngLat(pickupLngLat, Math.cos(a) * radiusMeters * 0.45, Math.sin(a) * radiusMeters * 0.45));
  }
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    candidates.push(offsetLngLat(pickupLngLat, Math.cos(a) * radiusMeters * 0.9, Math.sin(a) * radiusMeters * 0.9));
  }

  const allPoints = [...candidates, nextLngLat];
  const destIdx = candidates.length;
  const sourcesParam = candidates.map((_, idx) => idx).join(";");
  const coords = allPoints.map(([lng, lat]) => `${lng.toFixed(6)},${lat.toFixed(6)}`).join(";");

  try {
    const url =
      `https://router.project-osrm.org/table/v1/driving/${coords}` +
      `?sources=${sourcesParam}&destinations=${destIdx}&annotations=distance,duration`;
    const data = await fetchJSON(url, signal, 2500);
    const baseDistM = data.distances?.[0]?.[0];
    const baseSnapped = data.sources?.[0]?.location;
    if (!Number.isFinite(baseDistM) || (Array.isArray(baseSnapped) && !inSingapore(baseSnapped))) return null;

    let best = null;
    for (let i = 1; i < candidates.length; i++) {
      const distM = data.distances?.[i]?.[0];
      const src = data.sources?.[i];
      const snapped = src?.location;
      if (!Number.isFinite(distM) || distM <= 0 || !Array.isArray(snapped) || snapped.length < 2) continue;
      if (!inSingapore(snapped)) continue;

      const offset = haversineMeters(pickupLngLat, snapped);
      if (!Number.isFinite(offset) || offset < 12 || offset > radiusMeters) continue;
      // Keep the existing minimum detour threshold, then take the shortest candidate.
      if (baseDistM - distM < Math.max(150, offset + 60)) continue;
      if (!best || distM < best.distM) best = { snapped, distM };
    }
    return best?.snapped ?? null;
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    return null;
  }
}

/**
 * Fetch driving route through 2+ [lng, lat] waypoints.
 * @param {[number, number][]} waypoints
 * @param {AbortSignal} [signal]
 */
export async function fetchRoute(waypoints, signal) {
  if (!Array.isArray(waypoints) || waypoints.length < 2 || !waypoints.every(inSingapore)) return null;
  const coords = waypoints.map(([lng, lat]) => `${lng.toFixed(6)},${lat.toFixed(6)}`).join(";");
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson`;
    const data = await fetchJSON(url, signal, 6000);
    const route = data.routes?.[0];
    if (route?.geometry?.type === "LineString" &&
        Array.isArray(route.geometry.coordinates) && route.geometry.coordinates.length >= 2 &&
        route.geometry.coordinates.every(p => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1])) &&
        Number.isFinite(route.distance) && route.distance > 0 &&
        Number.isFinite(route.duration) && route.duration >= 0) {
      const snappedInside = !Array.isArray(data.waypoints) ||
        data.waypoints.every(w => !w?.location || inSingapore(w.location));
      const pathInside = route.geometry.coordinates.every(inSingapore);
      if (!snappedInside || !pathInside) return null;
      return {
        geometry: route.geometry,
        distanceKm: route.distance / 1000,
        durationMin: Math.max(Math.round(route.duration / 60), 2),
        fallback: false,
      };
    }
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }
  return fallbackRoute(waypoints);
}

// The actual route owns the pickup, map geometry, distance and ETA. Reprice
// only when a complete road route through the same remaining stops is shorter.
export async function fetchQuoteRoute(waypoints, mode, signal) {
  const route = await fetchRoute(waypoints, signal);
  if (!route || route.fallback || mode === "disposal") return route;

  const reference = await findFareReference(waypoints[0], waypoints[1], signal);
  if (!reference) return route;
  const comparison = await fetchRoute([reference, ...waypoints.slice(1)], signal);
  if (!comparison || comparison.fallback || comparison.distanceKm >= route.distanceKm) return route;
  return { ...route, billableDistanceKm: comparison.distanceKm };
}
