// Renders the active booking route polyline, 100 m pickup-optimization circle,
// short walking connector, and draggable A / stop / B pins on MapLibre.

import { circlePolygon } from "./routing.js";
import { outsideSingaporeMaskFeature, singaporeBorderFeature } from "./border.js";

const BORDER_MASK_SOURCE_ID = "sg-border-mask";
const BORDER_MASK_FILL_ID = "sg-border-mask-fill";
const BORDER_LINE_SOURCE_ID = "sg-border-line";
const BORDER_LINE_ID = "sg-border-line-stroke";

const ROUTE_SOURCE_ID = "booking-route";
const CASING_ID = "booking-route-casing";
const LINE_ID = "booking-route-line";

const CIRCLE_SOURCE_ID = "booking-pickup-circle";
const CIRCLE_FILL_ID = "booking-pickup-circle-fill";
const CIRCLE_LINE_ID = "booking-pickup-circle-line";

const WALK_SOURCE_ID = "booking-walk";
const WALK_LINE_ID = "booking-walk-line";

const EMPTY_FC = { type: "FeatureCollection", features: [] };

const COLORS = {
  day: {
    casing: "#ffffff",
    line: "#1b7a4a",
    circleFill: "#1b7a4a",
    circleLine: "#15633c",
    walk: "#0f766e",
    outsideMask: "#0c2128",
    outsideOpacity: 0.13,
    borderLine: "#006c5b",
  },
  night: {
    casing: "#0b1c15",
    line: "#5ce09b",
    circleFill: "#4ec483",
    circleLine: "#7bf0b1",
    walk: "#5eead4",
    outsideMask: "#060b10",
    outsideOpacity: 0.42,
    borderLine: "#6fe1bb",
  },
};

export class RouteLayer {
  constructor() {
    this.map = null;
    this.camera = null;
    this.night = false;
    this.markers = [];
    this.pendingMarkers = null;
    this.pickupSpotMarker = null;
    this.pendingGeo = null;
    this.pendingCircle = null;
    this.pendingWalk = null;
    this.pendingPickupSpot = null;
  }

  attach(map, beforeLayerId) {
    this.map = map;
    map.on('zoomend', () => this._spacePickupMarkers());
    const palette = this.night ? COLORS.night : COLORS.day;

    if (!map.getSource(BORDER_MASK_SOURCE_ID)) {
      map.addSource(BORDER_MASK_SOURCE_ID, {
        type: "geojson",
        data: outsideSingaporeMaskFeature(),
      });
    }
    if (!map.getSource(BORDER_LINE_SOURCE_ID)) {
      map.addSource(BORDER_LINE_SOURCE_ID, {
        type: "geojson",
        data: singaporeBorderFeature(),
      });
    }
    if (!map.getSource(CIRCLE_SOURCE_ID)) {
      map.addSource(CIRCLE_SOURCE_ID, {
        type: "geojson",
        data: this.pendingCircle ?? EMPTY_FC,
      });
    }
    if (!map.getSource(WALK_SOURCE_ID)) {
      map.addSource(WALK_SOURCE_ID, {
        type: "geojson",
        data: this.pendingWalk ?? EMPTY_FC,
      });
    }
    if (!map.getSource(ROUTE_SOURCE_ID)) {
      map.addSource(ROUTE_SOURCE_ID, {
        type: "geojson",
        data: this.pendingGeo ?? EMPTY_FC,
        tolerance: 0.2,
      });
    }

    // Softly dim areas outside Singapore and outline the service border.
    if (!map.getLayer(BORDER_MASK_FILL_ID)) {
      map.addLayer(
        {
          id: BORDER_MASK_FILL_ID,
          type: "fill",
          source: BORDER_MASK_SOURCE_ID,
          paint: {
            "fill-color": palette.outsideMask,
            "fill-opacity": palette.outsideOpacity,
          },
        },
        beforeLayerId
      );
    }
    if (!map.getLayer(BORDER_LINE_ID)) {
      map.addLayer(
        {
          id: BORDER_LINE_ID,
          type: "line",
          source: BORDER_LINE_SOURCE_ID,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": palette.borderLine,
            "line-width": ["interpolate", ["linear"], ["zoom"], 9, 1.4, 14, 2.2],
            "line-dasharray": [4, 3],
            "line-opacity": 0.55,
          },
        },
        beforeLayerId
      );
    }

