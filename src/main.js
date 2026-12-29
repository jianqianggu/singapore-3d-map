import { prepareStyle, themedStyle, applyTheme } from "./theme.js";
import { TreeLayer } from "./trees.js";
import { placeTrees, toLocal } from "./placement.js";
import { loadCanopyCrowns } from "./canopy.js";
import { RouteCamera } from "./camera.js";
import { RouteLayer } from "./routeLayer.js?v=pickup-1";
import { initBooking } from "./booking.js?v=sheet-1";

const SINGAPORE = [[103.52, 1.13], [104.12, 1.52]];
const MIN_ZOOM = 7.5;
const MAX_ZOOM = 19.5;
const MAX_PITCH = 75;

const params = new URLSearchParams(location.search);
const darkQuery = matchMedia("(prefers-color-scheme: dark)");

function initialMode() {
  let mode = params.get("theme");
  try {
    mode ??= localStorage.getItem("theme");
  } catch { /* Browser storage is optional. */ }
  return ["day", "night"].includes(mode) ? mode : "auto";
}

const state = {
  mode: initialMode(),
  styleReady: false,
  style: null,
  trees: new TreeLayer(),
  routeLayer: new RouteLayer(),
  placedAt: null,
  dirty: true,
  updateToken: 0,
  treeTimer: 0,
};

const resolvedMode = () => (state.mode === "auto" ? (darkQuery.matches ? "night" : "day") : state.mode);

// Locate the first map-label symbol layer AFTER 3D buildings and bridges so routes and trees
// never render underneath bridges/overpasses (e.g. `road_one_way_arrow` sits below bridges).
function findLabelAnchor(map) {
  const layers = map.getStyle().layers;
  const buildingIdx = layers.findIndex((l) => l.id === "building-3d" || l.type === "fill-extrusion");
  const start = buildingIdx >= 0 ? buildingIdx + 1 : 0;
  for (let i = start; i < layers.length; i++) {
    if (layers[i].type === "symbol") return layers[i].id;
  }
  return undefined;
}

// Constrain the focus to Singapore instead of forcing the whole viewport
// inside maxBounds. Otherwise a tall phone zooms in until the booking sheet
// obscures the island, even after applying camera padding.
function constrainView({ lng, lat }, zoom) {
  const [sw, ne] = SINGAPORE;
  return {
    center: new maplibregl.LngLat(
      Math.min(ne[0], Math.max(sw[0], lng)),
      Math.min(ne[1], Math.max(sw[1], lat)),
    ),
    zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)),
  };
}

function setupTilt(map, camera) {
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();

  // Vertical-only right-click or Ctrl+left-click drag for tilt without rotating bearing.
  const canvas = map.getCanvas();
  let dragTilt = null;

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch") return;
    const isRight = e.button === 2;
    const isCtrlLeft = e.button === 0 && e.ctrlKey;
    if (!isRight && !isCtrlLeft) return;
    e.preventDefault();
    dragTilt = { pointerId: e.pointerId, startY: e.clientY, startPitch: map.getPitch() };
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {}
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!dragTilt || e.pointerId !== dragTilt.pointerId) return;
    const dy = e.clientY - dragTilt.startY;
    const nextPitch = Math.min(Math.max(dragTilt.startPitch - dy * 0.45, 0), MAX_PITCH);
    map.setPitch(nextPitch);
  });

  const endDragTilt = (e) => {
    if (!dragTilt || e.pointerId !== dragTilt.pointerId) return;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {}
    dragTilt = null;
  };
  canvas.addEventListener("pointerup", endDragTilt);
  canvas.addEventListener("pointercancel", endDragTilt);

  // Keyboard Shift + ArrowUp / ArrowDown adjusts pitch smoothly while staying north-up.
  canvas.addEventListener("keydown", (e) => {
    if (!e.shiftKey) return;
    if (e.key === "ArrowUp") {
      e.preventDefault();
      map.easeTo({ pitch: Math.min(map.getPitch() + 10, MAX_PITCH), bearing: 0, duration: 180 });
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      map.easeTo({ pitch: Math.max(map.getPitch() - 10, 0), bearing: 0, duration: 180 });
    }
  });

  // Top-right Tilt popover control synced live with map pitch.
  const toggleBtn = document.getElementById("tilt-toggle");
  const popover = document.getElementById("tilt-popover");
  const slider = document.getElementById("tilt-slider");
  const readout = document.getElementById("tilt-readout");
  if (!toggleBtn || !popover || !slider || !readout) return;

  let lastPitch;
  const syncTiltUI = () => {
    const deg = Math.round(map.getPitch());
    if (deg === lastPitch) return;
    lastPitch = deg;
    toggleBtn.textContent = `Tilt ${deg}°`;
    toggleBtn.setAttribute("aria-pressed", String(deg > 3));
    slider.value = String(deg);
    readout.textContent = `${deg}°`;
    popover.querySelectorAll("[data-tilt]").forEach((btn) => {
      const target = Number(btn.dataset.tilt);
      btn.setAttribute("aria-pressed", String(Math.abs(deg - target) <= 3));
    });
  };

  toggleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = popover.hidden;
    if (open) camera.pause();
    popover.hidden = !open;
    toggleBtn.setAttribute("aria-expanded", String(open));
    syncTiltUI();
  });

  slider.addEventListener("input", () => {
    camera.pause();
    map.setPitch(Number(slider.value));
  });

  popover.querySelectorAll("[data-tilt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      camera.pause();
      map.easeTo({ pitch: Number(btn.dataset.tilt), bearing: 0, duration: 350 });
    });
  });

  document.addEventListener("pointerdown", (e) => {
    if (!popover.hidden && !popover.contains(e.target) && !toggleBtn.contains(e.target)) {
      popover.hidden = true;
      toggleBtn.setAttribute("aria-expanded", "false");
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !popover.hidden) {
      popover.hidden = true;
      toggleBtn.setAttribute("aria-expanded", "false");
    }
  });

  map.on("pitch", syncTiltUI);
  map.on("pitchend", syncTiltUI);
  syncTiltUI();
}

