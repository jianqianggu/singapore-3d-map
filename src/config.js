// Operator configuration, fleet, and SGD rate card for SG Bus Charter.
// Edit `whatsapp` / `email` below to enable one-tap booking handoff.

export const CONFIG = {
  brand: "SG Bus Charter",
  // Digits only with country code, e.g. "6591234567". Leave blank to hide WhatsApp handoff.
  whatsapp: "",
  // Operator booking email, e.g. "bookings@offline.sg". Leave blank to hide Email handoff.
  email: "",
  currency: "SGD",
  currencySymbol: "S$",
  timing: {
    peakSurcharge: 15,      // 07:00–09:29 and 17:00–19:59
    midnightSurcharge: 25,  // 23:00–06:59
  },
  fleet: [
    {
      id: "minibus13",
      name: "13-Seater Minibus",
      seats: 13,
      luggage: "10 bags",
      desc: "Toyota HiAce · Small groups & airport runs",
      base: 55,
      perKm: 1.5,
      perHour: 65,
      extraStop: 15,
      minHours: 3,
    },
    {
      id: "midibus23",
      name: "23-Seater Midibus",
      seats: 23,
      luggage: "16 bags",
      desc: "Mid-size coach · Corporate & family outings",
      base: 75,
      perKm: 2.0,
      perHour: 85,
      extraStop: 20,
      minHours: 3,
    },
    {
      id: "coach45",
      name: "45-Seater Coach",
      seats: 45,
      luggage: "35 bags",
      desc: "Full coach · Events, schools & large groups",
      base: 110,
      perKm: 2.8,
      perHour: 115,
      extraStop: 25,
      minHours: 3,
    },
  ],
};

/** Resolve operator contact settings, allowing ?wa=... and ?email=... URL overrides. */
export function resolveContact() {
  const params = typeof location !== "undefined" ? new URLSearchParams(location.search) : null;
  const rawWa = params?.get("wa") || CONFIG.whatsapp || "";
  const rawEmail = params?.get("email") || CONFIG.email || "";
  return {
    whatsapp: rawWa.replace(/\D/g, ""),
    email: rawEmail.trim(),
  };
}