    // 100 m pickup-optimization zone around Pickup (A).
    if (!map.getLayer(CIRCLE_FILL_ID)) {
      map.addLayer(
        {
          id: CIRCLE_FILL_ID,
          type: "fill",
          source: CIRCLE_SOURCE_ID,
          paint: {
            "fill-color": palette.circleFill,
            "fill-opacity": 0.14,
          },
        },
        beforeLayerId
      );
    }
    if (!map.getLayer(CIRCLE_LINE_ID)) {
      map.addLayer(
        {
          id: CIRCLE_LINE_ID,
          type: "line",
          source: CIRCLE_SOURCE_ID,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": palette.circleLine,
            "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1.5, 16, 2.4],
            "line-dasharray": [2.2, 2],
            "line-opacity": 0.85,
          },
        },
        beforeLayerId
      );
    }

    // Short dotted walking connector from Pin A to the cheaper pickup spot.
    if (!map.getLayer(WALK_LINE_ID)) {
      map.addLayer(
        {
          id: WALK_LINE_ID,
          type: "line",
          source: WALK_SOURCE_ID,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": palette.walk,
            "line-width": ["interpolate", ["linear"], ["zoom"], 12, 2.4, 16, 4],
            "line-dasharray": [0.4, 1.8],
            "line-opacity": 0.95,
          },
        },
        beforeLayerId
      );
    }

    // Continuous bus driving route above bridges, 3D buildings, and trees.
    if (!map.getLayer(CASING_ID)) {
      map.addLayer(
        {
          id: CASING_ID,
          type: "line",
          source: ROUTE_SOURCE_ID,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": palette.casing,
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 5.5, 13, 7.5, 16, 10.5],
            "line-opacity": 0.92,
          },
        },
        beforeLayerId
      );
    }
    if (!map.getLayer(LINE_ID)) {
      map.addLayer(
        {
          id: LINE_ID,
          type: "line",
          source: ROUTE_SOURCE_ID,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": palette.line,
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3.2, 13, 4.6, 16, 6.2],
            "line-opacity": 0.98,
          },
        },
        beforeLayerId
      );
    }

    if (this.pendingPickupSpot) {
      this._renderPickupSpotMarker(this.pendingPickupSpot);
    }
    if (this.pendingMarkers) {
      this._renderMarkers(...this.pendingMarkers);
      this.pendingMarkers = null;
    }
  }

  setNight(night) {
    this.night = night;
    if (!this.map) return;
    const palette = night ? COLORS.night : COLORS.day;
    if (this.map.getLayer(CASING_ID)) this.map.setPaintProperty(CASING_ID, "line-color", palette.casing);
    if (this.map.getLayer(LINE_ID)) this.map.setPaintProperty(LINE_ID, "line-color", palette.line);
    if (this.map.getLayer(CIRCLE_FILL_ID)) this.map.setPaintProperty(CIRCLE_FILL_ID, "fill-color", palette.circleFill);
    if (this.map.getLayer(CIRCLE_LINE_ID)) this.map.setPaintProperty(CIRCLE_LINE_ID, "line-color", palette.circleLine);
    if (this.map.getLayer(WALK_LINE_ID)) this.map.setPaintProperty(WALK_LINE_ID, "line-color", palette.walk);
    if (this.map.getLayer(BORDER_MASK_FILL_ID)) {
      this.map.setPaintProperty(BORDER_MASK_FILL_ID, "fill-color", palette.outsideMask);
      this.map.setPaintProperty(BORDER_MASK_FILL_ID, "fill-opacity", palette.outsideOpacity);
    }
    if (this.map.getLayer(BORDER_LINE_ID)) this.map.setPaintProperty(BORDER_LINE_ID, "line-color", palette.borderLine);
  }

  setRoute(geometry) {
    this.camera?.setRoute(geometry?.coordinates);
    const fc = geometry
      ? { type: "FeatureCollection", features: [{ type: "Feature", geometry, properties: {} }] }
      : EMPTY_FC;
    this.pendingGeo = fc;
    this.map?.getSource(ROUTE_SOURCE_ID)?.setData(fc);
  }

  /**
   * Draw the 100 m pickup circle around `centerLngLat`, and optionally a walking connector +
   * pickup spot marker when a cheaper point inside the circle is active.
   * @param {[number, number] | null} centerLngLat
   * @param {{ radiusMeters?: number, optimizedLngLat?: [number, number] | null, label?: string, walkMeters?: number }} [opts]
   */
  setPickupZone(centerLngLat, opts = {}) {
    const radiusMeters = opts.radiusMeters ?? 100;
    const circleFc = centerLngLat
      ? {
          type: "FeatureCollection",
          features: [{ type: "Feature", geometry: circlePolygon(centerLngLat, radiusMeters), properties: {} }],
        }
      : EMPTY_FC;
    this.pendingCircle = circleFc;
    this.map?.getSource(CIRCLE_SOURCE_ID)?.setData(circleFc);

    const optimized = centerLngLat && opts.optimizedLngLat ? opts.optimizedLngLat : null;
    const walkFc = optimized
      ? {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "LineString", coordinates: [centerLngLat, optimized] },
              properties: {},
            },
          ],
        }
      : EMPTY_FC;
    this.pendingWalk = walkFc;
    this.map?.getSource(WALK_SOURCE_ID)?.setData(walkFc);

    this.pendingPickupSpot = optimized
      ? { lngLat: optimized, label: opts.label || "Closer bus pickup", walkMeters: opts.walkMeters }
      : null;
    this._renderPickupSpotMarker(this.pendingPickupSpot);
  }

  _renderPickupSpotMarker(spot) {
    this.pickupSpotMarker?.remove();
    this.pickupSpotMarker = null;
    if (!this.map || !spot) return;

    const el = document.createElement("div");
    el.className = "route-pin route-pin--pickup-opt";
    el.innerHTML =
      '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M4 16c0 .88.39 1.67 1 2.22V20a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-1h8v1a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4S4 2.5 4 6v10zm3.5 1a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm9 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM18 11H6V6h12v5z" fill="currentColor"/></svg>';
    const walkNote = spot.walkMeters ? ` (~${spot.walkMeters} m walk)` : "";
    el.title = `Bus pickup spot: ${spot.label}${walkNote}`;

    this.pickupSpotMarker = new maplibregl.Marker({ element: el, subpixelPositioning: true, draggable: false, anchor: "center" })
      .setLngLat(spot.lngLat)
      .addTo(this.map);
    this._spacePickupMarkers();
  }

  // Keep A visible and draggable until the short walk is legible.
  _spacePickupMarkers() {
    const line = this.pendingWalk?.features[0]?.geometry.coordinates;
    if (!line || !this.pickupSpotMarker) return;
    const distance = this.map.project(line[0]).dist(this.map.project(line[1]));
    this.pickupSpotMarker.getElement().style.visibility = distance < 31 ? "hidden" : "visible";
  }

  /**
   * Render draggable markers for all stops that have lngLat coordinates.
   * @param {{ role: string, lngLat: [number, number] | null, label: string }[]} stops
   * @param {(index: number, lngLat: [number, number]) => void} onDragEnd
   */
  setMarkers(stops, onDragEnd) {
    this.camera?.setPins(stops.map((s) => s.lngLat).filter(Boolean));
    if (!this.map) {
      this.pendingMarkers = [stops, onDragEnd];
      return;
    }
    this._renderMarkers(stops, onDragEnd);
  }

  _renderMarkers(stops, onDragEnd) {
    for (const marker of this.markers) marker.remove();
    this.markers = [];

    let viaNum = 0;
    stops.forEach((stop, index) => {
      if (stop.role === "stop") viaNum++;
      if (!stop.lngLat) return;

      const el = document.createElement("div");
      el.className = `route-pin route-pin--${stop.role}`;
      const badge = stop.role === "pickup" ? "A" : stop.role === "dropoff" ? "B" : String(viaNum);
      el.textContent = badge;
      el.title = `${stop.label || badge} (drag to adjust)`;

      const marker = new maplibregl.Marker({ element: el, subpixelPositioning: true, draggable: true, anchor: "center" })
        .setLngLat(stop.lngLat)
        .addTo(this.map);

      marker.on("dragend", () => {
        const pos = marker.getLngLat();
        onDragEnd(index, [pos.lng, pos.lat]);
      });
      this.markers.push(marker);
    });
  }

  fitRoute(coords) {
    this.camera?.fitRoute(coords);
  }

  beginPick() {
    this.camera?.beginPick();
  }

  pauseCamera() {
    this.camera?.pause();
  }

  resetView() {
    this.camera?.frame(false);
  }
}
