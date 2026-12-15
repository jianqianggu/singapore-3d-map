// Procedural tree placement from the vector tiles already loaded by the map.
//
// Trees are placed in a flat "local metres" frame: Web Mercator coordinates relative to a fixed
// origin in the middle of Singapore, divided by the mercator scale there. Because this is just a
// linear rescale of mercator space, trees land exactly where the map draws things.
//
//  • Street trees every ~11 m along both sides of ordinary roads.
//  • Area trees on a jittered world-aligned grid inside parks, woods and (sparsely) grass.
//  • Nothing inside a building footprint or on a carriageway; a minimum spacing between trees.
//
// Placement is deterministic (hashes of world grid cells), so trees do not reshuffle when the
// camera moves and placement is recomputed.

export const ORIGIN = [103.82, 1.35];

const MAX_TREES = 8_000;

const ROAD_HALF_WIDTH = {
  motorway: 11, trunk: 9, primary: 8, secondary: 6.5, tertiary: 5.5, minor: 4, busway: 4,
  service: 2.5, track: 2, raceway: 4, path: 0.8, rail: 2.5, transit: 2.5,
};
const LINED_ROADS = new Set(["trunk", "primary", "secondary", "tertiary", "minor"]);

const AREAS = [
  // sourceLayer, test, cell size (m), keep probability, kind
  { sourceLayer: "landcover", test: (p) => p.class === "wood", cell: 7.5, keep: 0.92, kind: "wood" },
  { sourceLayer: "park", test: () => true, cell: 10, keep: 0.62, kind: "park" },
  { sourceLayer: "landcover", test: (p) => p.class === "grass", cell: 16, keep: 0.22, kind: "park" },
];

// --- Mercator helpers ----------------------------------------------------------------------

const mercX = (lng) => (180 + lng) / 360;
const mercY = (lat) => (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;
const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6_378_137;

export const ORIGIN_MERC = [mercX(ORIGIN[0]), mercY(ORIGIN[1])];
/** Mercator units per metre at the origin latitude. */
export const METER = 1 / (EARTH_CIRCUMFERENCE * Math.cos((ORIGIN[1] * Math.PI) / 180));

export const toLocal = ([lng, lat]) => [(mercX(lng) - ORIGIN_MERC[0]) / METER, (mercY(lat) - ORIGIN_MERC[1]) / METER];

const toLng = (x) => (ORIGIN_MERC[0] + x * METER) * 360 - 180;
const toLat = (y) => (2 * Math.atan(Math.exp((0.5 - (ORIGIN_MERC[1] + y * METER)) * 2 * Math.PI)) - Math.PI / 2) * (180 / Math.PI);

// --- Small utilities -----------------------------------------------------------------------

function hash(ix, iy, seed = 0) {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1) ^ Math.imul(seed + 1, 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

class Grid {
  constructor(cell) {
    this.cell = cell;
    this.buckets = new Map();
  }
  key(ix, iy) {
    return ix * 73856093 ^ iy * 19349663;
  }
  insert(item, minX, minY, maxX, maxY) {
    const c = this.cell;
    for (let ix = Math.floor(minX / c); ix <= Math.floor(maxX / c); ix++) {
      for (let iy = Math.floor(minY / c); iy <= Math.floor(maxY / c); iy++) {
        const k = this.key(ix, iy);
        let bucket = this.buckets.get(k);
        if (!bucket) this.buckets.set(k, (bucket = []));
        bucket.push(item);
      }
    }
  }
}

function insideRings(x, y, rings) {
  // Even-odd rule over every ring, so holes work.
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function clamp(value, low, high) {
  return Math.min(Math.max(value, low), high);
}

function segmentDistanceSq(x, y, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  let t = len ? ((x - ax) * dx + (y - ay) * dy) / len : 0;
  t = Math.max(0, Math.min(1, t));
  const px = x - ax - dx * t, py = y - ay - dy * t;
  return px * px + py * py;
}

function outsideLngLat(points, minLng, minLat, maxLng, maxLat) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p[0] < x0) x0 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[0] > x1) x1 = p[0];
    if (p[1] > y1) y1 = p[1];
  }
  return x1 < minLng || x0 > maxLng || y1 < minLat || y0 > maxLat;
}

