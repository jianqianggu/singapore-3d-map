// Driving road routing via OSRM with straight-line haversine fallback.

function haversineKm([lng1, lat1], [lng2, lat2]) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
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

/**
 * Fetch driving route through 2+ [lng, lat] waypoints.
 * @param {[number, number][]} waypoints
 * @param {AbortSignal} [signal]
 */
export async function fetchRoute(waypoints, signal) {
  if (!Array.isArray(waypoints) || waypoints.length < 2) return null;
  const coords = waypoints.map(([lng, lat]) => `${lng.toFixed(6)},${lat.toFixed(6)}`).join(";");
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal });
    if (res.ok) {
      const data = await res.json();
      const route = data.routes?.[0];
      if (route?.geometry) {
        return {
          geometry: route.geometry,
          distanceKm: route.distance / 1000,
          durationMin: Math.max(Math.round(route.duration / 60), 2),
          fallback: false,
        };
      }
    }
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }
  return fallbackRoute(waypoints);
}
