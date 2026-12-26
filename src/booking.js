import { singaporeNow, scheduleError, passengerError, stopsReady } from "./validation.js";
import { CONFIG, resolveContact } from "./config.js";
import {
  addDays,
  describeTimingRate,
  formatDisplayDate,
  formatDisplayTime,
  formatShortDate,
  from12HourParts,
  parseIsoDate,
  renderDatePicker,
  renderTimePicker,
  to12HourParts,
  WHEEL_HOURS,
  WHEEL_MINUTES,
  WHEEL_PERIODS,
} from "./datetimePicker.js";
import { inSingapore, reverseGeocode, reverseGeocodeRoad, searchPlaces } from "./geocode.js";
import { estimateFare } from "./pricing.js";
import { fetchRoute, findCheapestPickup } from "./routing.js";

const MODES = [
  { id: "oneway", label: "One-way" },
  { id: "twoway", label: "Two-way" },
  { id: "multistop", label: "Multi-stop" },
  { id: "disposal", label: "Hourly" },
];

const MODE_NAMES = {
  oneway: "One-way Transfer",
  twoway: "Two-way (Return) Charter",
  multistop: "Multi-stop Charter",
  disposal: "Hourly Disposal",
};

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Draw each fleet size at a common scale and vary the passenger windows.
function vehicleIcon(seats) {
  const windows = seats === 13 ? 3 : seats === 23 ? 4 : 5;
  const width = 26 + windows * 8;
  const height = 16 + windows;
  return `<svg class="vehicle" width="70" height="38" viewBox="0 0 72 38" fill="none" aria-hidden="true">
    <g transform="translate(${(72-width)/2} 0)">
      <ellipse cx="${width/2}" cy="33" rx="${width/2}" ry="2" fill="currentColor" opacity=".1"/>
      <path d="M0 29V${33-height}q0-5 5-5h${width-20}q5 0 7 4l6 10q2 1 2 4v${height-18}H0Z" fill="currentColor" opacity=".16"/>
      <path d="M0 29V${33-height}q0-5 5-5h${width-20}q5 0 7 4l6 10q2 1 2 4v${height-18}H0Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
      <path d="M1 24h${width-3}" stroke="currentColor" stroke-width="1.5"/>
      ${Array.from({length: windows}, (_,i) => `<rect x="${4+8*i}" y="${31-height}" width="6.5" height="${height-11}" rx="1.4" fill="currentColor"/>`).join("")}
      <path d="M${width-19} ${31-height}h5q2 0 3 2l${(height-13)*0.58} ${height-13}h${-8-(height-13)*0.58}Z" fill="currentColor"/>
      ${[10,width-10].map(x=>`<circle cx="${x}" cy="29" r="4" fill="var(--card-solid)" stroke="currentColor" stroke-width="2"/><circle cx="${x}" cy="29" r="1.5" fill="currentColor"/>`).join("")}
    </g>
  </svg>`;
}

function defaultDateStr(offsetDays = 1) {
  return addDays(singaporeNow().slice(0, 10), offsetDays);
}

function makeStop(role) {
  return {
    id: Math.random().toString(36).slice(2, 9),
    role,
    label: "",
    lngLat: null,
  };
}

