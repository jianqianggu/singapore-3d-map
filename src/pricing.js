// Pure SGD charter fare estimator across all 4 trip modes and 3 fleet tiers.

import { CONFIG } from "./config.js";

/**
 * Estimate charter price in SGD.
 * @param {{ mode: "oneway" | "twoway" | "multistop" | "disposal", distanceKm?: number, hours?: number, stopCount?: number, vehicleId?: string }} params
 */
export function estimateFare({ mode, distanceKm = 0, hours = 3, stopCount = 0, vehicleId = "minibus13" }) {
  const vehicle = CONFIG.fleet.find((v) => v.id === vehicleId) ?? CONFIG.fleet[0];
  const sym = CONFIG.currencySymbol;
  const km = Math.max(0, Number(distanceKm) || 0);
  const extraStops = Math.max(0, Math.floor(Number(stopCount) || 0));
  const items = [];

  if (mode === "disposal") {
    const billableHours = Math.max(Math.round(Number(hours) || vehicle.minHours), vehicle.minHours);
    items.push({
      label: `Hourly charter (${billableHours}h × ${sym}${vehicle.perHour})`,
      amount: Math.round(billableHours * vehicle.perHour),
    });
    if (extraStops > 0) {
      items.push({
        label: `Extra stops (${extraStops} × ${sym}${vehicle.extraStop})`,
        amount: Math.round(extraStops * vehicle.extraStop),
      });
    }
  } else if (mode === "twoway") {
    const legAmount = Math.round(vehicle.base + km * vehicle.perKm);
    items.push({
      label: `Outbound transfer (${km.toFixed(1)} km)`,
      amount: legAmount,
    });
    items.push({
      label: `Return transfer (${km.toFixed(1)} km)`,
      amount: legAmount,
    });
    if (extraStops > 0) {
      items.push({
        label: `Extra stops (${extraStops} × ${sym}${vehicle.extraStop})`,
        amount: Math.round(extraStops * vehicle.extraStop),
      });
    }
  } else {
    items.push({
      label: "Base charter fee",
      amount: Math.round(vehicle.base),
    });
    items.push({
      label: `Distance (${km.toFixed(1)} km × ${sym}${vehicle.perKm.toFixed(2)})`,
      amount: Math.round(km * vehicle.perKm),
    });
    if (extraStops > 0) {
      items.push({
        label: `Extra stops (${extraStops} × ${sym}${vehicle.extraStop})`,
        amount: Math.round(extraStops * vehicle.extraStop),
      });
    }
  }

  const total = items.reduce((sum, item) => sum + item.amount, 0);
  return {
    total,
    currency: CONFIG.currency,
    symbol: sym,
    items,
    vehicle,
  };
}