function bbox(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function polygons(geometry) {
  if (geometry.type === "Polygon") return [geometry.coordinates];
  if (geometry.type === "MultiPolygon") return geometry.coordinates;
  return [];
}

function lines(geometry) {
  if (geometry.type === "LineString") return [geometry.coordinates];
  if (geometry.type === "MultiLineString") return geometry.coordinates;
  return [];
}

// --- Placement -----------------------------------------------------------------------------

/**
 * @param map maplibregl.Map
 * @param center [x, y] in local metres
 * @param radius metres around the centre to fill
 * @param {Float32Array[] | null} canopyTiles decoded real canopy crown tiles (x, y, height, radius)
 * @param {[number, number, number, number] | null} viewBox optional [minX, minY, maxX, maxY] in local metres
 * @returns Float32Array of 8 floats per tree: x, y, height, width, rotation, seed, flatness, kind
 */
export function placeTrees(map, center, radius, canopyTiles = null, viewBox = null) {
  const [cx, cy] = center;
  const minLX = viewBox ? Math.max(cx - radius, viewBox[0]) : cx - radius;
  const maxLX = viewBox ? Math.min(cx + radius, viewBox[2]) : cx + radius;
  const minLY = viewBox ? Math.max(cy - radius, viewBox[1]) : cy - radius;
  const maxLY = viewBox ? Math.min(cy + radius, viewBox[3]) : cy + radius;
  if (minLX > maxLX || minLY > maxLY) return new Float32Array(0);

  const rMinX = minLX - 40, rMaxX = maxLX + 40, rMinY = minLY - 40, rMaxY = maxLY + 40;
  const minLng = toLng(rMinX) - 0.002, maxLng = toLng(rMaxX) + 0.002;
  const minLat = toLat(rMaxY) - 0.002, maxLat = toLat(rMinY) + 0.002;
  const inReach = ([minX, minY, maxX, maxY]) =>
    maxX >= rMinX && minX <= rMaxX && maxY >= rMinY && minY <= rMaxY;
  const query = (sourceLayer) => map.querySourceFeatures("openmaptiles", { sourceLayer });

  // Buildings
  const buildings = new Grid(40);
  for (const feature of query("building")) {
    for (const rings of polygons(feature.geometry)) {
      if (outsideLngLat(rings[0], minLng, minLat, maxLng, maxLat)) continue;
      const local = rings.map((ring) => ring.map(toLocal));
      const box = bbox(local[0]);
      if (!inReach(box)) continue;
      buildings.insert({ rings: local, box }, ...box);
    }
  }
  const inBuilding = (x, y) => {
    const ix = Math.floor(x / 40), iy = Math.floor(y / 40);
    const bucket = buildings.buckets.get(buildings.key(ix, iy));
    if (!bucket) return false;
    for (let i = 0; i < bucket.length; i++) {
      const b = bucket[i];
      const [minX, minY, maxX, maxY] = b.box;
      if (x >= minX && x <= maxX && y >= minY && y <= maxY && insideRings(x, y, b.rings)) return true;
    }
    return false;
  };

  // Water
  const water = new Grid(40);
  for (const feature of query("water")) {
    if (feature.properties?.brunnel === "tunnel") continue;
    for (const rings of polygons(feature.geometry)) {
      if (outsideLngLat(rings[0], minLng, minLat, maxLng, maxLat)) continue;
      const local = rings.map((ring) => ring.map(toLocal));
      const box = bbox(local[0]);
      if (!inReach(box)) continue;
      water.insert({ rings: local, box }, ...box);
    }
  }
  const inWater = (x, y) => {
    const ix = Math.floor(x / 40), iy = Math.floor(y / 40);
    const bucket = water.buckets.get(water.key(ix, iy));
    if (!bucket) return false;
    for (let i = 0; i < bucket.length; i++) {
      const w = bucket[i];
      const [minX, minY, maxX, maxY] = w.box;
      if (x >= minX && x <= maxX && y >= minY && y <= maxY && insideRings(x, y, w.rings)) return true;
    }
    return false;
  };

  // Roads
  const segments = new Grid(30);
  const roads = [];
  for (const feature of query("transportation")) {
    const p = feature.properties;
    if (p.brunnel === "tunnel") continue;
    const half = ROAD_HALF_WIDTH[p.class];
    if (!half) continue;
    for (const line of lines(feature.geometry)) {
      if (line.length < 2 || outsideLngLat(line, minLng, minLat, maxLng, maxLat)) continue;
      const local = line.map(toLocal);
      if (!inReach(bbox(local))) continue;
      for (let i = 1; i < local.length; i++) {
        const [ax, ay] = local[i - 1], [bx, by] = local[i];
        segments.insert([ax, ay, bx, by, half], Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by));
      }
      if (LINED_ROADS.has(p.class) && !p.brunnel && p.ramp !== 1) roads.push({ points: local, half });
    }
  }
  const onRoad = (x, y, margin) => {
    const ix0 = Math.floor((x - 12) / 30), ix1 = Math.floor((x + 12) / 30);
    const iy0 = Math.floor((y - 12) / 30), iy1 = Math.floor((y + 12) / 30);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iy = iy0; iy <= iy1; iy++) {
        const bucket = segments.buckets.get(segments.key(ix, iy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const s = bucket[i];
          const lim = s[4] + margin;
          if (segmentDistanceSq(x, y, s[0], s[1], s[2], s[3]) < lim * lim) return true;
        }
      }
    }
    return false;
  };

  // Trees
  const trees = [];
  const spacing = new Grid(8);
  const crowded = (x, y, gap) => {
    const gap2 = gap * gap;
    const ix0 = Math.floor((x - gap) / 8), ix1 = Math.floor((x + gap) / 8);
    const iy0 = Math.floor((y - gap) / 8), iy1 = Math.floor((y + gap) / 8);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iy = iy0; iy <= iy1; iy++) {
        const bucket = spacing.buckets.get(spacing.key(ix, iy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const dx = bucket[i][0] - x, dy = bucket[i][1] - y;
          if (dx * dx + dy * dy < gap2) return true;
        }
      }
    }
    return false;
  };
  const rad2 = radius * radius;
  const inRadius = (x, y) =>
    x >= minLX && x <= maxLX && y >= minLY && y <= maxLY && (x - cx) * (x - cx) + (y - cy) * (y - cy) <= rad2;
  const add = (x, y, kind, realHeight = 0, realRadius = 0) => {
    const r1 = hash(Math.round(x * 4), Math.round(y * 4), 11);
    const r2 = hash(Math.round(x * 4), Math.round(y * 4), 23);
    const r3 = hash(Math.round(x * 4), Math.round(y * 4), 37);
    let height, width, flatness;
    if (kind === "real") {
      height = clamp(realHeight, 4, 34);
      width = clamp(realRadius * 2, height * 0.45, Math.min(height * 1.45, 18));
      const ratio = width / height;
      flatness = ratio > 0.9 ? 0.45 + r3 * 0.15 : 0.7 + r3 * 0.25;
    } else if (kind === "wood") {
      height = 10 + r1 * 9;
      width = height * (0.55 + r2 * 0.25);
      flatness = 0.8 + r3 * 0.25;
    } else if (kind === "street") {
      height = 8 + r1 * 5;
      width = height * (0.7 + r2 * 0.2);
      flatness = 0.65 + r3 * 0.15;
    } else if (r3 < 0.2) {
      // A rain tree: wide, flat umbrella crown.
      height = 11 + r1 * 6;
      width = height * (1.2 + r2 * 0.4);
      flatness = 0.42;
    } else {
      height = 7 + r1 * 8;
      width = height * (0.6 + r2 * 0.4);
      flatness = 0.6 + r3 * 0.3;
    }
    const kindId = kind === "real" ? 3 : kind === "wood" ? 2 : kind === "street" ? 1 : 0;
    const item = [x, y, height, width, r2 * Math.PI * 2, r1, flatness, kindId];
    trees.push(item);
    spacing.insert(item, x, y, x, y);
  };

  const hasCanopy = Array.isArray(canopyTiles) && canopyTiles.length > 0;
  if (hasCanopy) {
    for (const tile of canopyTiles) {
      for (let i = 0; i < tile.length; i += 4) {
        const x = tile[i];
        const y = tile[i + 1];
        const h = tile[i + 2];
        const rad = tile[i + 3];
        if (!inRadius(x, y)) continue;
        if (crowded(x, y, 4.5) || onRoad(x, y, 0.5) || inBuilding(x, y) || inWater(x, y)) continue;
        add(x, y, "real", h, rad);
      }
    }
  }

  // Street trees along roads (infill gaps when real canopy is loaded).
  const STEP = 11;
  const streetGap = hasCanopy ? 9.0 : 6.5;
  for (const road of roads) {
    const offset = road.half + 2.4;
    let carry = 0;
    for (let i = 1; i < road.points.length; i++) {
      const [ax, ay] = road.points[i - 1], [bx, by] = road.points[i];
      const len = Math.hypot(bx - ax, by - ay);
      if (!len) continue;
      const ux = (bx - ax) / len, uy = (by - ay) / len;
      for (let d = carry; d < len; d += STEP) {
        const px = ax + ux * d, py = ay + uy * d;
        for (const side of [-1, 1]) {
          const x = px - uy * offset * side, y = py + ux * offset * side;
          if (!inRadius(x, y)) continue;
          if (hash(Math.round(x / 3), Math.round(y / 3), 5) > 0.82) continue;
          if (crowded(x, y, streetGap) || onRoad(x, y, 0.8) || inBuilding(x, y) || inWater(x, y)) continue;
          add(x, y, "street");
        }
      }
      carry = (((carry - len) % STEP) + STEP) % STEP;
    }
  }

  // Area trees fallback when real canopy tiles are unavailable.
  if (!hasCanopy) {
    for (const area of AREAS) {
      for (const feature of query(area.sourceLayer)) {
        if (!area.test(feature.properties)) continue;
        for (const rings of polygons(feature.geometry)) {
          if (outsideLngLat(rings[0], minLng, minLat, maxLng, maxLat)) continue;
          const local = rings.map((ring) => ring.map(toLocal));
          const [minX, minY, maxX, maxY] = bbox(local[0]);
          if (!inReach([minX, minY, maxX, maxY])) continue;
          const c = area.cell;
          const x0 = Math.max(minX, minLX), x1 = Math.min(maxX, maxLX);
          const y0 = Math.max(minY, minLY), y1 = Math.min(maxY, maxLY);
          for (let ix = Math.floor(x0 / c); ix <= Math.floor(x1 / c); ix++) {
            for (let iy = Math.floor(y0 / c); iy <= Math.floor(y1 / c); iy++) {
              if (hash(ix, iy, c * 10) > area.keep) continue;
              const x = (ix + 0.15 + hash(ix, iy, 1) * 0.7) * c;
              const y = (iy + 0.15 + hash(ix, iy, 2) * 0.7) * c;
              if (!inRadius(x, y) || !insideRings(x, y, local)) continue;
              if (crowded(x, y, c * 0.55) || onRoad(x, y, 1.5) || inBuilding(x, y) || inWater(x, y)) continue;
              add(x, y, area.kind);
            }
          }
        }
      }
    }
  }

  // Thin uniformly if there are too many trees so dense forests don't clip into a disk.
  if (trees.length > MAX_TREES) {
    const scale = Math.min(Math.sqrt(trees.length / MAX_TREES), 1.35);
    trees.sort((a, b) => a[5] - b[5]);
    trees.length = MAX_TREES;
    for (let i = 0; i < trees.length; i++) trees[i][3] *= scale;
  }

  const out = new Float32Array(trees.length * 8);
  trees.forEach((tree, i) => out.set(tree, i * 8));
  return out;
}
