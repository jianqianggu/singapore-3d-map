// Pure SGD charter fare estimator across all 4 trip modes and 3 fleet tiers,
// including departure-time pricing bands (off-peak, peak, and late-night).

import { CONFIG } from "./config.js?v=one-hour";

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

// Each transfer costs one hourly block. Only explicit hourly hire uses
// a selected number of hours. Route distance and ETA are informational.
export function estimateFare({
  mode,
  hours = 1,
  stopCount = 0,
  vehicleId = "minibus13",
  pickupTime = "",
  returnTime = "",
}, fleet = CONFIG.fleet) {
  const vehicle = fleet.find(v => v.id === vehicleId) ?? fleet[0];
  const sym = CONFIG.currencySymbol;
  const blocksPerLeg = mode === "disposal" ? Math.max(1, Math.ceil(Number(hours) || 1)) : 1;
  const legs = mode === "twoway" ? 2 : 1;
  const extraStops = Math.max(0, Math.floor(Number(stopCount) || 0));
  const items = [];
  const rate = `${blocksPerLeg} h × ${sym}${vehicle.perHour}`;
  const legNames = legs === 2 ? ["Outbound", "Return"] : [mode === "disposal" ? "Hourly hire" : "Trip"];
  for (const label of legNames) {
    items.push({ label: `${label} (${rate})`, amount: blocksPerLeg * vehicle.perHour });
  }
  if (extraStops > 0) {
    items.push({
      label: `Extra stops (${extraStops} × ${sym}${vehicle.extraStop})`,
      amount: extraStops * vehicle.extraStop,
    });
  }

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
    blocksPerLeg,
    legs,
    currency: CONFIG.currency,
    symbol: sym,
    items,
    vehicle,
    pickupTiming,
    returnTiming,
  };
}