async function loadStyle() {
  // Match the anonymous preload so the browser can reuse its in-flight response.
  const url = document.getElementById("map-style").href;
  const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`Map style unavailable (${response.status})`);
  return response.json();
}

async function start() {
  document.documentElement.dataset.theme = resolvedMode();
  // This module runs before the deferred MapLibre script.
  const libraryReady = new Promise((resolve, reject) => {
    document.addEventListener("DOMContentLoaded", () => {
      if (window.maplibregl) resolve();
      else reject(new Error("MapLibre unavailable"));
    }, { once: true });
  });
  const [style] = await Promise.all([loadStyle(), libraryReady]);
  state.style = prepareStyle(style);
  const mode = resolvedMode();

  const hasHash = /^#\d+(?:\.\d+)?\/-?[\d.]+\/-?[\d.]+/.test(location.hash);
  const map = new maplibregl.Map({
    container: "map",
    style: themedStyle(state.style, mode),
    center: [103.8198, 1.3521],
    zoom: window.innerWidth <= 640 ? 9.9 : 11.0,
    pitch: 0,
    bearing: 0,
    maxPitch: MAX_PITCH,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    dragRotate: false,
    touchPitch: true,
    transformConstrain: constrainView,
    attributionControl: false,
    canvasContextAttributes: { antialias: true },
    hash: true,
  });
  state.map = map;
  window.map = map;

  const camera = new RouteCamera(map);
  state.routeLayer.camera = camera;
  setupTilt(map, camera);

  map.addControl(
    new maplibregl.AttributionControl({
      compact: true,
      customAttribution:
        '<a href="https://registry.opendata.aws/dataforgood-fb-forests/" target="_blank" rel="noopener">Canopy height © Meta &amp; WRI (CC BY 4.0)</a>',
    }),
    "bottom-right"
  );
  map.addControl(new maplibregl.NavigationControl({ showCompass: false, showZoom: true }), "bottom-right");
  // The expanded attribution can occupy most of a phone's map above the
  // sheet. Keep its accessible summary button and native expand/collapse.
  const narrow = matchMedia("(max-width: 640px), (max-width: 780px) and (orientation: portrait)");
  const compactAttribution = () => {
    if (narrow.matches) {
      map.getContainer().querySelector(".maplibregl-ctrl-attrib[open] summary")?.click();
    }
  };
  compactAttribution();
  narrow.addEventListener("change", compactAttribution);
  map.once("remove", () => narrow.removeEventListener("change", compactAttribution));

  map.once("style.load", () => {
    state.styleReady = true;
    // Trees and booking route go above bridges and 3D buildings, and below map labels.
    const labelAnchor = findLabelAnchor(map);
    map.addLayer(state.trees, labelAnchor);
    state.routeLayer.attach(map, labelAnchor);
    const current = resolvedMode();
    if (current !== mode) applyTheme(map, state.style, current);
    state.trees.setNight(current === "night");
    state.routeLayer.setNight(current === "night");
  });

  map.on("sourcedata", (event) => {
    if (event.sourceId === "openmaptiles" && event.isSourceLoaded) state.dirty = true;
  });
  map.on("movestart", () => clearTimeout(state.treeTimer));
  map.on("idle", () => scheduleTrees(120));

  setupDisplayControls();
  initBooking({
    map,
    routeLayer: state.routeLayer,
    sheetEl: document.getElementById("booking-sheet"),
    pickBannerEl: document.getElementById("pick-banner"),
  });
  if (hasHash) map.setPadding(camera.layout().padding);
  else camera.frame(false, { duration: 0 });
}

