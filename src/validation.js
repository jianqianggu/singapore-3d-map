import { inSingapore } from "./border.js";

// All charter times are Singapore wall times, including when the visitor is overseas.
export function singaporeNow(now = Date.now()) {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 16);
}

export function scheduleError({ date, time, mode, returnDate, returnTime }, now = singaporeNow()) {
  const pickup = date + "T" + time;
  if (pickup <= now) return "Choose a future pickup time (Singapore time).";
  if (mode === "twoway" && returnDate + "T" + returnTime <= pickup) {
    return "Return must be after pickup.";
  }
  return "";
}

export function passengerError(passengers, seats) {
  if (!Number.isInteger(passengers) || passengers < 1) return "Enter a whole number of passengers.";
  return passengers > seats ? `${passengers} passengers exceed the ${seats}-seater capacity.` : "";
}

export function stopsReady(stops, mode) {
  if (!stops[0]?.lngLat || !inSingapore(stops[0].lngLat)) return false;
  return stops.every(
    stop => (stop.lngLat && inSingapore(stop.lngLat)) || (mode === "disposal" && stop.role === "dropoff" && !stop.label.trim())
  );
}