export function initBooking({ map, routeLayer, sheetEl, pickBannerEl }) {
  const recipient = resolveContact();
  const isDemo = !recipient.email && !recipient.whatsapp;
  if (isDemo) {
    sheetEl.querySelector("#booking-context").innerHTML =
      'Singapore demo · <a class="operator-link" href="/operators/">For bus operators ↗</a>';
  }
  const bodyEl = sheetEl.querySelector("#sheet-body");
  const stepsEl = sheetEl.querySelector("#sheet-steps");
  const collapseBtn = sheetEl.querySelector("#sheet-collapse");
  const grabberBtn = sheetEl.querySelector("#sheet-grabber");
  const bannerTextEl = pickBannerEl.querySelector("#pick-banner-text");
  const bannerCancelBtn = pickBannerEl.querySelector("#pick-banner-cancel");

  let todayIso = defaultDateStr(0);

  const initialState = () => ({
    step: 1,
    mode: "oneway",
    stops: [makeStop("pickup"), makeStop("dropoff")],
    date: defaultDateStr(1),
    time: "09:00",
    returnDate: defaultDateStr(1),
    returnTime: "18:00",
    hours: 4,
    vehicleId: CONFIG.fleet[0].id,
    passengers: 10,
    luggage: "",
    flight: "",
    notes: "",
    route: null,
    routing: false,
    pickupOptimization: null,
    useExactPickup: true,
    pickupZoneChecked: false,
    pickingIndex: null,
    openPicker: null,
    calView: null,
    collapsed: false,
    wasCollapsedBeforePick: false,
    statusMsg: "",
    copied: false,
  });
  const state = initialState();

  let routeAbort = null;
  let routeToken = 0;
  let searchAbort = null;
  let searchTimer = 0;
  let activeSearchIndex = null;
  let locating = 0;
  let lastStep = 0;
  let manualCopy = false;

  const isMobile = () => matchMedia("(max-width: 640px), (max-width: 780px) and (orientation: portrait)").matches;

  function setCollapsed(next) {
    state.collapsed = next;
    collapseBtn?.setAttribute("aria-label", next ? "Expand booking panel" : "Collapse booking panel");
    sheetEl.classList.toggle("is-collapsed", next);
    collapseBtn?.setAttribute("aria-expanded", String(!next));
    grabberBtn?.setAttribute("aria-expanded", String(!next));
  }

  collapseBtn?.addEventListener("click", () => setCollapsed(!state.collapsed));
  grabberBtn?.addEventListener("click", () => setCollapsed(!state.collapsed));

  function stopBadge(index) {
    const stop = state.stops[index];
    if (stop.role === "pickup") return "A";
    if (stop.role === "dropoff") return "B";
    let n = 0;
    for (let i = 0; i <= index; i++) {
      if (state.stops[i].role === "stop") n++;
    }
    return String(n);
  }

  function stopTitle(index) {
    const stop = state.stops[index];
    if (stop.role === "pickup") return "Pickup (A)";
    if (stop.role === "dropoff") return state.mode === "disposal" ? "Drop-off (B, optional)" : "Drop-off (B)";
    return `Stop ${stopBadge(index)}`;
  }

  // The sheet height is also the mobile attribution control's lower bound.
  new ResizeObserver(() => {
    document.documentElement.style.setProperty("--sheet-height", sheetEl.offsetHeight + "px");
  }).observe(sheetEl);
  let grabStart = null;
  grabberBtn.addEventListener("pointerdown", e => {
    grabStart = e.clientY;
    grabberBtn.setPointerCapture(e.pointerId);
  });
  grabberBtn.addEventListener("pointerup", e => {
    if (grabStart === null || Math.abs(e.clientY - grabStart) < 20) return;
    setCollapsed(e.clientY > grabStart);
    grabberBtn.addEventListener("click", e => e.stopImmediatePropagation(), {capture:true, once:true});
    grabStart = null;
  });
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (state.pickingIndex !== null) exitPickMode();
    if (state.openPicker) {
      const target = state.openPicker;
      state.openPicker = null;
      render();
      bodyEl.querySelector(`[data-open-picker="${target}"]`)?.focus();
    }
  });

  function validWaypoints() {
    return state.stops.filter((s) => Array.isArray(s.lngLat)).map((s) => s.lngLat);
  }

  function activeExtraStopsCount() {
    return state.stops.filter((s) => s.role === "stop" && Array.isArray(s.lngLat)).length;
  }

  function canProceedToEstimate() {
    if (state.routing || !stopsReady(state.stops, state.mode) || scheduleError(state)) return false;
    return Boolean(state.route) || (state.mode === "disposal" && validWaypoints().length === 1);
  }

  function canConfirm() {
    const bus = CONFIG.fleet.find(b => b.id === state.vehicleId);
    return canProceedToEstimate() && !passengerError(state.passengers, bus.seats);
  }

  function cancelSearch() {
    clearTimeout(searchTimer);
    searchAbort?.abort();
    activeSearchIndex = null;
  }

  function invalidateRoute() {
    ++routeToken;
    routeAbort?.abort();
    state.routing = false;
    state.copied = false;
    state.route = null;
    state.pickupOptimization = null;
    state.pickupZoneChecked = false;
    routeLayer.setRoute(null);
  }

  function computePickupSavings(vehicleId) {
    const opt = state.pickupOptimization;
    if (!opt || !state.route || state.mode === "disposal") return 0;
    const optKm = state.useExactPickup
      ? Math.max(0.1, state.route.distanceKm - opt.savedKm)
      : state.route.distanceKm;
    const origKm = state.useExactPickup
      ? state.route.distanceKm
      : state.route.distanceKm + opt.savedKm;
    const common = {
      mode: state.mode,
      hours: state.hours,
      stopCount: activeExtraStopsCount(),
      vehicleId,
      pickupTime: state.time,
      returnTime: state.returnTime,
    };
    const origTotal = estimateFare({ ...common, distanceKm: origKm }).total;
    const optTotal = estimateFare({ ...common, distanceKm: optKm }).total;
    return Math.max(0, origTotal - optTotal);
  }

  function resetPickupOptimization() {
    state.pickupOptimization = null;
    state.useExactPickup = true;
    state.pickupZoneChecked = false;
  }

  async function refreshRoute(shouldFit = true) {
    cancelSearch();
    invalidateRoute();
    // A different trip can produce a different suggested pickup.
    state.useExactPickup = true;
    routeLayer.setMarkers(state.stops, handleMarkerDrag);

    const pickupLngLat = state.stops[0]?.lngLat ?? null;
    const waypoints = validWaypoints();
    if (waypoints.length < 2 || !stopsReady(state.stops, state.mode)) {
      routeLayer.setPickupZone(pickupLngLat, { radiusMeters: 100 });
      render();
      if (shouldFit && waypoints.length === 1) routeLayer.fitRoute(waypoints);
      return;
    }

    routeAbort = new AbortController();
    const signal = routeAbort.signal;
    const token = routeToken;
    state.routing = true;
    state.pickupZoneChecked = false;
    routeLayer.setPickupZone(pickupLngLat, { radiusMeters: 100 });
    render();

    try {
      let opt = null;
      if (pickupLngLat && state.mode !== "disposal") {
        opt = await findCheapestPickup(pickupLngLat, waypoints[1], 100, signal);
        if (token !== routeToken) return;
      }
      state.pickupZoneChecked = Boolean(pickupLngLat && state.mode !== "disposal");
      state.pickupOptimization = opt
        ? {
            ...opt,
            optimizedLabel: opt.roadName || "nearby pickup point",
          }
        : null;

      const activeOpt = state.pickupOptimization && !state.useExactPickup ? state.pickupOptimization : null;
      const effectiveWaypoints = activeOpt ? [activeOpt.optimizedLngLat, ...waypoints.slice(1)] : waypoints;

      const route = await fetchRoute(effectiveWaypoints, signal);
      if (token !== routeToken) return;
      state.route = route;
      state.routing = false;
      if (!route) {
        state.statusMsg = "Buses only operate within Singapore's borders. Move pins onto Singapore roads.";
        routeLayer.setRoute(null);
        render();
        return;
      }

      routeLayer.setPickupZone(pickupLngLat, {
        radiusMeters: 100,
        optimizedLngLat: activeOpt?.optimizedLngLat ?? null,
        label: activeOpt?.optimizedLabel,
        walkMeters: activeOpt?.walkMeters,
      });
      routeLayer.setRoute(route?.geometry ?? null);
      render();
      if (shouldFit && route?.geometry?.coordinates?.length) {
        routeLayer.fitRoute([...waypoints, ...route.geometry.coordinates]);
      }

      if (state.pickupOptimization) {
        const target = state.pickupOptimization.optimizedLngLat;
        const resolved = await reverseGeocodeRoad(target, state.pickupOptimization.roadName, signal);
        if (
          token === routeToken &&
          state.pickupOptimization &&
          state.pickupOptimization.optimizedLngLat[0] === target[0] &&
          state.pickupOptimization.optimizedLngLat[1] === target[1]
        ) {
          state.pickupOptimization.optimizedLabel = resolved;
          if (!state.useExactPickup) {
            routeLayer.setPickupZone(pickupLngLat, {
              radiusMeters: 100,
              optimizedLngLat: target,
              label: resolved,
              walkMeters: state.pickupOptimization.walkMeters,
            });
          }
          render();
        }
      }
    } catch (err) {
      if (token !== routeToken || err?.name === "AbortError") return;
      state.routing = false;
      state.statusMsg = "Route unavailable. Adjust a pin to retry.";
      render();
    }
  }

  async function handleMarkerDrag(index, lngLat) {
    ++locating;
    if (!inSingapore(lngLat)) {
      state.statusMsg = "Buses only operate within Singapore's borders.";
      routeLayer.setMarkers(state.stops, handleMarkerDrag);
      render();
      return;
    }
    state.statusMsg = "";
    if (state.step > 1) state.step = 1;
    if (index === 0) resetPickupOptimization();
    state.stops[index].lngLat = lngLat;
    state.stops[index].label = `${lngLat[1].toFixed(5)}, ${lngLat[0].toFixed(5)}`;
    await refreshRoute(false);
    const name = await reverseGeocode(lngLat);
    if (state.stops[index]?.lngLat?.[0] === lngLat[0] && state.stops[index]?.lngLat?.[1] === lngLat[1]) {
      state.stops[index].label = name;
      render();
    }
  }

  function enterPickMode(index) {
    ++locating;
    cancelSearch();
    state.pickingIndex = index;
    state.openPicker = null;
    state.statusMsg = "";
    map.getCanvas().style.cursor = "crosshair";
    bannerTextEl.textContent = `Tap on the map to set ${stopTitle(index)}`;
    pickBannerEl.hidden = false;
    if (isMobile()) {
      state.wasCollapsedBeforePick = state.collapsed;
      setCollapsed(true);
    }
    routeLayer.beginPick();
    render();
  }

  function exitPickMode(restoreSheet = true) {
    if (state.pickingIndex === null) return;
    state.pickingIndex = null;
    map.getCanvas().style.cursor = "";
    pickBannerEl.hidden = true;
    if (restoreSheet && isMobile()) setCollapsed(state.wasCollapsedBeforePick);
    render();
  }

  bannerCancelBtn.addEventListener("click", () => exitPickMode(true));

  map.on("click", async (event) => {
    if (state.pickingIndex === null) return;
    const lngLat = [event.lngLat.lng, event.lngLat.lat];
    if (!inSingapore(lngLat)) {
      state.statusMsg = "Buses only operate within Singapore's borders. Tap inside Singapore.";
      exitPickMode(true);
      return;
    }
    const idx = state.pickingIndex;
    state.statusMsg = "";
    if (idx === 0) resetPickupOptimization();
    state.stops[idx].lngLat = lngLat;
    state.stops[idx].label = `${lngLat[1].toFixed(5)}, ${lngLat[0].toFixed(5)}`;
    exitPickMode(true);
    await refreshRoute(true);
    const label = await reverseGeocode(lngLat);
    if (state.stops[idx]?.lngLat?.[0] === lngLat[0] && state.stops[idx]?.lngLat?.[1] === lngLat[1]) {
      state.stops[idx].label = label;
      render();
    }
  });

  function useMyLocation() {
    if (!navigator.geolocation) {
      state.statusMsg = "Geolocation is not available in this browser.";
      render();
      return;
    }
    const locationRequest = ++locating;
    const pickup = state.stops[0];
    state.statusMsg = "Finding your location…";
    render();
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        if (locationRequest !== locating || state.stops[0] !== pickup) return;
        const lngLat = [pos.coords.longitude, pos.coords.latitude];
        if (!inSingapore(lngLat)) {
          state.statusMsg = "Buses only operate within Singapore's borders. Search or drop a pin in Singapore.";
          render();
          return;
        }
        state.statusMsg = "";
        resetPickupOptimization();
        state.stops[0].lngLat = lngLat;
        state.stops[0].label = `${lngLat[1].toFixed(5)}, ${lngLat[0].toFixed(5)}`;
        await refreshRoute(true);
        const label = await reverseGeocode(lngLat);
        if (locationRequest !== locating || state.stops[0] !== pickup || pickup.lngLat !== lngLat) return;
        pickup.label = label;
        render();
      },
      () => {
        if (locationRequest !== locating) return;
        state.statusMsg = "Could not read your location. Check browser permission.";
        render();
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  function cancelInteractions() {
    ++locating;
    cancelSearch();
    exitPickMode();
    state.statusMsg = "";
  }

  function setMode(mode) {
    cancelInteractions();
    if (state.mode === mode) return;
    const prevMode = state.mode;
    state.mode = mode;
    state.openPicker = null;
    if (mode !== "multistop" && state.stops.length > 2) {
      state.stops = [state.stops[0], state.stops[state.stops.length - 1]];
      refreshRoute(true);
    } else if ((prevMode === "disposal") !== (mode === "disposal") && validWaypoints().length >= 2) {
      refreshRoute(false);
    } else {
      render();
    }
  }

  function swapEndpoints() {
    cancelInteractions();
    const first = state.stops[0];
    const lastIdx = state.stops.length - 1;
    const last = state.stops[lastIdx];
    resetPickupOptimization();
    state.stops[0] = { ...last, role: "pickup" };
    state.stops[lastIdx] = { ...first, role: "dropoff" };
    refreshRoute(true);
  }

  function addIntermediateStop() {
    cancelInteractions();
    const extraCount = state.stops.filter((s) => s.role === "stop").length;
    if (extraCount >= 4) return;
    const insertAt = state.stops.length - 1;
    state.stops.splice(insertAt, 0, makeStop("stop"));
    refreshRoute(false);
    bodyEl.querySelector(`.stop-input[data-index="${insertAt}"]`)?.focus();
  }

  function removeStop(index) {
    cancelInteractions();
    if (state.stops[index]?.role !== "stop") return;
    state.stops.splice(index, 1);
    refreshRoute(true);
  }

  function formatSummary() {
    const fare = estimateFare({
      mode: state.mode,
      distanceKm: state.route?.distanceKm ?? 0,
      hours: state.hours,
      stopCount: activeExtraStopsCount(),
      vehicleId: state.vehicleId,
      pickupTime: state.time,
      returnTime: state.returnTime,
    });

    const lines = [`*${CONFIG.brand} — ${isDemo ? "Sample enquiry" : "Charter enquiry"}*`, `Mode: ${MODE_NAMES[state.mode]}`];
    state.stops.forEach((stop, index) => {
      if (!stop.lngLat && stop.role === "dropoff" && state.mode === "disposal") return;
      if (!stop.lngLat && stop.role === "stop") return;
      const badge = stopBadge(index);
      const roleLabel = stop.role === "pickup" ? "Pickup (A)" : stop.role === "dropoff" ? "Drop-off (B)" : `Stop ${badge}`;
      const coords = stop.lngLat ? ` (${stop.lngLat[1].toFixed(5)}, ${stop.lngLat[0].toFixed(5)})` : "";
      lines.push(`${roleLabel}: ${stop.label || "Selected point"}${coords}`);
    });

    if (state.pickupOptimization && !state.useExactPickup && state.mode !== "disposal") {
      const opt = state.pickupOptimization;
      const optCoords = ` (${opt.optimizedLngLat[1].toFixed(5)}, ${opt.optimizedLngLat[0].toFixed(5)})`;
      lines.push(
        `Alternative pickup requested, subject to approval (~${opt.walkMeters} m): ${opt.optimizedLabel}${optCoords}`
      );
    }

    const pickupBand =
      fare.pickupTiming.surcharge > 0
        ? `${fare.pickupTiming.shortLabel} +${fare.symbol}${fare.pickupTiming.surcharge}`
        : fare.pickupTiming.shortLabel;
    lines.push(`Pickup time: ${formatDisplayDate(state.date)} ${formatDisplayTime(state.time)} (${pickupBand})`);
    if (state.mode === "twoway" && fare.returnTiming) {
      const returnBand =
        fare.returnTiming.surcharge > 0
          ? `${fare.returnTiming.shortLabel} +${fare.symbol}${fare.returnTiming.surcharge}`
          : fare.returnTiming.shortLabel;
      lines.push(`Return time: ${formatDisplayDate(state.returnDate)} ${formatDisplayTime(state.returnTime)} (${returnBand})`);
    } else if (state.mode === "disposal") {
      lines.push(`Charter duration: ${state.hours} hours`);
    }

    if (state.route) {
      lines.push(`Route${state.route.fallback ? " (approx.)" : ""}: ${state.route.distanceKm.toFixed(1)} km (~${state.route.durationMin} min driving)`);
    }
    lines.push(`Bus: ${fare.vehicle.name} (up to ${fare.vehicle.seats} pax)`);
    lines.push(`Passengers: ${state.passengers || "-"}`);
    if (state.luggage.trim()) lines.push(`Luggage: ${state.luggage.trim()}`);
    if (state.flight.trim()) lines.push(`Flight: ${state.flight.trim()}`);
    if (state.notes.trim()) lines.push(`Notes: ${state.notes.trim()}`);
    lines.push(`Estimated fare: ${fare.symbol}${fare.total} ${fare.currency} (subject to operator confirmation)`);
    return lines.join("\n");
  }

  function renderStepsHeader() {
    const canAdvance = canProceedToEstimate();
    const labels = ["Route & Mode", "Bus & Price", "Review"];
    stepsEl.innerHTML = labels
      .map((label, idx) => {
        const num = idx + 1;
        const cls = num === state.step ? "is-active" : num < state.step ? "is-done" : "";
        const disabled = (num > 1 && !canAdvance) || (num === 3 && (state.step === 1 || !canConfirm()));
        const current = num === state.step ? 'aria-current="step"' : "";
        const tip = disabled && !canAdvance && !state.routing ? 'title="Set pickup and drop-off first"' : "";
        return `<button type="button" class="step-pill ${cls}" data-step="${num}" ${disabled ? "disabled" : ""} ${current} ${tip}><span>${num < state.step ? "✓" : num}</span>${label}</button>`;
      })
      .join("");

    stepsEl.querySelectorAll(".step-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const num = Number(btn.dataset.step);
        if (num === state.step || (num > 1 && !canProceedToEstimate()) || (num === 3 && !canConfirm())) return;
        exitPickMode(false);
        state.openPicker = null;
        state.step = num;
        if (num === 3) state.copied = false;
        render();
      });
    });
  }

  function buildPickupOptMarkup(vehicleId, compact = false) {
    const opt = state.pickupOptimization;
    if (!opt || state.mode === "disposal") return "";
    const sym = CONFIG.currencySymbol;
    const savedDollars = computePickupSavings(vehicleId);
    const benefit =
      savedDollars > 0
        ? `saves <strong>${sym}${savedDollars}</strong> (${opt.savedKm.toFixed(1)} km shorter)`
        : `avoids a <strong>${opt.savedMeters >= 1000 ? `${opt.savedKm.toFixed(1)} km` : `${opt.savedMeters} m`}</strong> detour`;

    if (state.useExactPickup) {
      if (compact) return "";
      return `
        <div class="pickup-opt pickup-opt--muted">
          <div class="pickup-opt-body">
            Using your pin. A nearby alternative at <strong>${esc(opt.optimizedLabel)}</strong> (~${opt.walkMeters} m away) ${benefit}. The operator must approve the pickup.
          </div>
          <div class="pickup-opt-actions">
            <button type="button" class="text-btn" data-action="zoom-pickup-zone">Zoom in</button>
            <button type="button" class="text-btn" data-action="toggle-pickup-opt">Try alternative</button>
          </div>
        </div>
      `;
    }

    return `
      <div class="pickup-opt ${compact ? "pickup-opt--compact" : ""}">
        <div class="pickup-opt-head">
          <strong>Alternative pickup · ~${opt.walkMeters} m away</strong>
          ${
            compact
              ? ""
              : `<button type="button" class="text-btn" data-action="zoom-pickup-zone">Zoom in</button>`
          }
        </div>
        <div class="pickup-opt-body">
          Requested <strong>${esc(opt.optimizedLabel)}</strong> instead. This ${benefit}. Subject to operator approval.
        </div>
        ${
          compact
            ? ""
            : `<div class="pickup-opt-actions">
                <button type="button" class="text-btn" data-action="toggle-pickup-opt">Keep exact pin</button>
              </div>`
        }
      </div>
    `;
  }

  async function toggleExactPickup() {
    const opt = state.pickupOptimization;
    const pickupLngLat = state.stops[0]?.lngLat;
    const waypoints = validWaypoints();
    if (!opt || !pickupLngLat || waypoints.length < 2) return;

    if (state.routing) return;
    state.step = 1;
    state.useExactPickup = !state.useExactPickup;
    const activeOpt = state.useExactPickup ? null : opt;
    const effectiveWaypoints = activeOpt ? [activeOpt.optimizedLngLat, ...waypoints.slice(1)] : waypoints;

    routeAbort?.abort();
    routeAbort = new AbortController();
    const token = ++routeToken;
    state.route = null;
    routeLayer.setRoute(null);
    state.routing = true;
    routeLayer.setPickupZone(pickupLngLat, {
      radiusMeters: 100,
      optimizedLngLat: activeOpt?.optimizedLngLat ?? null,
      label: activeOpt?.optimizedLabel,
      walkMeters: activeOpt?.walkMeters,
    });
    render();

    try {
      const route = await fetchRoute(effectiveWaypoints, routeAbort.signal);
      if (token !== routeToken) return;
      state.route = route;
      state.routing = false;
      if (!route) {
        state.statusMsg = "Buses only operate within Singapore's borders. Move pins onto Singapore roads.";
      }
      routeLayer.setRoute(route?.geometry ?? null);
      render();
      if (route?.geometry) routeLayer.fitRoute([...waypoints, ...route.geometry.coordinates]);
    } catch (err) {
      if (token !== routeToken || err?.name === "AbortError") return;
      state.routing = false;
      state.statusMsg = "Route unavailable. Adjust a pin to retry.";
      render();
    }
  }

  function attachPickupOptListeners() {
    bodyEl.querySelector('[data-action="toggle-pickup-opt"]')?.addEventListener("click", toggleExactPickup);
    bodyEl.querySelector('[data-action="zoom-pickup-zone"]')?.addEventListener("click", () => {
      const pickupLngLat = state.stops[0]?.lngLat;
      if (!pickupLngLat) return;
      const target = state.pickupOptimization?.optimizedLngLat
        ? [
            (pickupLngLat[0] + state.pickupOptimization.optimizedLngLat[0]) / 2,
            (pickupLngLat[1] + state.pickupOptimization.optimizedLngLat[1]) / 2,
          ]
        : pickupLngLat;
      routeLayer.pauseCamera();
      map.flyTo({ center: target, zoom: 17.2, bearing: 0, pitch: map.getPitch(), duration: 750 });
    });
  }

  function computeStep1Estimate(extraCount) {
    const smallBus = CONFIG.fleet[0];
    const smallFare = estimateFare({
      mode: state.mode,
      distanceKm: state.route?.distanceKm ?? 0,
      hours: state.hours,
      stopCount: extraCount > 0 ? activeExtraStopsCount() : 0,
      vehicleId: smallBus.id,
      pickupTime: state.time,
      returnTime: state.returnTime,
    });

    const totalTimingSurcharge =
      smallFare.pickupTiming.surcharge + (smallFare.returnTiming?.surcharge ?? 0);
    const sym = smallFare.symbol;
    const timingNote =
      totalTimingSurcharge > 0
        ? state.mode === "twoway" && smallFare.returnTiming
          ? `incl. +${sym}${totalTimingSurcharge} timing`
          : `incl. +${sym}${totalTimingSurcharge} ${smallFare.pickupTiming.shortLabel.toLowerCase()}`
        : "";

    let estTitle = `${smallBus.name} (from)`;
    let estSub = timingNote
      ? `Base ${sym}${smallBus.base} · ${timingNote} · +${sym}${smallBus.perKm.toFixed(2)}/km`
      : `Base ${sym}${smallBus.base} · +${sym}${smallBus.perKm.toFixed(2)}/km once A & B set`;
    let estPrice = `${sym}${smallFare.total}+`;

    if (state.routing) {
      estTitle = "Calculating route & 100 m pickup…";
      estSub = `${smallBus.name} · finding cheapest spot in 100 m`;
      estPrice = "…";
    } else if (state.mode === "disposal") {
      estTitle = `${smallBus.name} (est.)`;
      estSub = timingNote ? `${state.hours} hrs · ${timingNote}` : `${state.hours} hrs · standard rate`;
      estPrice = `${sym}${smallFare.total}`;
    } else if (state.route) {
      const approx = state.route.fallback ? " (est.)" : "";
      const multiplier = state.mode === "twoway" ? " each way" : "";
      const zoneNote =
        state.pickupOptimization && !state.useExactPickup
          ? " · closer pickup"
          : state.pickupZoneChecked
            ? " · 100 m zone checked"
            : "";
      const ratePart = timingNote ? ` · ${timingNote}` : "";
      estTitle = `${smallBus.name} (est.)`;
      estSub = `${state.route.distanceKm.toFixed(1)} km${multiplier} · ~${state.route.durationMin} min${approx}${ratePart}${zoneNote}`;
      estPrice = `${sym}${smallFare.total}`;
    }

    return { smallBus, smallFare, estTitle, estSub, estPrice };
  }

  function syncStep1TimingInPlace() {
    const extraCount = state.stops.filter((s) => s.role === "stop").length;
    const { smallFare, estTitle, estSub, estPrice } = computeStep1Estimate(extraCount);

    for (const [pickerKey, timeVal] of [
      ["pickup-time", state.time],
      ["return-time", state.returnTime],
    ]) {
      const trig = bodyEl.querySelector(`[data-open-picker="${pickerKey}"]`);
      if (!trig) continue;
      const valEl = trig.querySelector(".picker-value");
      if (valEl) valEl.textContent = formatDisplayTime(timeVal);
      const labelText = trig.previousElementSibling?.textContent ?? "";
      trig.setAttribute("aria-label", `${labelText} ${formatDisplayTime(timeVal)}`.trim());
    }

    const rateFoot = bodyEl.querySelector("[data-clock-rate]");
    if (rateFoot) {
      const activeTime = state.openPicker === "return-time" ? state.returnTime : state.time;
      const rate = describeTimingRate(activeTime);
      rateFoot.className = `clock-rate-foot clock-rate-foot--${rate.band}`;
      rateFoot.textContent = rate.text;
    }

    const estMain = bodyEl.querySelector(".live-estimate-main");
    if (estMain) {
      const strong = estMain.querySelector("strong");
      const span = estMain.querySelector("span");
      if (strong) strong.textContent = estTitle;
      if (span) span.textContent = estSub;
    }
    const priceEl = bodyEl.querySelector(".live-estimate-price");
    if (priceEl) priceEl.textContent = estPrice;

    const ready = canProceedToEstimate();
    const problem = scheduleError(state) || state.statusMsg;
    const errEl = bodyEl.querySelector("#step1-problem");
    if (errEl) {
      errEl.hidden = !problem;
      errEl.textContent = problem;
    }
    const nextBtn = bodyEl.querySelector("#to-step-2");
    if (nextBtn) {
      nextBtn.disabled = !ready;
      const nextLabel = state.routing
        ? "Calculating route…"
        : problem
          ? "See All Buses →"
          : state.mode === "disposal"
            ? "Set Pickup (A) to continue"
            : state.stops.some((s) => s.role === "stop" && !s.lngLat)
              ? "Set intermediate stops"
              : "Set Pickup (A) & Drop-off (B)";
      nextBtn.textContent = ready ? `See All Buses (from ${smallFare.symbol}${smallFare.total}) →` : nextLabel;
    }
    renderStepsHeader();
  }

  function renderStep1() {
    const modeTabs = MODES.map(
      (m) =>
        `<button type="button" class="mode-btn" data-mode="${m.id}" aria-pressed="${state.mode === m.id}">${m.label}</button>`
    ).join("");

    const stopRows = state.stops
      .map((stop, index) => {
        const badge = stopBadge(index);
        const isPicking = state.pickingIndex === index;
        const placeholder =
          stop.role === "pickup"
            ? "Pickup address or postal code"
            : stop.role === "dropoff"
              ? state.mode === "disposal"
                ? "Drop-off (optional for hourly)"
                : "Drop-off address or postal code"
              : `Intermediate stop ${badge}`;

        return `
          <div class="stop-row" data-index="${index}">
            <span class="stop-badge stop-badge--${stop.role}" aria-hidden="true">${badge}</span>
            <div class="stop-field">
              <input
                type="search"
                class="stop-input"
                data-index="${index}"
                value="${esc(stop.label)}"
                placeholder="${esc(placeholder)}"
                autocomplete="off"
                autocapitalize="off" enterkeyhint="search"
                role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="hits-${index}"
                spellcheck="false"
                aria-label="${esc(stopTitle(index))}"
              >
              <div class="suggestions" data-suggestions="${index}" id="hits-${index}" role="listbox" aria-label="${esc(stopTitle(index))}" hidden></div>
            </div>
            <div class="stop-actions">
              ${
                stop.role === "pickup"
                  ? `<button type="button" class="icon-btn" data-action="locate" title="Use my location" aria-label="Use my location">
                      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M20.5 3.5 3.8 10.4c-.8.3-.7 1.5.1 1.7l6.6 1.4 1.4 6.6c.2.8 1.4.9 1.7.1z" fill="currentColor"/></svg>
                    </button>`
                  : ""
              }
              <button type="button" class="icon-btn ${isPicking ? "is-active" : ""}" data-action="pick" data-index="${index}" title="Pick on map" aria-label="Pick ${esc(stopTitle(index))} on map">
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z" fill="currentColor"/></svg>
              </button>
              ${
                stop.role === "stop"
                  ? `<button type="button" class="icon-btn" data-action="remove-stop" data-index="${index}" title="Remove stop" aria-label="Remove stop">
                      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
                    </button>`
                  : ""
              }
            </div>
          </div>
        `;
      })
      .join("");

    const calIcon = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 2v4M16 2v4M3 9.5h18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
    const clockIcon = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 7v5l3.2 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

    const pickupDateView = state.calView ?? parseIsoDate(state.date);
    const pickupPopover =
      state.openPicker === "pickup-date"
        ? renderDatePicker({
            value: state.date,
            minDate: todayIso,
            viewYear: pickupDateView.year,
            viewMonth: pickupDateView.month,
            todayIso,
            target: "pickup-date",
          })
        : state.openPicker === "pickup-time"
          ? renderTimePicker({
              value: state.time,
              target: "pickup-time",
              label: "Pickup time",
            })
          : "";

    const returnDateView = state.calView ?? parseIsoDate(state.returnDate);
    const returnPopover =
      state.openPicker === "return-date"
        ? renderDatePicker({
            value: state.returnDate,
            minDate: state.date,
            viewYear: returnDateView.year,
            viewMonth: returnDateView.month,
            todayIso,
            target: "return-date",
          })
        : state.openPicker === "return-time"
          ? renderTimePicker({
              value: state.returnTime,
              target: "return-time",
              label: "Return time",
            })
          : "";

    const extraCount = state.stops.filter((s) => s.role === "stop").length;
    const scheduleExtra =
      state.mode === "twoway"
        ? `
          <div class="field-grid">
            <div class="field">
              <span>Return date</span>
              <button type="button" class="picker-trigger" data-open-picker="return-date" aria-expanded="${state.openPicker === "return-date"}">
                <span class="picker-value">${esc(formatShortDate(state.returnDate, todayIso))}</span>
                <span class="picker-icon">${calIcon}</span>
              </button>
            </div>
            <div class="field">
              <span>Return time</span>
              <button type="button" class="picker-trigger" data-open-picker="return-time" aria-expanded="${state.openPicker === "return-time"}">
                <span class="picker-value">${esc(formatDisplayTime(state.returnTime))}</span>
                <span class="picker-icon">${clockIcon}</span>
              </button>
            </div>
          </div>
          ${returnPopover}
        `
        : state.mode === "disposal"
          ? `
            <label class="field">
              <span>Charter duration (min 3 hrs)</span>
              <select id="disposal-hours">
                ${[3, 4, 5, 6, 8, 10, 12]
                  .map((h) => `<option value="${h}" ${state.hours === h ? "selected" : ""}>${h} hours</option>`)
                  .join("")}
              </select>
            </label>
          `
          : "";

    const { smallBus, smallFare, estTitle, estSub, estPrice } = computeStep1Estimate(extraCount);

    const liveEstimate = `
      <div class="live-estimate" aria-live="polite">
        ${vehicleIcon(smallBus.seats)}
        <div class="live-estimate-main">
          <strong>${esc(estTitle)}</strong>
          <span>${esc(estSub)}</span>
        </div>
        <div class="live-estimate-price">${esc(estPrice)}</div>
      </div>
    `;

    const ready = canProceedToEstimate();
    const problem = scheduleError(state) || state.statusMsg;
    const nextLabel = state.routing ? "Calculating route…" : problem ? "See All Buses →" :
      state.mode === "disposal" ? "Set Pickup (A) to continue" :
      state.stops.some(s => s.role === "stop" && !s.lngLat) ? "Set intermediate stops" : "Set Pickup (A) & Drop-off (B)";

    bodyEl.innerHTML = `
      <div class="mode-tabs" role="group" aria-label="Charter trip type">${modeTabs}</div>

      <div class="stops-list">${stopRows}</div>

      <div class="stop-toolbar">
        <button type="button" class="text-btn" id="swap-stops">⇅ Swap A &amp; B</button>
        ${isDemo && !state.stops.some(stop => stop.lngLat || stop.label) && state.mode === "oneway" ?
          '<button type="button" class="text-btn" id="sample-trip">Try a sample trip →</button>' : ""}
        ${
          state.mode === "multistop" && extraCount < 4
            ? `<button type="button" class="text-btn" id="add-stop">+ Add stop</button>`
            : ""
        }
      </div>

      <div class="field-grid">
        <div class="field">
          <span>Pickup date</span>
          <button type="button" class="picker-trigger" data-open-picker="pickup-date" aria-expanded="${state.openPicker === "pickup-date"}">
            <span class="picker-value">${esc(formatShortDate(state.date, todayIso))}</span>
            <span class="picker-icon">${calIcon}</span>
          </button>
        </div>
        <div class="field">
          <span>Pickup time</span>
          <button type="button" class="picker-trigger" data-open-picker="pickup-time" aria-expanded="${state.openPicker === "pickup-time"}">
            <span class="picker-value">${esc(formatDisplayTime(state.time))}</span>
            <span class="picker-icon">${clockIcon}</span>
          </button>
        </div>
      </div>
      ${pickupPopover}

      ${scheduleExtra}

      <p id="step1-problem" class="status-msg" role="alert" ${problem ? "" : "hidden"}>${esc(problem)}</p>
      ${buildPickupOptMarkup(smallBus.id)}
      ${liveEstimate}

      <button type="button" class="primary-btn" id="to-step-2" ${ready ? "" : "disabled"}>
        ${ready ? `See All Buses (from ${smallFare.symbol}${smallFare.total}) →` : nextLabel}
      </button>
    `;

    for (const button of bodyEl.querySelectorAll("[data-open-picker]")) {
      button.setAttribute("aria-label", button.previousElementSibling.textContent + " " + button.textContent.trim());
    }
    attachStep1Listeners();
  }

  function attachSearch(input) {
    const index = Number(input.dataset.index);
    const stop = state.stops[index];
    const box = bodyEl.querySelector(`[data-suggestions="${index}"]`);
    let items = [];
    let current = -1;
    function close() {
      items = [];
      current = -1;
      box.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      if (activeSearchIndex === index) cancelSearch();
    }
    function select(item) {
      if (!input.isConnected || !item) return;
      close();
      if (index === 0) resetPickupOptimization();
      Object.assign(stop, { label: item.label, lngLat: item.lngLat });
      state.statusMsg = "";
      input.blur();
      refreshRoute(true);
    }
    function display(results, message) {
      items = results;
      current = -1;
      box.hidden = false;
      input.setAttribute("aria-expanded", "true");
      box.innerHTML = items.length ? items.map((item, i) => `
        <button type="button" class="suggestion-item" role="option" aria-selected="false"
          tabindex="-1" id="hit-${index}-${i}" data-sugg="${i}">
          <strong>${esc(item.name)}</strong><span>${esc(item.subtitle)}</span>
        </button>`).join("") : `<div class="search-state" role="status">${message}</div>`;
    }
    function search(explicit = false) {
      close();
      const query = input.value.trim();
      if (query.length < 2) return;
      cancelSearch();
      activeSearchIndex = index;
      searchTimer = setTimeout(async () => {
        const controller = searchAbort = new AbortController();
        display([], "Searching…");
        const results = await searchPlaces(query, controller.signal, explicit).catch(() => []);
        if (controller.signal.aborted || !input.isConnected || activeSearchIndex !== index) return;
        display(results, explicit ? "No matches. Try a map pin." : "No matches. Press Enter to search again.");
      }, explicit ? 0 : 300);
    }
    box.onmousedown = event => event.preventDefault();
    box.onclick = event => {
      const button = event.target.closest("[data-sugg]");
      if (button) select(items[Number(button.dataset.sugg)]);
    };
    input.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (items.length) select(items[Math.max(0, current)]);
        else search(true);
      } else if (items.length && ["ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        const dir = event.key === "ArrowDown" ? 1 : -1;
        current = current < 0 ? (dir === 1 ? 0 : items.length - 1) : (current + dir + items.length) % items.length;
        const option = box.children[current];
        input.setAttribute("aria-activedescendant", option.id);
        Array.from(box.children).forEach(node => node.setAttribute("aria-selected", String(node === option)));
        option.scrollIntoView({block:"nearest"});
      }
    };
    input.oninput = () => {
      if (index === 0) ++locating;
      state.statusMsg = "";
      stop.label = input.value;
      const example = bodyEl.querySelector("#sample-trip");
      if (example) example.hidden = state.stops.some(s => s.label || s.lngLat);
      if (state.pickingIndex !== null) {
        state.pickingIndex = null;
        map.getCanvas().style.cursor = "";
        pickBannerEl.hidden = true;
        bodyEl.querySelector(".icon-btn.is-active")?.classList.remove("is-active");
      }
      if (stop.lngLat || state.routing || state.route) {
        stop.lngLat = null;
        if (index === 0) resetPickupOptimization();
        invalidateRoute();
        routeLayer.setPickupZone(state.stops[0].lngLat);
        routeLayer.setMarkers(state.stops, handleMarkerDrag);
        // The estimate and actions must be cleared without losing the cursor.
        render();
        return;
      }
      bodyEl.querySelector("#to-step-2").disabled = !canProceedToEstimate();
      renderStepsHeader();
      if (!input.matches(":focus")) return;
      search();
    };
    input.onfocus = () => { if (!stop.lngLat) search(); };
    input.onblur = () => {
      if (!input.isConnected || activeSearchIndex !== index) return;
      setTimeout(() => { if (input.isConnected && document.activeElement !== input) close(); }, 160);
    };
  }

  function attachStep1Listeners() {
    bodyEl.querySelector("#sample-trip")?.addEventListener("click", loadExample);
    bodyEl.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => setMode(btn.dataset.mode));
    });

    bodyEl.querySelector("#swap-stops")?.addEventListener("click", swapEndpoints);
    bodyEl.querySelector("#add-stop")?.addEventListener("click", addIntermediateStop);
    bodyEl.querySelector('[data-action="locate"]')?.addEventListener("click", useMyLocation);

    bodyEl.querySelectorAll('[data-action="pick"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.index);
        if (state.pickingIndex === idx) exitPickMode(true);
        else enterPickMode(idx);
      });
    });

    bodyEl.querySelectorAll('[data-action="remove-stop"]').forEach((btn) => {
      btn.addEventListener("click", () => removeStop(Number(btn.dataset.index)));
    });

    bodyEl.querySelectorAll(".stop-input").forEach(attachSearch);

    bodyEl.querySelectorAll("[data-open-picker]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.openPicker;
        if (state.openPicker === target) {
          state.openPicker = null;
        } else {
          state.openPicker = target;
          if (target === "pickup-date") state.calView = parseIsoDate(state.date);
          else if (target === "return-date") state.calView = parseIsoDate(state.returnDate);
        }
        render();
        if (state.openPicker) {
          bodyEl.querySelector(".picker-panel")?.scrollIntoView({ block: isMobile() ? "start" : "nearest", behavior: "smooth" });
        }
      });
    });

    bodyEl.querySelectorAll("[data-cal-month]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [y, m] = btn.dataset.calMonth.split("-").map(Number);
        state.calView = { year: y, month: m };
        render();
      });
    });

    bodyEl.querySelectorAll("[data-cal-nav]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const minDate = state.openPicker === "return-date" ? state.date : todayIso;
        const minP = parseIsoDate(minDate);
        const todayP = parseIsoDate(todayIso);
        const minYM = minP.year * 12 + (minP.month - 1);
        const maxYM = todayP.year * 12 + (todayP.month - 1) + 12;
        const cur = state.calView ?? minP;
        const nextYM = Math.min(Math.max(cur.year * 12 + (cur.month - 1) + Number(btn.dataset.calNav), minYM), maxYM);
        state.calView = { year: Math.floor(nextYM / 12), month: (nextYM % 12) + 1 };
        render();
      });
    });

    bodyEl.querySelectorAll("[data-pick-date]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const iso = btn.dataset.pickDate;
        if (state.openPicker === "return-date") {
          state.returnDate = iso;
        } else {
          state.date = iso;
          if (state.returnDate < state.date) state.returnDate = state.date;
        }
        state.openPicker = null;
        render();
      });
    });

    bodyEl.querySelectorAll("[data-close-picker]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.openPicker = null;
        render();
      });
    });

    const clockPanel = bodyEl.querySelector(".clock-picker");
    if (clockPanel) {
      const isReturn = clockPanel.dataset.pickerTarget === "return-time";
      const cols = {
        hour: clockPanel.querySelector('[data-wheel-col="hour"]'),
        minute: clockPanel.querySelector('[data-wheel-col="minute"]'),
        period: clockPanel.querySelector('[data-wheel-col="period"]'),
      };
      const lists = { hour: WHEEL_HOURS, minute: WHEEL_MINUTES, period: WHEEL_PERIODS };
      const getRowHeight = (col) => col?.querySelector(".wheel-item")?.offsetHeight || 38;

      const initParts = to12HourParts(isReturn ? state.returnTime : state.time);
      const initIndices = {
        hour: Math.max(0, WHEEL_HOURS.indexOf(initParts.hour12)),
        minute: Math.max(0, WHEEL_MINUTES.indexOf(initParts.minute)),
        period: Math.max(0, WHEEL_PERIODS.indexOf(initParts.period)),
      };

      const setColScrollImmediate = (col, idx) => {
        if (!col) return;
        col.scrollTop = idx * getRowHeight(col);
      };
      setColScrollImmediate(cols.hour, initIndices.hour);
      setColScrollImmediate(cols.minute, initIndices.minute);
      setColScrollImmediate(cols.period, initIndices.period);

      const readIndex = (key) => {
        const col = cols[key];
        if (!col) return 0;
        const max = lists[key].length - 1;
        return Math.min(max, Math.max(0, Math.round(col.scrollTop / getRowHeight(col))));
      };

      let rafId = 0;
      const syncFromWheels = () => {
        rafId = 0;
        const hi = readIndex("hour");
        const mi = readIndex("minute");
        const pi = readIndex("period");

        for (const [key, activeIdx] of [
          ["hour", hi],
          ["minute", mi],
          ["period", pi],
        ]) {
          cols[key]?.querySelectorAll(".wheel-item").forEach((el, idx) => {
            el.classList.toggle("is-selected", idx === activeIdx);
          });
        }

        const next = from12HourParts(WHEEL_HOURS[hi], WHEEL_MINUTES[mi], WHEEL_PERIODS[pi]);
        const prev = isReturn ? state.returnTime : state.time;
        if (next !== prev) {
          if (isReturn) state.returnTime = next;
          else state.time = next;
          syncStep1TimingInPlace();
        }
      };

      for (const key of ["hour", "minute", "period"]) {
        const col = cols[key];
        if (!col) continue;
        let dragged = false;

        col.addEventListener(
          "scroll",
          () => {
            if (!rafId) rafId = requestAnimationFrame(syncFromWheels);
          },
          { passive: true }
        );

        // Tap any visible item to glide it into the center selection band.
        col.addEventListener("click", (e) => {
          if (dragged) {
            dragged = false;
            return;
          }
          const item = e.target.closest(".wheel-item");
          if (!item) return;
          const idx = Number(item.dataset.wheelIdx);
          col.scrollTo({ top: idx * getRowHeight(col), behavior: "smooth" });
        });

        // Mouse click-and-drag support on desktop (touch uses native momentum scroll).
        col.addEventListener("pointerdown", (e) => {
          if (e.pointerType !== "mouse" || e.button !== 0) return;
          const startY = e.clientY;
          const startTop = col.scrollTop;
          dragged = false;
          col.classList.add("is-dragging");
          const onMove = (ev) => {
            const dy = ev.clientY - startY;
            if (Math.abs(dy) > 4) dragged = true;
            if (dragged) col.scrollTop = startTop - dy;
          };
          const onUp = () => {
            col.classList.remove("is-dragging");
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            window.removeEventListener("pointercancel", onUp);
            if (dragged) {
              const snapIdx = readIndex(key);
              col.scrollTo({ top: snapIdx * getRowHeight(col), behavior: "smooth" });
            }
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
          window.addEventListener("pointercancel", onUp);
        });

        // Keyboard ArrowUp / ArrowDown step smoothly by 1 slot.
        col.addEventListener("keydown", (e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          const curIdx = readIndex(key);
          const max = lists[key].length - 1;
          const nextIdx = Math.min(max, Math.max(0, curIdx + (e.key === "ArrowDown" ? 1 : -1)));
          col.scrollTo({ top: nextIdx * getRowHeight(col), behavior: "smooth" });
        });
      }
    }

    bodyEl.querySelector("#disposal-hours")?.addEventListener("change", (e) => {
      state.hours = Number(e.target.value);
      render();
    });

    bodyEl.querySelector("#to-step-2")?.addEventListener("click", () => {
      if (!canProceedToEstimate()) { render(); return; }
      state.openPicker = null;
      state.step = 2;
      render();
    });

    attachPickupOptListeners();
  }

  function renderStep2() {
    const distanceKm = state.route?.distanceKm ?? 0;
    const stopCount = activeExtraStopsCount();
    const quotes = CONFIG.fleet.map((bus) => ({
      bus,
      fare: estimateFare({
        mode: state.mode,
        distanceKm,
        hours: state.hours,
        stopCount,
        vehicleId: bus.id,
        pickupTime: state.time,
        returnTime: state.returnTime,
      }),
    }));
    const selected = quotes.find((q) => q.bus.id === state.vehicleId) ?? quotes[0];

    const sym = selected.fare.symbol;
    const depBadge =
      selected.fare.pickupTiming.surcharge > 0
        ? `${selected.fare.pickupTiming.shortLabel} +${sym}${selected.fare.pickupTiming.surcharge}`
        : selected.fare.pickupTiming.shortLabel;
    const timingLabel =
      state.mode === "twoway" && selected.fare.returnTiming
        ? `Depart ${formatDisplayTime(state.time)} (${depBadge}) · Return ${formatDisplayTime(state.returnTime)} (${selected.fare.returnTiming.surcharge > 0 ? `${selected.fare.returnTiming.shortLabel} +${sym}${selected.fare.returnTiming.surcharge}` : selected.fare.returnTiming.shortLabel})`
        : `Depart ${formatDisplayTime(state.time)} (${depBadge})`;

    const routeSummary =
      state.mode === "disposal"
        ? `${MODE_NAMES[state.mode]} · ${state.hours} hrs · ${timingLabel}`
        : `${MODE_NAMES[state.mode]} · ${distanceKm.toFixed(1)} km${state.route?.fallback ? " (approx.)" : ""} · ${timingLabel}`;

    const cardsHtml = quotes
      .map(
        ({ bus, fare }) => `
          <button type="button" class="bus-card ${bus.id === selected.bus.id ? "is-selected" : ""}" data-bus="${bus.id}" aria-pressed="${bus.id === selected.bus.id}">
            ${vehicleIcon(bus.seats)}
            <div class="bus-card-main">
              <strong>${esc(bus.name)}</strong>
              <span>Up to ${bus.seats} pax · ${esc(bus.luggage)}</span>
              <small>${esc(bus.desc)}</small>
            </div>
            <div class="bus-card-price">${fare.symbol}${fare.total}</div>
          </button>
        `
      )
      .join("");

    const breakdownHtml = selected.fare.items
      .map(
        (item) => `
          <div class="fare-row">
            <span>${esc(item.label)}</span>
            <span>${item.amount > 0 ? `${selected.fare.symbol}${item.amount}` : `${selected.fare.symbol}0`}</span>
          </div>
        `
      )
      .join("");

    const warning = passengerError(state.passengers, selected.bus.seats);

    bodyEl.innerHTML = `
      <div class="summary-bar">
        <span>${esc(routeSummary)}</span>
        <button type="button" class="text-btn" id="back-step-1">← Edit route</button>
      </div>

      ${buildPickupOptMarkup(selected.bus.id)}

      <div class="bus-list">${cardsHtml}</div>

      <div class="fare-box">
        ${breakdownHtml}
        <div class="fare-total">
          <span>Estimated Total (${selected.fare.currency})</span>
          <strong>${selected.fare.symbol}${selected.fare.total}</strong>
        </div>
        <p class="fare-note">The operator checks availability and confirms the final price.</p>
      </div>

      <div class="field-grid">
        <label class="field">
          <span>Passengers</span>
          <input type="number" id="pax-input" inputmode="numeric" min="1" max="${selected.bus.seats}" step="1" aria-describedby="pax-warning" value="${esc(state.passengers)}">
        </label>
        <label class="field">
          <span>Notes (optional)</span>
          <input type="text" id="notes-input" maxlength="500" value="${esc(state.notes)}" placeholder="e.g. child seats">
        </label>
      </div>
      <details class="trip-extras" ${state.luggage || state.flight ? "open" : ""}>
        <summary>Luggage &amp; flight details (optional)</summary>
        <div class="field-grid">
          <label class="field"><span>Luggage</span>
            <input id="luggage" maxlength="60" placeholder="e.g. 8 large bags" value="${esc(state.luggage)}">
          </label>
          <label class="field"><span>Flight number</span>
            <input id="flight" maxlength="18" placeholder="e.g. SQ 123" value="${esc(state.flight)}">
          </label>
        </div>
      </details>
      <p id="pax-warning" class="status-msg" role="alert" ${warning ? "" : "hidden"}>${esc(warning)}</p>
      ${state.routing || state.statusMsg ? `<p class="status-msg" role="status">${esc(state.routing ? "Calculating route…" : state.statusMsg)}</p>` : ""}
      <button type="button" class="primary-btn" id="to-step-3" ${canConfirm() ? "" : "disabled"}>
        ${state.routing ? "Calculating route…" : `Review request (${selected.fare.symbol}${selected.fare.total}) →`}
      </button>
    `;

    bodyEl.querySelector("#back-step-1")?.addEventListener("click", () => {
      state.step = 1;
      render();
    });

    bodyEl.querySelectorAll(".bus-card").forEach((card) => {
      card.addEventListener("click", () => {
        state.vehicleId = card.dataset.bus;
        render();
      });
    });

    bodyEl.querySelector("#pax-input")?.addEventListener("input", (e) => {
      state.passengers = e.target.value ? Number(e.target.value) : "";
      const message = passengerError(state.passengers, selected.bus.seats);
      const warn = bodyEl.querySelector("#pax-warning");
      warn.hidden = !message;
      warn.textContent = message;
      e.target.setAttribute("aria-invalid", String(Boolean(message)));
      bodyEl.querySelector("#to-step-3").disabled = !canConfirm();
      renderStepsHeader();
    });

    bodyEl.querySelector("#notes-input")?.addEventListener("input", (e) => {
      state.notes = e.target.value;
    });
    for (const key of ["luggage", "flight"]) {
      bodyEl.querySelector("#" + key).addEventListener("input", (e) => { state[key] = e.target.value; });
    }

    bodyEl.querySelector("#to-step-3")?.addEventListener("click", () => {
      if (!canConfirm()) { render(); return; }
      state.copied = false;
      state.step = 3;
      render();
    });

    attachPickupOptListeners();
  }

  function renderStep3() {
    const fare = estimateFare({
      mode: state.mode,
      distanceKm: state.route?.distanceKm ?? 0,
      hours: state.hours,
      stopCount: activeExtraStopsCount(),
      vehicleId: state.vehicleId,
      pickupTime: state.time,
      returnTime: state.returnTime,
    });
    const summaryText = formatSummary();
    const { whatsapp, email } = resolveContact();

    const stopsSummary = state.stops
      .map((s, idx) => (s.lngLat ? `<li><strong>${esc(stopBadge(idx))}</strong><span>${esc(s.label)}</span></li>` : ""))
      .join("");

    const waHref = whatsapp ? `https://wa.me/${whatsapp}?text=${encodeURIComponent(summaryText)}` : "";
    const emailSubject = `${CONFIG.brand}: ${MODE_NAMES[state.mode]} (${state.date})`;
    const mailHref = email ? `mailto:${email}?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(summaryText)}` : "";

    const depTag =
      fare.pickupTiming.surcharge > 0
        ? `${fare.pickupTiming.shortLabel} +${fare.symbol}${fare.pickupTiming.surcharge}`
        : fare.pickupTiming.shortLabel;
    const retTag =
      fare.returnTiming && fare.returnTiming.surcharge > 0
        ? `${fare.returnTiming.shortLabel} +${fare.symbol}${fare.returnTiming.surcharge}`
        : fare.returnTiming?.shortLabel;

    bodyEl.innerHTML = `
      <div class="confirm-card">
        <div class="confirm-head">
          ${vehicleIcon(fare.vehicle.seats)}
          <div>
            <strong>${esc(fare.vehicle.name)}</strong>
            <span>${esc(MODE_NAMES[state.mode])} · ${esc(formatDisplayDate(state.date))} ${esc(formatDisplayTime(state.time))} (${esc(depTag)})</span>
          </div>
          <div class="confirm-price">${fare.symbol}${fare.total}</div>
        </div>
        <ul class="confirm-stops">${stopsSummary}</ul>
        ${buildPickupOptMarkup(fare.vehicle.id, true)}
        ${state.mode === "twoway" ? `<p class="confirm-meta">Return: ${esc(formatDisplayDate(state.returnDate))} ${esc(formatDisplayTime(state.returnTime))} (${esc(retTag)})</p>` : ""}
        ${state.mode === "disposal" ? `<p class="confirm-meta">Duration: ${state.hours} hours</p>` : ""}
        ${state.route ? `<p class="confirm-meta">Route${state.route.fallback ? " (approx.)" : ""}: ${state.route.distanceKm.toFixed(1)} km (~${state.route.durationMin} min)</p>` : ""}
        <p class="confirm-meta">Passengers: ${state.passengers}${state.notes.trim() ? ` · ${esc(state.notes.trim())}` : ""}</p>
        ${state.luggage.trim() ? `<p class="confirm-meta">Luggage: ${esc(state.luggage.trim())}</p>` : ""}
        ${state.flight.trim() ? `<p class="confirm-meta">Flight: ${esc(state.flight.trim())}</p>` : ""}
      </div>

      <p class="enquiry-note">${isDemo
        ? 'Demo only. Nothing has been sent or reserved. Copy the sample to see what a dispatcher receives.'
        : 'Send your request for review. A booking requires confirmation from the operator.'}</p>
      <div class="handoff-actions">
        ${
          waHref
            ? `<a class="handoff-btn handoff-btn--wa" href="${esc(waHref)}" target="_blank" rel="noopener">Request via WhatsApp</a>`
            : ""
        }
        ${
          mailHref
            ? `<a class="handoff-btn handoff-btn--email" href="${esc(mailHref)}">Request via email</a>`
            : ""
        }
        <button type="button" class="secondary-btn" id="copy-summary">
          ${state.copied ? "Request copied" : "Copy request"}
        </button>
      </div>

      ${manualCopy ? `<textarea id="manual-summary" aria-label="Booking summary" readonly>${esc(summaryText)}</textarea>` : ""}

      <div class="step3-footer">
        <button type="button" class="text-btn" id="back-step-2">← Back</button>
        <button type="button" class="text-btn" id="new-booking">New request</button>
      </div>
    `;

    bodyEl.querySelector("#copy-summary")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(summaryText);
        state.copied = true;
        render();
      } catch {
        state.copied = false;
        manualCopy = true;
        render();
        bodyEl.querySelector("#manual-summary")?.select();
      }
    });

    bodyEl.querySelector("#back-step-2")?.addEventListener("click", () => {
      state.step = 2;
      render();
    });

    bodyEl.querySelector("#new-booking")?.addEventListener("click", () => {
      cancelInteractions();
      invalidateRoute();
      Object.assign(state, initialState());
      manualCopy = false;
      routeLayer.setPickupZone(null);
      routeLayer.setMarkers(state.stops, handleMarkerDrag);
      render();
      routeLayer.resetView();
    });
  }

  function render() {
    todayIso = defaultDateStr(0);
    if (state.step > 1 && scheduleError(state)) state.step = 1;
    if (state.step === 3 && !canConfirm()) state.step = 2;
    if (state.step !== 3) {
      manualCopy = false;
      state.copied = false;
    }
    const sameStep = lastStep === state.step;
    const active = document.activeElement;
    const focus = sameStep && bodyEl.contains(active) && active.matches("input") ? active : null;
    const scrollTop = sameStep ? bodyEl.scrollTop : 0;
    lastStep = state.step;
    sheetEl.dataset.step = String(state.step);
    cancelSearch();
    renderStepsHeader();
    if (state.step === 1) renderStep1();
    else if (state.step === 2) renderStep2();
    else renderStep3();
    bodyEl.scrollTop = scrollTop;
    if (focus) {
      const id = focus.id ? "#" + focus.id : `.stop-input[data-index="${focus.dataset.index}"]`;
      const next = bodyEl.querySelector(id);
      next?.focus({ preventScroll:true });
      if (next && focus.selectionStart !== null) next.setSelectionRange(focus.selectionStart, focus.selectionEnd);
    }
  }

  function loadExample() {
    // Only fixed public places. Links cannot supply addresses, rates or contacts.
    cancelInteractions();
    Object.assign(state, initialState(), {
      time: "14:00",
      stops: [
        { ...makeStop("pickup"), label: "Suntec Convention Centre", lngLat: [103.8571, 1.2936] },
        { ...makeStop("dropoff"), label: "Gardens by the Bay", lngLat: [103.8637, 1.2816] },
      ],
    });
    refreshRoute();
  }

  if (isDemo && new URLSearchParams(location.search).get("example") === "outing") loadExample();
  else render();
}