function scheduleTrees(delay = 120) {
  clearTimeout(state.treeTimer);
  state.treeTimer = setTimeout(updateTrees, delay);
}

// Recompute trees around the camera when it has moved far enough or new tiles arrived.
async function updateTrees() {
  const map = state.map;
  if (!map || !state.trees.visible || map.isMoving()) return;
  const zoom = map.getZoom();
  if (zoom < 15.0) return;

  const bounds = map.getBounds();
  const sw = toLocal(bounds.getSouthWest().toArray());
  const ne = toLocal(bounds.getNorthEast().toArray());
  const viewBox = [
    Math.min(sw[0], ne[0]) - 150,
    Math.min(sw[1], ne[1]) - 150,
    Math.max(sw[0], ne[0]) + 150,
    Math.max(sw[1], ne[1]) + 150,
  ];

  const rawCenter = toLocal(map.getCenter().toArray());
  const viewHalfDiag = 0.5 * Math.hypot(viewBox[2] - viewBox[0], viewBox[3] - viewBox[1]);
  const pitchRatio = Math.min(map.getPitch() / 60, 1);
  const topDownRadius = Math.min(Math.max(viewHalfDiag + 150, 900), 3600);
  const pitchedRadius = Math.min(Math.max(1300 * 2 ** (16 - zoom), 700), 2000);
  const radius = topDownRadius + (pitchedRadius - topDownRadius) * pitchRatio;
  const bearingRad = (map.getBearing() * Math.PI) / 180;
  const shift = radius * 0.35 * pitchRatio;
  const center = [
    rawCenter[0] + Math.sin(bearingRad) * shift,
    rawCenter[1] - Math.cos(bearingRad) * shift,
  ];
  const last = state.placedAt;
  const moved = !last || Math.hypot(center[0] - last.center[0], center[1] - last.center[1]) > last.radius * 0.3;
  const rescaled = last && Math.abs(Math.log2(radius / last.radius)) > 0.5;
  const tilted = last && Math.abs(pitchRatio - last.pitchRatio) > 0.25;
  if (!moved && !rescaled && !tilted && !state.dirty) return;

  state.dirty = false;
  state.placedAt = { center, radius, pitchRatio };
  const fadeStart = pitchRatio > 0.3 ? radius * 0.72 : radius + 500;
  const fadeEnd = pitchRatio > 0.3 ? radius : radius + 600;
  const token = ++state.updateToken;
  const t0 = performance.now();
  const result = await loadCanopyCrowns(center, radius);
  if (token !== state.updateToken) return;
  const data = placeTrees(map, center, radius, result.available ? result.tiles : null, viewBox);
  state.trees.setTrees(data, center, fadeStart, fadeEnd);
  console.debug(`placed ${data.length / 8} trees in ${(performance.now() - t0).toFixed(0)} ms`);
}

function setMode(mode) {
  state.mode = mode;
  try { localStorage.setItem("theme", mode); } catch { /* Private browsing. */ }
  const resolved = resolvedMode();
  document.documentElement.dataset.theme = resolved;
  if (state.styleReady) applyTheme(state.map, state.style, resolved);
  state.trees.setNight(resolved === "night");
  state.routeLayer.setNight(resolved === "night");
  document.querySelectorAll(".map-tools .segmented button").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  });
}

function setupDisplayControls() {
  document.querySelectorAll(".map-tools .segmented button").forEach((button) => {
    button.addEventListener("click", () => setMode(button.dataset.mode));
  });
  darkQuery.addEventListener("change", () => state.mode === "auto" && setMode("auto"));
  setMode(state.mode);

  const treesButton = document.getElementById("trees");
  treesButton.addEventListener("click", () => {
    const on = treesButton.getAttribute("aria-pressed") !== "true";
    treesButton.setAttribute("aria-pressed", String(on));
    state.trees.setVisible(on);
    if (on) {
      state.dirty = true;
      scheduleTrees(0);
    }
  });
}

start().catch((error) => {
  console.error(error);
  document.body.classList.add("map-failed");
  const notice = document.createElement("div");
  notice.id = "map-error";
  notice.setAttribute("role", "alert");
  notice.textContent = "Could not load the map.";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = "Retry";
  retry.addEventListener("click", () => location.reload());
  notice.append(retry);
  document.body.append(notice);
});
