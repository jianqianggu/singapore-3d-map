import { inSingapore } from "./border.js";

// All charter times are Singapore wall times, including when the visitor is overseas.
export function singaporeNow(now = Date.now()) {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 16);
}

export function scheduleError({ date, time, mode, returnDate, returnTime, route, hours }, now = singaporeNow()) {
  const pickup = date + "T" + time;
  if (pickup <= now) return "Choose a future pickup time (Singapore time).";
  const driveMin = route?.durationMin ?? 0;
  if (mode === "twoway") {
    const back = returnDate + "T" + returnTime;
    if (back <= pickup) return "Return must be after pickup.";
    if (Date.parse(back + "+08:00") - Date.parse(pickup + "+08:00") < driveMin * 60000) {
      return "Choose a return time after the estimated outbound journey.";
    }
  }
  if (mode === "disposal" && hours * 60 < driveMin) {
    return `Allow at least ${Math.ceil(driveMin / 60)} hours for this route.`;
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
