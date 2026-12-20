// Official Singapore national border polygon (OSM admin-2 boundary, main territory + islands)
// used to strictly confine bus pins, place search, 100 m pickup optimization, and driving routes
// within Singapore's borders (excluding Johor/Malaysia and Batam/Indonesia).

export const SG_BOUNDS = {
  minLng: 103.56558,
  minLat: 1.12662,
  maxLng: 104.13057,
  maxLat: 1.47875,
};

export const SINGAPORE_BORDER_RING = [
  [103.56558, 1.19567], [103.56667, 1.1955], [103.66027, 1.18732], [103.67072, 1.17944],
  [103.74081, 1.12662], [103.80597, 1.16981], [103.82649, 1.1803], [103.8601, 1.19506],
  [103.88207, 1.20427], [103.91849, 1.2182], [104.02978, 1.25696], [104.13057, 1.26779],
  [104.08642, 1.34689], [104.08144, 1.35761], [104.08384, 1.36864], [104.09005, 1.38457],
  [104.09318, 1.39401], [104.09367, 1.39987], [104.09318, 1.40607], [104.09152, 1.41262],
  [104.09021, 1.41565], [104.08923, 1.41773], [104.07768, 1.43134], [104.07139, 1.43557],
  [104.05765, 1.44023], [104.04068, 1.4466], [104.02219, 1.44217], [103.99989, 1.4277],
  [103.99504, 1.4256], [103.99292, 1.425], [103.98911, 1.42495], [103.98617, 1.42492],
  [103.98354, 1.42473], [103.97992, 1.42442], [103.97248, 1.42248], [103.96681, 1.42217],
  [103.96067, 1.42436], [103.95756, 1.42442], [103.95253, 1.42536], [103.94253, 1.42783],
  [103.93769, 1.43047], [103.93342, 1.43042], [103.92333, 1.42825], [103.92004, 1.42745],
  [103.91683, 1.42735], [103.91275, 1.42753], [103.90213, 1.42782], [103.89825, 1.42842],
  [103.88614, 1.43514], [103.87789, 1.44541], [103.87503, 1.44897], [103.86817, 1.45653],
  [103.86497, 1.45886], [103.85867, 1.46294], [103.85419, 1.46511], [103.852, 1.46617],
  [103.83417, 1.473], [103.82217, 1.47669], [103.81262, 1.47875], [103.80339, 1.47703],
  [103.78042, 1.45977], [103.77094, 1.45344], [103.7694, 1.45267], [103.76925, 1.45263],
  [103.76912, 1.45258], [103.76906, 1.45257], [103.76897, 1.45255], [103.76888, 1.45252],
  [103.7604, 1.44885], [103.74476, 1.45104], [103.74286, 1.45224], [103.7401, 1.45387],
  [103.73949, 1.4546], [103.73894, 1.45517], [103.72833, 1.45997], [103.71381, 1.45794],
  [103.70343, 1.45089], [103.69704, 1.44406], [103.69223, 1.44097], [103.68209, 1.4374],
  [103.6729, 1.4284], [103.66835, 1.41614], [103.66329, 1.41058], [103.65654, 1.40055],
  [103.6535, 1.39128], [103.65196, 1.38721], [103.64842, 1.38011], [103.64625, 1.37402],
  [103.63973, 1.36319], [103.6352, 1.35532], [103.63328, 1.35082], [103.63325, 1.35075],
  [103.6332, 1.35066], [103.6331, 1.35047], [103.62957, 1.34429], [103.62616, 1.33803],
  [103.61641, 1.32157], [103.61501, 1.3179], [103.61463, 1.31675], [103.61387, 1.31459],
  [103.61354, 1.31357], [103.61222, 1.30907], [103.61115, 1.3059], [103.60942, 1.3008],
  [103.60677, 1.29296], [103.60457, 1.28644], [103.60339, 1.28308], [103.60333, 1.2829],
  [103.60161, 1.28044], [103.5857, 1.26931], [103.5774, 1.26364], [103.56558, 1.19567],
];

/**
 * Exact point-in-polygon check against Singapore's national border.
 * Rejects Malaysia (Johor Bahru, Iskandar Puteri, Pasir Gudang, Pengerang) and Indonesia (Batam/Bintan).
 * @param {[number, number]} lngLat
 */
export function inSingapore(lngLat) {
  if (!Array.isArray(lngLat) || lngLat.length < 2) return false;
  const x = Number(lngLat[0]);
  const y = Number(lngLat[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (x < SG_BOUNDS.minLng || x > SG_BOUNDS.maxLng || y < SG_BOUNDS.minLat || y > SG_BOUNDS.maxLat) {
    return false;
  }

  let inside = false;
  for (let i = 0, j = SINGAPORE_BORDER_RING.length - 1; i < SINGAPORE_BORDER_RING.length; j = i++) {
    const xi = SINGAPORE_BORDER_RING[i][0];
    const yi = SINGAPORE_BORDER_RING[i][1];
    const xj = SINGAPORE_BORDER_RING[j][0];
    const yj = SINGAPORE_BORDER_RING[j][1];
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** GeoJSON Feature for Singapore's border outline. */
export function singaporeBorderFeature() {
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "LineString",
      coordinates: SINGAPORE_BORDER_RING,
    },
  };
}

/** Inverted GeoJSON Polygon covering the surrounding region outside Singapore's border. */
export function outsideSingaporeMaskFeature() {
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [98, -4],
          [110, -4],
          [110, 7],
          [98, 7],
          [98, -4],
        ],
        [...SINGAPORE_BORDER_RING].reverse(),
      ],
    },
  };
}
