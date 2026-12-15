// Day and night recolouring of the OpenFreeMap "Liberty" style.
//
// The base style is fetched once. `prepareStyle` makes permanent edits (hidden layers, no bus
// POIs, nicer 3D buildings). `themeOverrides` returns per-layer paint values for a mode; the same
// set of properties is produced for every mode so switching themes is just setPaintProperty calls
// and never needs setStyle (which would drop the custom WebGL tree layer).

export const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

const HIDDEN_LAYERS = new Set([
  "highway-shield-non-us",
  "highway-shield-us-interstate",
  "road_shield_us",
  "park_outline",
]);

const PALETTE = {
  day: {
    background: "#f2f0eb",
    park: "#cfe2c3",
    wood: "#bcd8ad",
    grass: "#d5e6ca",
    water: "#a8cff2",
    residential: "#ebe9e4",
    landuse: "#e9e6e0",
    sand: "#efe6cf",
    aeroway: "#e6e4df",
    plaza: "#e7e4de",
    building: "#dedbd5",
    buildingLow: "#e3e0da",
    buildingHigh: "#f5f4f1",
    boundary: "#b9b4ad",
    label: "#4a525c",
    labelMinor: "#6d747d",
    labelWater: "#4f7fae",
    halo: "#f7f5f1",
  },
  night: {
    background: "#11161d",
    park: "#16261c",
    wood: "#183020",
    grass: "#17291d",
    water: "#0b1b2c",
    residential: "#151a21",
    landuse: "#161b22",
    sand: "#24241f",
    aeroway: "#1a1f27",
    plaza: "#1e242c",
    building: "#20252d",
    buildingLow: "#252b34",
    buildingHigh: "#3a4352",
    boundary: "#3d4552",
    label: "#c6ced8",
    labelMinor: "#8d97a4",
    labelWater: "#5f86ad",
    halo: "#11161d",
  },
};

const ROADS = {
  day: {
    casing: "#d6d3ce",
    motorway: "#f6d79a",
    primary: "#fdf0c8",
    secondary: "#ffffff",
    minor: "#ffffff",
    service: "#fbfaf8",
    path: "#e4e0da",
    rail: "#c3c0bb",
  },
  night: {
    casing: "#0d1116",
    motorway: "#4d4433",
    primary: "#3b4049",
    secondary: "#353a43",
    minor: "#2c3139",
    service: "#262b32",
    path: "#2b3038",
    rail: "#3a404a",
  },
};

export const SKY = {
  day: {
    "sky-color": "#a9cdf0",
    "horizon-color": "#e8eef2",
    "fog-color": "#f2f0eb",
    "sky-horizon-blend": 0.6,
    "horizon-fog-blend": 0.7,
    "fog-ground-blend": 0.85,
    "atmosphere-blend": 0,
  },
  night: {
    "sky-color": "#0a1220",
    "horizon-color": "#1b2433",
    "fog-color": "#11161d",
    "sky-horizon-blend": 0.6,
    "horizon-fog-blend": 0.7,
    "fog-ground-blend": 0.85,
    "atmosphere-blend": 0,
  },
};

export const LIGHT = {
  day: { anchor: "map", color: "#ffffff", intensity: 0.35, position: [1.5, 210, 40] },
  night: { anchor: "map", color: "#9fb4d6", intensity: 0.25, position: [1.5, 210, 40] },
};

function roadKind(id) {
  if (id.includes("casing")) return "casing";
  if (id.includes("rail")) return "rail";
  if (id.includes("path_pedestrian")) return "path";
  if (id.includes("motorway")) return "motorway";
  if (id.includes("trunk_primary")) return "primary";
  if (id.includes("secondary_tertiary")) return "secondary";
  if (id.includes("service_track")) return "service";
  if (id.includes("minor") || id.includes("street") || id.includes("link")) return "minor";
  return null;
}

