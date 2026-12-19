import { CONFIG, resolveContact } from "./config.js";
import {
  addDays,
  formatDisplayDate,
  parseIsoDate,
  periodForTime,
  renderDatePicker,
  renderTimePicker,
} from "./datetimePicker.js";
import { inSingapore, reverseGeocode, reverseGeocodeRoad, searchPlaces } from "./geocode.js";
import { classifyDepartureTime, estimateFare } from "./pricing.js";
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

function defaultDateStr(offsetDays = 1) {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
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
  const bodyEl = sheetEl.querySelector("#sheet-body");
  const stepsEl = sheetEl.querySelector("#sheet-steps");
  const collapseBtn = sheetEl.querySelector("#sheet-collapse");
  const grabberBtn = sheetEl.querySelector("#sheet-grabber");
  const bannerTextEl = pickBannerEl.querySelector("#pick-banner-text");
  const bannerCancelBtn = pickBannerEl.querySelector("#pick-banner-cancel");

  const todayIso = defaultDateStr(0);

  const state = {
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
    notes: "",
    route: null,
    routing: false,
    pickupOptimization: null,
    useExactPickup: false,
    pickupZoneChecked: false,
    pickingIndex: null,
    openPicker: null,
    calView: null,
    timePeriod: "morning",
    collapsed: false,
    wasCollapsedBeforePick: false,
    statusMsg: "",
    copied: false,
  };

  let routeAbort = null;
  let routeToken = 0;
  let searchAbort = null;
  let searchTimer = 0;
  let activeSearchIndex = null;

  const isMobile = () => window.innerWidth <= 640;

  function setCollapsed(next) {
    state.collapsed = next;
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

  function getFitPadding() {
    if (isMobile()) {
      const bottom = state.collapsed ? 96 : Math.min(Math.round(window.innerHeight * 0.56), 430);
      return { top: 68, bottom, left: 32, right: 32 };
    }
    const left = state.collapsed ? 48 : 408;
    return { top: 64, bottom: 48, left, right: 56 };
  }

  function validWaypoints() {
    return state.stops.filter((s) => Array.isArray(s.lngLat)).map((s) => s.lngLat);
  }

  function activeExtraStopsCount() {
    return state.stops.filter((s) => s.role === "stop" && Array.isArray(s.lngLat)).length;
  }

  function canProceedToEstimate() {
    const pickup = state.stops[0];
    const dropoff = state.stops[state.stops.length - 1];
    if (!pickup.lngLat) return false;
    if (state.mode === "disposal") return true;
    return Boolean(dropoff.lngLat);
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
    state.useExactPickup = false;
    state.pickupZoneChecked = false;
  }

  async function refreshRoute(shouldFit = true) {
    routeLayer.setMarkers(state.stops, handleMarkerDrag);

    const pickupLngLat = state.stops[0]?.lngLat ?? null;
    const waypoints = validWaypoints();
    if (waypoints.length < 2) {
      routeAbort?.abort();
      state.route = null;
      state.routing = false;
      state.pickupOptimization = null;
      state.pickupZoneChecked = false;
      routeLayer.setRoute(null);
      routeLayer.setPickupZone(pickupLngLat, { radiusMeters: 100 });
      if (shouldFit && waypoints.length === 1) routeLayer.fitRoute(waypoints, getFitPadding());
      render();
      return;
    }

    routeAbort?.abort();
    routeAbort = new AbortController();
    const signal = routeAbort.signal;
    const token = ++routeToken;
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

      routeLayer.setPickupZone(pickupLngLat, {
        radiusMeters: 100,
        optimizedLngLat: activeOpt?.optimizedLngLat ?? null,
        label: activeOpt?.optimizedLabel,
        walkMeters: activeOpt?.walkMeters,
      });
      routeLayer.setRoute(route?.geometry ?? null);
      if (shouldFit && route?.geometry?.coordinates?.length) {
        const fitCoords = pickupLngLat
          ? [pickupLngLat, ...route.geometry.coordinates]
          : route.geometry.coordinates;
        routeLayer.fitRoute(fitCoords, getFitPadding());
      }
      render();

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
      if (err?.name === "AbortError") return;
      state.routing = false;
      render();
    }
  }

  async function handleMarkerDrag(index, lngLat) {
    if (!inSingapore(lngLat)) {
      state.statusMsg = "Please keep pins inside Singapore.";
      routeLayer.setMarkers(state.stops, handleMarkerDrag);
      render();
      return;
    }
    state.statusMsg = "";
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
      state.statusMsg = "Selected spot is outside Singapore. Tap inside Singapore.";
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
    state.statusMsg = "Finding your location…";
    render();
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lngLat = [pos.coords.longitude, pos.coords.latitude];
        if (!inSingapore(lngLat)) {
          state.statusMsg = "Your location appears outside Singapore. Search or drop a pin instead.";
          render();
          return;
        }
        state.statusMsg = "";
        resetPickupOptimization();
        state.stops[0].lngLat = lngLat;
        state.stops[0].label = `${lngLat[1].toFixed(5)}, ${lngLat[0].toFixed(5)}`;
        await refreshRoute(true);
        const label = await reverseGeocode(lngLat);
        state.stops[0].label = label;
        render();
      },
      () => {
        state.statusMsg = "Could not read your location. Check browser permission.";
        render();
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  function setMode(mode) {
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
    const first = state.stops[0];
    const lastIdx = state.stops.length - 1;
    const last = state.stops[lastIdx];
    resetPickupOptimization();
    state.stops[0] = { ...last, role: "pickup" };
    state.stops[lastIdx] = { ...first, role: "dropoff" };
    refreshRoute(true);
  }

  function addIntermediateStop() {
    const extraCount = state.stops.filter((s) => s.role === "stop").length;
    if (extraCount >= 4) return;
    const insertAt = state.stops.length - 1;
    state.stops.splice(insertAt, 0, makeStop("stop"));
    render();
  }

  function removeStop(index) {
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

    const lines = [`*${CONFIG.brand} — Booking Request*`, `Mode: ${MODE_NAMES[state.mode]}`];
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
        `Adjusted bus pickup (~${opt.walkMeters} m / ${opt.walkMin} min walk): ${opt.optimizedLabel}${optCoords}`
      );
    }

    const pickupBand =
      fare.pickupTiming.surcharge > 0
        ? `${fare.pickupTiming.shortLabel} +${fare.symbol}${fare.pickupTiming.surcharge}`
        : fare.pickupTiming.shortLabel;
    lines.push(`Pickup time: ${formatDisplayDate(state.date)} ${state.time} (${pickupBand})`);
    if (state.mode === "twoway" && fare.returnTiming) {
      const returnBand =
        fare.returnTiming.surcharge > 0
          ? `${fare.returnTiming.shortLabel} +${fare.symbol}${fare.returnTiming.surcharge}`
          : fare.returnTiming.shortLabel;
      lines.push(`Return time: ${formatDisplayDate(state.returnDate)} ${state.returnTime} (${returnBand})`);
    } else if (state.mode === "disposal") {
      lines.push(`Charter duration: ${state.hours} hours`);
    }

    if (state.route) {
      lines.push(`Route: ${state.route.distanceKm.toFixed(1)} km (~${state.route.durationMin} min driving)`);
    }
    lines.push(`Bus: ${fare.vehicle.name} (up to ${fare.vehicle.seats} pax)`);
    lines.push(`Passengers: ${state.passengers || "-"}`);
    if (state.notes.trim()) lines.push(`Notes: ${state.notes.trim()}`);
    lines.push(`Estimated fare: ${fare.symbol}${fare.total} ${fare.currency} (subject to operator confirmation)`);
    return lines.join("\n");
  }

  function renderStepsHeader() {
    const canAdvance = canProceedToEstimate();
    const labels = ["1. Route & Mode", "2. Bus & Price", "3. Confirm"];
    stepsEl.innerHTML = labels
      .map((label, idx) => {
        const num = idx + 1;
        const cls = num === state.step ? "is-active" : num < state.step ? "is-done" : "";
        const disabled = num > 1 && !canAdvance;
        const current = num === state.step ? 'aria-current="step"' : "";
        const tip = disabled ? 'title="Set pickup and drop-off first"' : "";
        return `<button type="button" class="step-pill ${cls}" data-step="${num}" ${disabled ? "disabled" : ""} ${current} ${tip}>${label}</button>`;
      })
      .join("");

    stepsEl.querySelectorAll(".step-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const num = Number(btn.dataset.step);
        if (num === state.step || (num > 1 && !canProceedToEstimate())) return;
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
      return `
        <div class="pickup-opt pickup-opt--muted">
          <div class="pickup-opt-body">
            Using exact pin. A short ~${opt.walkMeters} m (${opt.walkMin} min) walk to <strong>${esc(opt.optimizedLabel)}</strong> ${benefit}.
          </div>
          <div class="pickup-opt-actions">
            <button type="button" class="text-btn" data-action="toggle-pickup-opt">Use closer spot</button>
          </div>
        </div>
      `;
    }

    return `
      <div class="pickup-opt ${compact ? "pickup-opt--compact" : ""}">
        <div class="pickup-opt-head">
          <strong>Closer pickup · ~${opt.walkMeters} m (${opt.walkMin} min walk)</strong>
          ${
            compact
              ? ""
              : `<button type="button" class="text-btn" data-action="zoom-pickup-zone">Zoom in</button>`
          }
        </div>
        <div class="pickup-opt-body">
          We'll pick you up at <strong>${esc(opt.optimizedLabel)}</strong> instead — ${benefit}.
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

    state.useExactPickup = !state.useExactPickup;
    const activeOpt = state.useExactPickup ? null : opt;
    const effectiveWaypoints = activeOpt ? [activeOpt.optimizedLngLat, ...waypoints.slice(1)] : waypoints;

    routeAbort?.abort();
    routeAbort = new AbortController();
    const token = ++routeToken;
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
      routeLayer.setRoute(route?.geometry ?? null);
      render();
    } catch (err) {
      if (err?.name === "AbortError") return;
      state.routing = false;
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
      map.flyTo({ center: target, zoom: 17.2, bearing: 0, pitch: map.getPitch(), duration: 750, essential: true });
    });
  }

  function buildTimingNoticeMarkup() {
    const pickupTiming = classifyDepartureTime(state.time);
    const returnTiming = state.mode === "twoway" ? classifyDepartureTime(state.returnTime) : null;
    const activeBand =
      pickupTiming.band === "midnight" || returnTiming?.band === "midnight"
        ? "midnight"
        : pickupTiming.band === "peak" || returnTiming?.band === "peak"
          ? "peak"
          : "offpeak";
    const sym = CONFIG.currencySymbol;
    const impact = (t) => (t.surcharge > 0 ? `+${sym}${t.surcharge}` : "standard rate");
    const status =
      state.mode === "twoway" && returnTiming
        ? `Depart ${esc(state.time)}: <strong>${esc(pickupTiming.shortLabel)} (${impact(pickupTiming)})</strong> · Return ${esc(state.returnTime)}: <strong>${esc(returnTiming.shortLabel)} (${impact(returnTiming)})</strong>`
        : `Departure ${esc(state.time)}: <strong>${esc(pickupTiming.label)} (${impact(pickupTiming)})</strong>`;
    return `
      <div class="timing-notice timing-notice--${activeBand}" id="timing-notice">
        <div class="timing-notice-title">Departure time affects bus price</div>
        <div class="timing-notice-current">${status}</div>
        <div class="timing-notice-bands">Peak 07:00–09:30 &amp; 17:00–20:00 (+${sym}${CONFIG.timing.peakSurcharge}) · Late-night 23:00–07:00 (+${sym}${CONFIG.timing.midnightSurcharge}) · Off-peak (${sym}0)</div>
      </div>
    `;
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
                spellcheck="false"
                aria-label="${esc(stopTitle(index))}"
              >
              <div class="suggestions" data-suggestions="${index}" hidden></div>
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

    const sym = CONFIG.currencySymbol;
    const pickupTiming = classifyDepartureTime(state.time);
    const returnTiming = classifyDepartureTime(state.returnTime);
    const timeTriggerTag = (t) =>
      t.surcharge > 0
        ? `<span class="picker-band picker-band--${t.band}">${t.band === "midnight" ? "Late" : "Peak"} +${sym}${t.surcharge}</span>`
        : `<span class="picker-band picker-band--offpeak">Off-peak</span>`;

    const calIcon = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 2v4M16 2v4M3 9.5h18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;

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
              period: state.timePeriod,
              target: "pickup-time",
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
              period: state.timePeriod,
              target: "return-time",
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
                <span class="picker-value">${esc(formatDisplayDate(state.returnDate))}</span>
                <span class="picker-icon">${calIcon}</span>
              </button>
            </div>
            <div class="field">
              <span>Return time</span>
              <button type="button" class="picker-trigger" data-open-picker="return-time" aria-expanded="${state.openPicker === "return-time"}">
                <span class="picker-value">${esc(state.returnTime)}</span>
                ${timeTriggerTag(returnTiming)}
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

    const timingSummary =
      state.mode === "twoway" && smallFare.returnTiming
        ? `${smallFare.pickupTiming.shortLabel} + ${smallFare.returnTiming.shortLabel}`
        : smallFare.pickupTiming.shortLabel;

    let estTitle = `${smallBus.name} (from)`;
    let estSub = `Base + timing · +${smallFare.symbol}${smallBus.perKm.toFixed(2)}/km once A & B set`;
    let estPrice = `${smallFare.symbol}${smallFare.total}+`;

    if (state.routing) {
      estTitle = "Calculating route & 100 m pickup…";
      estSub = `${smallBus.name} · finding cheapest spot in 100 m`;
      estPrice = "…";
    } else if (state.mode === "disposal") {
      estTitle = `${smallBus.name} (est.)`;
      estSub = `${state.hours} hrs · ${timingSummary}`;
      estPrice = `${smallFare.symbol}${smallFare.total}`;
    } else if (state.route) {
      const approx = state.route.fallback ? " (est.)" : "";
      const multiplier = state.mode === "twoway" ? " each way" : "";
      const zoneNote =
        state.pickupOptimization && !state.useExactPickup
          ? " · closer pickup applied"
          : state.pickupZoneChecked
            ? " · 100 m zone checked"
            : "";
      estTitle = `${smallBus.name} (est.)`;
      estSub = `${state.route.distanceKm.toFixed(1)} km${multiplier} · ~${state.route.durationMin} min${approx}${zoneNote}`;
      estPrice = `${smallFare.symbol}${smallFare.total}`;
    }

    const liveEstimate = `
      <div class="live-estimate" aria-live="polite">
        <div class="live-estimate-main">
          <strong>${esc(estTitle)}</strong>
          <span>${esc(estSub)}</span>
        </div>
        <div class="live-estimate-price">${esc(estPrice)}</div>
      </div>
    `;

    const ready = canProceedToEstimate();

    bodyEl.innerHTML = `
      <div class="mode-tabs" role="tablist" aria-label="Charter trip type">${modeTabs}</div>

      <div class="stops-list">${stopRows}</div>

      <div class="stop-toolbar">
        <button type="button" class="text-btn" id="swap-stops">⇅ Swap A &amp; B</button>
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
            <span class="picker-value">${esc(formatDisplayDate(state.date))}</span>
            <span class="picker-icon">${calIcon}</span>
          </button>
        </div>
        <div class="field">
          <span>Pickup time</span>
          <button type="button" class="picker-trigger" data-open-picker="pickup-time" aria-expanded="${state.openPicker === "pickup-time"}">
            <span class="picker-value">${esc(state.time)}</span>
            ${timeTriggerTag(pickupTiming)}
          </button>
        </div>
      </div>
      ${pickupPopover}

      ${scheduleExtra}

      ${buildTimingNoticeMarkup()}

      ${state.statusMsg ? `<p class="status-msg">${esc(state.statusMsg)}</p>` : ""}
      ${buildPickupOptMarkup(smallBus.id)}
      ${liveEstimate}

      <button type="button" class="primary-btn" id="to-step-2" ${ready ? "" : "disabled"}>
        ${ready ? `See All Buses (from ${smallFare.symbol}${smallFare.total}) →` : state.mode === "disposal" ? "Set Pickup (A) to continue" : "Set Pickup (A) & Drop-off (B)"}
      </button>
    `;

    attachStep1Listeners();
  }

  function renderSuggestions(index, items) {
    const box = bodyEl.querySelector(`[data-suggestions="${index}"]`);
    if (!box) return;
    if (!items.length) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.hidden = false;
    box.innerHTML = items
      .map(
        (item, i) => `
          <button type="button" class="suggestion-item" data-sugg="${i}">
            <strong>${esc(item.name)}</strong>
            <span>${esc(item.subtitle)}</span>
          </button>
        `
      )
      .join("");

    box.querySelectorAll(".suggestion-item").forEach((btn) => {
      btn.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        const item = items[Number(btn.dataset.sugg)];
        if (index === 0) resetPickupOptimization();
        state.stops[index].label = item.label;
        state.stops[index].lngLat = item.lngLat;
        state.statusMsg = "";
        box.hidden = true;
        activeSearchIndex = null;
        refreshRoute(true);
      });
    });
  }

  function attachStep1Listeners() {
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

    bodyEl.querySelectorAll(".stop-input").forEach((input) => {
      const idx = Number(input.dataset.index);

      input.addEventListener("input", () => {
        const val = input.value;
        state.stops[idx].label = val;
        if (state.stops[idx].lngLat) {
          state.stops[idx].lngLat = null;
          if (idx === 0) {
            resetPickupOptimization();
            routeLayer.setPickupZone(null);
          } else {
            state.pickupOptimization = null;
            state.pickupZoneChecked = false;
            routeLayer.setPickupZone(state.stops[0]?.lngLat ?? null, { radiusMeters: 100 });
          }
          routeLayer.setMarkers(state.stops, handleMarkerDrag);
          routeLayer.setRoute(null);
          state.route = null;
          const nextBtn = bodyEl.querySelector("#to-step-2");
          if (nextBtn) nextBtn.disabled = !canProceedToEstimate();
          renderStepsHeader();
        }
        clearTimeout(searchTimer);
        searchAbort?.abort();
        if (val.trim().length < 2) {
          renderSuggestions(idx, []);
          return;
        }
        activeSearchIndex = idx;
        searchTimer = setTimeout(async () => {
          searchAbort = new AbortController();
          try {
            const hits = await searchPlaces(val, searchAbort.signal);
            if (activeSearchIndex === idx) renderSuggestions(idx, hits);
          } catch (err) {
            if (err?.name !== "AbortError") renderSuggestions(idx, []);
          }
        }, 260);
      });

      input.addEventListener("blur", () => {
        setTimeout(() => {
          const box = bodyEl.querySelector(`[data-suggestions="${idx}"]`);
          if (box) box.hidden = true;
        }, 120);
      });
    });

    bodyEl.querySelectorAll("[data-open-picker]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.openPicker;
        if (state.openPicker === target) {
          state.openPicker = null;
        } else {
          state.openPicker = target;
          if (target === "pickup-date") state.calView = parseIsoDate(state.date);
          else if (target === "return-date") state.calView = parseIsoDate(state.returnDate);
          else if (target === "pickup-time") state.timePeriod = periodForTime(state.time);
          else if (target === "return-time") state.timePeriod = periodForTime(state.returnTime);
        }
        render();
        if (state.openPicker) {
          bodyEl.querySelector(".picker-panel")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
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

    bodyEl.querySelectorAll("[data-time-period]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.timePeriod = btn.dataset.timePeriod;
        render();
      });
    });

    bodyEl.querySelectorAll("[data-pick-time]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const t = btn.dataset.pickTime;
        if (state.openPicker === "return-time") state.returnTime = t;
        else state.time = t;
        state.openPicker = null;
        render();
      });
    });

    bodyEl.querySelector("#disposal-hours")?.addEventListener("change", (e) => {
      state.hours = Number(e.target.value);
      render();
    });

    bodyEl.querySelector("#to-step-2")?.addEventListener("click", () => {
      if (!canProceedToEstimate()) return;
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
        ? `Depart ${state.time} (${depBadge}) · Return ${state.returnTime} (${selected.fare.returnTiming.surcharge > 0 ? `${selected.fare.returnTiming.shortLabel} +${sym}${selected.fare.returnTiming.surcharge}` : selected.fare.returnTiming.shortLabel})`
        : `Depart ${state.time} (${depBadge})`;

    const routeSummary =
      state.mode === "disposal"
        ? `${MODE_NAMES[state.mode]} · ${state.hours} hrs · ${timingLabel}`
        : `${MODE_NAMES[state.mode]} · ${distanceKm.toFixed(1)} km · ${timingLabel}`;

    const cardsHtml = quotes
      .map(
        ({ bus, fare }) => `
          <button type="button" class="bus-card ${bus.id === selected.bus.id ? "is-selected" : ""}" data-bus="${bus.id}">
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

    const overCapacity = state.passengers > selected.bus.seats;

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
        <p class="fare-note">Estimated fare — final quote confirmed on handoff.</p>
      </div>

      <div class="field-grid">
        <label class="field">
          <span>Passengers</span>
          <input type="number" id="pax-input" min="1" max="60" value="${esc(state.passengers)}">
        </label>
        <label class="field">
          <span>Notes (optional)</span>
          <input type="text" id="notes-input" value="${esc(state.notes)}" placeholder="e.g. flight no, luggage">
        </label>
      </div>
      ${overCapacity ? `<p class="status-msg">Heads up: ${state.passengers} pax exceeds the ${selected.bus.seats}-seater capacity.</p>` : ""}

      <button type="button" class="primary-btn" id="to-step-3">
        Confirm Booking (${selected.fare.symbol}${selected.fare.total}) →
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
      state.passengers = Math.max(1, Number(e.target.value) || 1);
      const warn = bodyEl.querySelector(".status-msg");
      const exceeds = state.passengers > selected.bus.seats;
      if (exceeds !== Boolean(warn)) render();
    });

    bodyEl.querySelector("#notes-input")?.addEventListener("input", (e) => {
      state.notes = e.target.value;
    });

    bodyEl.querySelector("#to-step-3")?.addEventListener("click", () => {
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
          <div>
            <strong>${esc(fare.vehicle.name)}</strong>
            <span>${esc(MODE_NAMES[state.mode])} · ${esc(formatDisplayDate(state.date))} ${esc(state.time)} (${esc(depTag)})</span>
          </div>
          <div class="confirm-price">${fare.symbol}${fare.total}</div>
        </div>
        <ul class="confirm-stops">${stopsSummary}</ul>
        ${buildPickupOptMarkup(fare.vehicle.id, true)}
        ${state.mode === "twoway" ? `<p class="confirm-meta">Return: ${esc(formatDisplayDate(state.returnDate))} ${esc(state.returnTime)} (${esc(retTag)})</p>` : ""}
        ${state.mode === "disposal" ? `<p class="confirm-meta">Duration: ${state.hours} hours</p>` : ""}
        ${state.route ? `<p class="confirm-meta">Route: ${state.route.distanceKm.toFixed(1)} km (~${state.route.durationMin} min)</p>` : ""}
        <p class="confirm-meta">Passengers: ${state.passengers}${state.notes.trim() ? ` · ${esc(state.notes.trim())}` : ""}</p>
      </div>

      <div class="handoff-actions">
        ${
          waHref
            ? `<a class="handoff-btn handoff-btn--wa" href="${esc(waHref)}" target="_blank" rel="noopener">Confirm via WhatsApp</a>`
            : ""
        }
        ${
          mailHref
            ? `<a class="handoff-btn handoff-btn--email" href="${esc(mailHref)}">Confirm via Email</a>`
            : ""
        }
        <button type="button" class="secondary-btn" id="copy-summary">
          ${state.copied ? "Copied booking summary!" : "Copy Booking Summary"}
        </button>
      </div>

      ${
        !waHref && !mailHref
          ? `<p class="fare-note">Set <code>whatsapp</code> or <code>email</code> in <code>src/config.js</code> to enable direct handoff.</p>`
          : ""
      }

      <div class="step3-footer">
        <button type="button" class="text-btn" id="back-step-2">← Back</button>
        <button type="button" class="text-btn" id="new-booking">New booking</button>
      </div>
    `;

    bodyEl.querySelector("#copy-summary")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(summaryText);
        state.copied = true;
        render();
      } catch {
        state.copied = false;
      }
    });

    bodyEl.querySelector("#back-step-2")?.addEventListener("click", () => {
      state.step = 2;
      render();
    });

    bodyEl.querySelector("#new-booking")?.addEventListener("click", () => {
      state.step = 1;
      state.mode = "oneway";
      state.stops = [makeStop("pickup"), makeStop("dropoff")];
      state.route = null;
      resetPickupOptimization();
      state.notes = "";
      state.statusMsg = "";
      state.copied = false;
      routeLayer.setRoute(null);
      routeLayer.setPickupZone(null);
      routeLayer.setMarkers(state.stops, handleMarkerDrag);
      render();
    });
  }

  function render() {
    renderStepsHeader();
    if (state.step === 1) renderStep1();
    else if (state.step === 2) renderStep2();
    else renderStep3();
  }

  render();
}
