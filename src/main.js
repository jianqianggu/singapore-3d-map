import { STYLE_URL, prepareStyle, themedStyle, applyTheme } from "./theme.js";
import { TreeLayer } from "./trees.js";
import { placeTrees, toLocal } from "./placement.js";
import { loadCanopyCrowns } from "./canopy.js";
import { RouteLayer } from "./routeLayer.js";
import { initBooking } from "./booking.js";

const SINGAPORE = [[103.52, 1.13], [104.12, 1.52]];

const params = new URLSearchParams(location.search);
const darkQuery = matchMedia("(prefers-color-scheme: dark)");

const state = {
  mode: params.get("theme") ?? localStorage.getItem("theme") ?? "auto",
  style: null,
  trees: new TreeLayer(),
  routeLayer: new RouteLayer(),
  placedAt: null,
  dirty: true,
  updateToken: 0,
  treeTimer: 0,
};

const resolvedMode = () => (state.mode === "auto" ? (darkQuery.matches ? "night" : "day") : state.mode);

async function start() {
  const base = await fetch(STYLE_URL).then((response) => response.json());
  state.style = prepareStyle(base);
  const mode = resolvedMode();
  document.documentElement.dataset.theme = mode;

  const map = new maplibregl.Map({
    container: "map",
    style: themedStyle(state.style, mode),
    center: [103.851, 1.289],
    zoom: 15.6,
    pitch: 55,
    bearing: -20,
    maxPitch: 75,
    minZoom: 10.5,
    maxZoom: 19.5,
    maxBounds: [[SINGAPORE[0][0] - 0.1, SINGAPORE[0][1] - 0.1], [SINGAPORE[1][0] + 0.1, SINGAPORE[1][1] + 0.1]],
    attributionControl: false,
    canvasContextAttributes: { antialias: true },
    hash: true,
  });
  state.map = map;
  window.map = map;

  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
  map.addControl(
    new maplibregl.AttributionControl({
      compact: true,
      customAttribution:
        '<a href="https://registry.opendata.aws/dataforgood-fb-forests/" target="_blank" rel="noopener">Canopy height © Meta &amp; WRI (CC BY 4.0)</a>',
    }),
    "bottom-right"
  );

  map.once("style.load", () => {
    // Trees and booking route go above 3D buildings and below every label.
    const firstSymbol = map.getStyle().layers.find((layer) => layer.type === "symbol")?.id;
    map.addLayer(state.trees, firstSymbol);
    state.routeLayer.attach(map, firstSymbol);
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
  localStorage.setItem("theme", mode);
  const resolved = resolvedMode();
  document.documentElement.dataset.theme = resolved;
  if (state.map?.isStyleLoaded()) applyTheme(state.map, state.style, resolved);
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
  document.body.insertAdjacentHTML("beforeend", `<p style="position:fixed;bottom:16px;left:16px">Could not load the map: ${error.message}</p>`);
});