/** Permanent edits applied once to the fetched style JSON. Returns a new style object. */
export function prepareStyle(source) {
  const style = structuredClone(source);
  style.layers = style.layers.filter((layer) => !HIDDEN_LAYERS.has(layer.id));

  for (const layer of style.layers) {
    // No bus stops or bus stations anywhere on the map.
    if (layer["source-layer"] === "poi") {
      const noBus = ["!", ["any", ["==", ["get", "class"], "bus"], ["match", ["get", "subclass"], ["bus_stop", "bus_station"], true, false]]];
      layer.filter = layer.filter ? ["all", layer.filter, noBus] : noBus;
    }

    if ((layer.id === "road_area_pattern" || layer.id === "landcover_wetland") && layer.paint) {
      delete layer.paint["fill-pattern"];
    }

    if (layer.id === "building-3d") {
      layer.minzoom = 13.5;
      layer.paint["fill-extrusion-opacity"] = 1;
      layer.paint["fill-extrusion-vertical-gradient"] = true;
      // Grow buildings up out of the ground between z13.5 and z15.
      layer.paint["fill-extrusion-height"] = [
        "interpolate", ["linear"], ["zoom"],
        13.5, 0,
        15, ["coalesce", ["get", "render_height"], 6],
      ];
      layer.paint["fill-extrusion-base"] = [
        "interpolate", ["linear"], ["zoom"],
        13.5, 0,
        15, ["coalesce", ["get", "render_min_height"], 0],
      ];
    }
  }
  return style;
}

/** Map of layerId -> { paint: {prop: value} } for a mode ("day" | "night"). */
export function themeOverrides(style, mode) {
  const c = PALETTE[mode];
  const r = ROADS[mode];
  const out = {};
  const set = (id, prop, value) => ((out[id] ??= {})[prop] = value);

  for (const layer of style.layers) {
    const { id, type } = layer;
    const sourceLayer = layer["source-layer"];

    if (id === "background") set(id, "background-color", c.background);
    else if (id === "natural_earth") set(id, "raster-opacity", mode === "night" ? 0.08 : 0.3);
    else if (id === "park") {
      set(id, "fill-color", c.park);
      set(id, "fill-opacity", 1);
      set(id, "fill-outline-color", c.park);
    } else if (id === "landcover_wood") {
      set(id, "fill-color", c.wood);
      set(id, "fill-opacity", 1);
    } else if (id === "landcover_grass" || id === "landcover_wetland" || id === "landuse_pitch") {
      set(id, "fill-color", c.grass);
      set(id, "fill-opacity", 1);
    } else if (id === "landcover_sand") set(id, "fill-color", c.sand);
    else if (id === "landuse_residential") {
      set(id, "fill-color", c.residential);
      set(id, "fill-opacity", 1);
    } else if (sourceLayer === "landuse" && type === "fill") set(id, "fill-color", c.landuse);
    else if (id === "road_area_pattern") {
      set(id, "fill-color", c.plaza);
      set(id, "fill-opacity", 1);
    } else if (id === "water") set(id, "fill-color", c.water);
    else if (sourceLayer === "waterway" && type === "line") set(id, "line-color", c.water);
    else if (id === "aeroway_fill") set(id, "fill-color", c.aeroway);
    else if (sourceLayer === "aeroway" && type === "line") set(id, "line-color", mode === "night" ? "#2a3038" : "#ffffff");
    else if (id === "building") {
      set(id, "fill-color", c.building);
      set(id, "fill-outline-color", c.building);
    } else if (id === "building-3d") {
      set(id, "fill-extrusion-color", [
        "interpolate", ["linear"], ["coalesce", ["get", "render_height"], 0],
        0, c.buildingLow,
        150, c.buildingHigh,
      ]);
    } else if (sourceLayer === "boundary") set(id, "line-color", c.boundary);
    else if (sourceLayer === "transportation" && type === "line") {
      const kind = roadKind(id);
      if (kind) set(id, "line-color", r[kind]);
    } else if (type === "symbol") {
      const water = sourceLayer === "water_name" || sourceLayer === "waterway";
      const minor = sourceLayer === "poi" || sourceLayer === "transportation_name";
      set(id, "text-color", water ? c.labelWater : minor ? c.labelMinor : c.label);
      set(id, "text-halo-color", c.halo);
      set(id, "text-halo-width", 1.4);
    }
  }
  return out;
}

/** Bake a mode's overrides into a style object (used for the initial load). */
export function themedStyle(style, mode) {
  const result = structuredClone(style);
  const overrides = themeOverrides(result, mode);
  for (const layer of result.layers) {
    const paint = overrides[layer.id];
    if (paint) layer.paint = { ...(layer.paint ?? {}), ...paint };
  }
  result.sky = SKY[mode];
  result.light = LIGHT[mode];
  return result;
}

/** Switch a live map to another mode without reloading the style. */
export function applyTheme(map, style, mode) {
  const overrides = themeOverrides(style, mode);
  for (const [id, paint] of Object.entries(overrides)) {
    if (!map.getLayer(id)) continue;
    for (const [prop, value] of Object.entries(paint)) map.setPaintProperty(id, prop, value);
  }
  map.setSky(SKY[mode]);
  map.setLight(LIGHT[mode]);
}
