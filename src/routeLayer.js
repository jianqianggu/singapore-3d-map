// Render only the requested route and its draggable A / stop / B pins.
import { outsideSingaporeMaskFeature, singaporeBorderFeature } from "./border.js";

const BORDER_MASK_SOURCE_ID = "sg-border-mask";
const BORDER_MASK_FILL_ID = "sg-border-mask-fill";
const BORDER_LINE_SOURCE_ID = "sg-border-line";
const BORDER_LINE_ID = "sg-border-line-stroke";

const ROUTE_SOURCE_ID = "booking-route";
const CASING_ID = "booking-route-casing";
const LINE_ID = "booking-route-line";

const EMPTY_FC = { type: "FeatureCollection", features: [] };

const COLORS = {
  day: {
    casing: "#ffffff",
    line: "#1b7a4a",
    outsideMask: "#0c2128",
    outsideOpacity: 0.13,
    borderLine: "#006c5b",
  },
  night: {
    casing: "#0b1c15",
    line: "#5ce09b",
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
    this.pendingGeo = null;
  }

  attach(map, beforeLayerId) {
    this.map = map;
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
