// Pure SGD charter fare estimator across all 4 trip modes and 3 fleet tiers,
// including departure-time pricing bands (off-peak, peak, and late-night).

import { CONFIG } from "./config.js?v=distance-1";

/**
 * Classify a "HH:MM" 24-hour departure time into a pricing band.
 * @param {string} timeStr
 */
export function classifyDepartureTime(timeStr) {
  const peak = CONFIG.timing?.peakSurcharge ?? 15;
  const midnight = CONFIG.timing?.midnightSurcharge ?? 25;
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr ?? "").trim());
  if (!match) {
    return { band: "offpeak", label: "Off-peak", shortLabel: "Off-peak", surcharge: 0 };
  }
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return { band: "offpeak", label: "Off-peak", shortLabel: "Off-peak", surcharge: 0 };
  }
  const mins = h * 60 + m;
  if (mins >= 23 * 60 || mins < 7 * 60) {
    return { band: "midnight", label: "Late-night (23:00–07:00)", shortLabel: "Late-night", surcharge: midnight };
  }
  if ((mins >= 7 * 60 && mins < 9 * 60 + 30) || (mins >= 17 * 60 && mins < 20 * 60)) {
    const label = mins < 12 * 60 ? "Morning peak (07:00–09:30)" : "Evening peak (17:00–20:00)";
    const shortLabel = mins < 12 * 60 ? "Morning peak" : "Evening peak";
    return { band: "peak", label, shortLabel, surcharge: peak };
  }
  return { band: "offpeak", label: "Off-peak", shortLabel: "Off-peak", surcharge: 0 };
}

// Operator inputs multiply as integer tenths of a km × cents per km.
// Keep fractional tenths from routes; round only the final SGD charge.
function distanceCharge(km, centsPerKm) {
  return Math.round(km * 10 * centsPerKm / 1000);
}

/**
 * Estimate charter price in SGD.
 * A caller may supply its own fleet for a rate preview without changing the public configuration.
 * @param {{ mode: "oneway" | "twoway" | "multistop" | "disposal", distanceKm?: number, billableDistanceKm?: number, hours?: number, stopCount?: number, vehicleId?: string, pickupTime?: string, returnTime?: string }} params
 */
export function estimateFare({
  mode,
  distanceKm = 0,
  billableDistanceKm,
  hours = 3,
  stopCount = 0,
  vehicleId = "minibus13",
  pickupTime = "",
  returnTime = "",
}, fleet = CONFIG.fleet) {
  const vehicle = fleet.find((v) => v.id === vehicleId) ?? CONFIG.fleet[0];
  const sym = CONFIG.currencySymbol;
  const km = Math.max(0, Number(distanceKm) || 0);
  const extraStops = Math.max(0, Math.floor(Number(stopCount) || 0));
  const items = [];
  let distanceDiscount = 0;

  if (mode === "disposal") {
    const billableHours = Math.max(Math.round(Number(hours) || vehicle.minHours), vehicle.minHours);
    items.push({
      label: `Hourly charter (${billableHours}h × ${sym}${vehicle.perHour})`,
      amount: Math.round(billableHours * vehicle.perHour),
    });
  } else {
    const base = Math.round(vehicle.base);
    const centsPerKm = Math.round(vehicle.perKm * 100);
    const distance = distanceCharge(km, centsPerKm);
    if (mode === "twoway") {
      const legAmount = base + distance;
      items.push({ label: `Outbound transfer (${km.toFixed(1)} km)`, amount: legAmount });
      items.push({ label: `Return transfer (${km.toFixed(1)} km)`, amount: legAmount });
    } else {
      items.push({ label: "Base charter fee", amount: base });
      items.push({
        label: `Distance (${km.toFixed(1)} km × ${sym}${vehicle.perKm.toFixed(2)})`,
        amount: distance,
      });
    }

    // Keep the requested route on the breakdown; discount only the difference
    // between rounded distance charges for each leg.
    if (Number.isFinite(billableDistanceKm) && billableDistanceKm > 0 && billableDistanceKm < km) {
      const saving = distance - distanceCharge(billableDistanceKm, centsPerKm);
      distanceDiscount = mode === "twoway" ? 2 * saving : saving;
    }
  }
  if (extraStops > 0) {
    items.push({
      label: `Extra stops (${extraStops} × ${sym}${vehicle.extraStop})`,
      amount: Math.round(extraStops * vehicle.extraStop),
    });
  }
  if (distanceDiscount) items.push({ label: "Distance discount", amount: -distanceDiscount });

  const pickupTiming = classifyDepartureTime(pickupTime);
  if (pickupTiming.surcharge > 0) {
    items.push({
      label: `${pickupTiming.shortLabel} departure (${pickupTime})`,
      amount: Math.round(pickupTiming.surcharge),
    });
  } else if (pickupTime) {
    items.push({
      label: `Off-peak departure (${pickupTime})`,
      amount: 0,
    });
  }

  let returnTiming = null;
  if (mode === "twoway") {
    returnTiming = classifyDepartureTime(returnTime);
    if (returnTiming.surcharge > 0) {
      items.push({
        label: `${returnTiming.shortLabel} return (${returnTime})`,
        amount: Math.round(returnTiming.surcharge),
      });
    } else if (returnTime) {
      items.push({
        label: `Off-peak return (${returnTime})`,
        amount: 0,
      });
    }
  }

  const total = items.reduce((sum, item) => sum + item.amount, 0);
  return {
    total,
    distanceDiscount,
    currency: CONFIG.currency,
    symbol: sym,
    items,
    vehicle,
    pickupTiming,
    returnTiming,
  };
}
