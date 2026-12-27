import { fetchJSON } from "./request.js";
import { inSingapore } from "./border.js";
// Driving road routing and 100 m pickup-zone optimization via OSRM,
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

/** Build a GeoJSON Polygon approximating a circle of `radiusMeters` around `centerLngLat`. */
export function circlePolygon(centerLngLat, radiusMeters = 100, steps = 48) {
  const ring = [];
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    ring.push(offsetLngLat(centerLngLat, Math.cos(angle) * radiusMeters, Math.sin(angle) * radiusMeters));
  }
  return { type: "Polygon", coordinates: [ring] };
}

function fallbackRoute(waypoints) {
  let straightKm = 0;
  for (let i = 1; i < waypoints.length; i++) {
    straightKm += haversineKm(waypoints[i - 1], waypoints[i]);
  }
  const distanceKm = Math.max(straightKm * 1.3, 0.5);
  const durationMin = Math.max(Math.ceil((distanceKm / 38) * 60), 3);
  return {
    geometry: { type: "LineString", coordinates: waypoints },
    distanceKm,
    durationMin,
    fallback: true,
  };
}

/**
 * Sample road-snapped points within `radiusMeters` of `pickupLngLat` in a single OSRM Table call
 * to find a shorter driving route from a nearby pickup spot (e.g. avoiding a one-way loop or divided-road U-turn).
 * Returns null if the user's exact pin is already optimal or the service is unavailable.
 * @param {[number, number]} pickupLngLat
 * @param {[number, number]} nextLngLat
 * @param {number} [radiusMeters]
 * @param {AbortSignal} [signal]
 */
export async function findCheapestPickup(pickupLngLat, nextLngLat, radiusMeters = 100, signal) {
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
    const baseDurS = data.durations?.[0]?.[0] ?? 0;
    const baseSnapped = data.sources?.[0]?.location;
    if (!Number.isFinite(baseDistM) || (Array.isArray(baseSnapped) && !inSingapore(baseSnapped))) return null;

    let best = null;
    for (let i = 1; i < candidates.length; i++) {
      const distM = data.distances?.[i]?.[0];
      const durS = data.durations?.[i]?.[0] ?? 0;
      const src = data.sources?.[i];
      const snapped = src?.location;
      if (!Number.isFinite(distM) || !Array.isArray(snapped) || snapped.length < 2) continue;
      if (!inSingapore(snapped)) continue;

      const walkMeters = Math.round(haversineMeters(pickupLngLat, snapped));
      if (walkMeters < 12 || walkMeters > radiusMeters) continue;

      const savedMeters = baseDistM - distM;
      // Require genuinely meaningful detour reduction (more than just walking down a straight road).
      if (savedMeters < Math.max(150, walkMeters + 60)) continue;

      if (!best || distM < best.distM - 25 || (Math.abs(distM - best.distM) <= 25 && walkMeters < best.walkMeters)) {
        best = {
          snapped: [Number(snapped[0]), Number(snapped[1])],
          distM,
          durS,
          walkMeters,
          savedMeters,
          roadName: typeof src?.name === "string" ? src.name.trim() : "",
        };
      }
    }

    if (!best) return null;

    return {
      originalLngLat: pickupLngLat,
      optimizedLngLat: best.snapped,
      walkMeters: best.walkMeters,
      walkMin: Math.max(1, Math.round(best.walkMeters / 75)),
      savedMeters: Math.round(best.savedMeters),
      savedKm: best.savedMeters / 1000,
      savedDurationSec: Math.max(0, Math.round(baseDurS - best.durS)),
      roadName: best.roadName,
    };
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
        durationMin: Math.max(Math.ceil(route.duration / 60), 2),
        fallback: false,
      };
    }
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }
  return fallbackRoute(waypoints);
}
