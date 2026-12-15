// Renders the active booking route polyline and draggable A / stop / B pins on MapLibre.

const SOURCE_ID = "booking-route";
const CASING_ID = "booking-route-casing";
const LINE_ID = "booking-route-line";

const EMPTY_FC = { type: "FeatureCollection", features: [] };

const COLORS = {
  day: { casing: "#ffffff", line: "#1b7a4a" },
  night: { casing: "#0b1c15", line: "#5ce09b" },
};

export class RouteLayer {
  constructor() {
    this.map = null;
    this.night = false;
    this.markers = [];
    this.pendingGeo = null;
  }

  attach(map, beforeLayerId) {
    this.map = map;
    if (!map.getSource(SOURCE_ID)) {
      map.addSource(SOURCE_ID, { type: "geojson", data: this.pendingGeo ?? EMPTY_FC });
    }
    const palette = this.night ? COLORS.night : COLORS.day;
    if (!map.getLayer(CASING_ID)) {
      map.addLayer(
        {
          id: CASING_ID,
          type: "line",
          source: SOURCE_ID,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": palette.casing,
            "line-width": ["interpolate", ["linear"], ["zoom"], 11, 6, 16, 10],
            "line-opacity": 0.9,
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
          source: SOURCE_ID,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": palette.line,
            "line-width": ["interpolate", ["linear"], ["zoom"], 11, 3.5, 16, 6],
            "line-opacity": 0.96,
          },
        },
        beforeLayerId
      );
    }
  }

  setNight(night) {
    this.night = night;
    if (!this.map) return;
    const palette = night ? COLORS.night : COLORS.day;
    if (this.map.getLayer(CASING_ID)) this.map.setPaintProperty(CASING_ID, "line-color", palette.casing);
    if (this.map.getLayer(LINE_ID)) this.map.setPaintProperty(LINE_ID, "line-color", palette.line);
  }

  setRoute(geometry) {
    const fc = geometry
      ? { type: "FeatureCollection", features: [{ type: "Feature", geometry, properties: {} }] }
      : EMPTY_FC;
    this.pendingGeo = fc;
    this.map?.getSource(SOURCE_ID)?.setData(fc);
  }

  /**
   * Render draggable markers for all stops that have lngLat coordinates.
   * @param {{ role: string, lngLat: [number, number] | null, label: string }[]} stops
   * @param {(index: number, lngLat: [number, number]) => void} onDragEnd
   */
  setMarkers(stops, onDragEnd) {
    for (const marker of this.markers) marker.remove();
    this.markers = [];
    if (!this.map) return;

    let viaNum = 0;
    stops.forEach((stop, index) => {
      if (stop.role === "stop") viaNum++;
      if (!stop.lngLat) return;

      const el = document.createElement("div");
      el.className = `route-pin route-pin--${stop.role}`;
      const badge = stop.role === "pickup" ? "A" : stop.role === "dropoff" ? "B" : String(viaNum);
      el.textContent = badge;
      el.title = `${stop.label || badge} (drag to adjust)`;

      const marker = new maplibregl.Marker({ element: el, draggable: true, anchor: "center" })
        .setLngLat(stop.lngLat)
        .addTo(this.map);

      marker.on("dragend", () => {
        const pos = marker.getLngLat();
        onDragEnd(index, [pos.lng, pos.lat]);
      });
      this.markers.push(marker);
    });
  }

  fitRoute(coords, padding) {
    if (!this.map || !coords?.length) return;
    if (coords.length === 1) {
      this.map.flyTo({ center: coords[0], zoom: 16, pitch: 55, duration: 900, essential: true });
      return;
    }
    const bounds = new maplibregl.LngLatBounds(coords[0], coords[0]);
    for (let i = 1; i < coords.length; i++) bounds.extend(coords[i]);
    this.map.fitBounds(bounds, {
      padding,
      maxZoom: 16.2,
      pitch: 48,
      duration: 900,
      essential: true,
    });
  }
}
