import { fetchJSON } from "./request.js?v=distance-1";
import { SG_BOUNDS, inSingapore } from "./border.js";
// Singapore place search (Photon primary + Nominatim fallback) and reverse geocoding.

export { SG_BOUNDS, inSingapore };

function formatPhotonFeature(feature) {
  const coords = feature?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const p = feature.properties ?? {};
  if (p.countrycode && String(p.countrycode).toUpperCase() !== "SG") return null;
  const lngLat = [Number(coords[0]), Number(coords[1])];
  if (!inSingapore(lngLat)) return null;

  const streetLine = [p.housenumber, p.street].filter(Boolean).join(" ");
  const name = p.name || streetLine || p.district || p.suburb || "Singapore";
  const area = [streetLine && streetLine !== name ? streetLine : null, p.district || p.suburb, p.postcode]
    .filter(Boolean)
    .join(", ");
  const subtitle = area || "Singapore";
  const label = area && (!p.postcode || !name.includes(p.postcode)) ? `${name}, ${subtitle}` : name;
  return { name, subtitle, label, lngLat };
}

function formatNominatimItem(item) {
  const a = item.address ?? {};
  if (a.country_code && String(a.country_code).toLowerCase() !== "sg") return null;
  const lngLat = [Number(item.lon), Number(item.lat)];
  if (!inSingapore(lngLat)) return null;
  const primary = item.name || [a.house_number, a.road].filter(Boolean).join(" ") || a.suburb || item.display_name.split(",")[0];
  const rest = [
    a.road && a.road !== primary ? a.road : null,
    a.suburb || a.neighbourhood || a.city_district,
    a.postcode,
  ]
    .filter(Boolean)
    .join(", ");
  const subtitle = rest || "Singapore";
  const label = rest ? `${primary}, ${rest}` : primary;
  return { name: primary, subtitle, label, lngLat };
}

/**
 * Search Singapore addresses, postal codes, and landmarks.
 * @param {string} query
 * @param {AbortSignal} [signal]
 */
export async function searchPlaces(query, signal, explicit = false) {
  const q = query.trim();
  if (q.length < 2) return [];

  try {
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=1.35&lon=103.82&bbox=103.56,1.12,104.14,1.48&limit=10`;
    const data = await fetchJSON(url, signal, 3500);
    const hits = (data.features ?? []).map(formatPhotonFeature).filter(Boolean).slice(0, 6);
    if (hits.length) return hits;
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }

  if (!explicit) return [];
  try {
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&countrycodes=sg&format=json&addressdetails=1&limit=6`;
    const data = await fetchJSON(url, signal);
    return (Array.isArray(data) ? data : []).map(formatNominatimItem).filter(Boolean);
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }

  return [];
}

/**
 * Reverse geocode [lng, lat] to a concise Singapore label.
 * @param {[number, number]} lngLat
 * @param {AbortSignal} [signal]
 */
export async function reverseGeocode([lng, lat], signal) {
  const fallback = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&zoom=18`;
    const data = await fetchJSON(url, signal);
    const a = data.address ?? {};
    const road = [a.house_number, a.road].filter(Boolean).join(" ");
    const name = data.name || road || a.amenity || a.building || a.suburb || a.neighbourhood;
    const area = [road && road !== name ? road : null, a.suburb || a.neighbourhood || a.city_district, a.postcode]
      .filter(Boolean)
      .join(", ");
    if (name && area) return `${name}, ${area}`;
    return name || area || fallback;
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    return fallback;
  }
}

/**
 * Reverse geocode a roadside bus pickup point at street level (avoiding indoor/underground shop POIs).
 * @param {[number, number]} lngLat
 * @param {string} [preferredRoad]
 * @param {AbortSignal} [signal]
 */
export async function reverseGeocodeRoad([lng, lat], preferredRoad = "", signal) {
  const fallback = preferredRoad || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&zoom=17`;
    const data = await fetchJSON(url, signal);
    const a = data.address ?? {};
    const road = preferredRoad || a.road || a.pedestrian || a.suburb || a.neighbourhood;
    const area = [a.suburb || a.neighbourhood || a.city_district, a.postcode]
      .filter((part) => part && part !== road)
      .join(", ");
    if (road && area) return `${road}, ${area}`;
    return road || area || fallback;
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    return fallback;
  }
}
