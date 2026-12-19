// A route stays centred in the exposed part of the map throughout the swing.
// MapLibre owns the animation. No per-frame DOM measurements or polling.
const ISLAND = [[103.60, 1.215], [104.05, 1.472]];
const ARC = 10;
const RAD = Math.PI / 180;
const ease = (t) => (1 - Math.cos(Math.PI * t)) / 2;

export function framePadding(width, height, sheet, toolbar) {
  const bottomSheet = sheet.width > width * 0.8;
  const sideSheet = !bottomSheet && sheet.height > 125;
  // Keep room for pins, zoom controls, and the toolbar. Account for short
  // landscape windows and changes in the height of the booking form.
  const sideMargin = width < 760 ? 26 : 48;
  const left = sideSheet ? sheet.right + 36 : sideMargin;
  const topEdge = Math.max(toolbar.bottom, !bottomSheet && !sideSheet ? sheet.bottom : 0);
  const bottomEdge = bottomSheet ? sheet.top : height;
  const margin = Math.min(40, Math.max(16, (bottomEdge - topEdge) / 6));
  return {
    top: Math.ceil(topEdge + margin),
    bottom: bottomSheet ? Math.ceil(height - bottomEdge + margin) : 56,
    left: Math.ceil(left),
    right: 60,
  };
}

// Span is in normalized Mercator coordinates. Bound the rotated rectangle for
// the entire arc, then account for the enlargement of its nearer edge under
// perspective. Padding shifts the perspective centre but not the focal length.
export function frameZoom(dx, dy, width, height, focalLength, pitch, arc) {
  const sin = Math.sin(arc * RAD);
  const x = dx + dy * sin;
  const y = dy + dx * sin;
  const perspective = y * Math.sin(pitch * RAD) / (2 * focalLength);
  const span = Math.max(x / width, y * Math.cos(pitch * RAD) / height) + perspective;
  return Math.min(16.5, Math.log2(1 / (512 * span)));
}

function plan(map, points, padding, pitch, arc) {
  const bounds = new maplibregl.LngLatBounds();
  for (const point of points) bounds.extend(point);
  const a = maplibregl.MercatorCoordinate.fromLngLat(bounds.getNorthWest());
  const b = maplibregl.MercatorCoordinate.fromLngLat(bounds.getSouthEast());
  const center = new maplibregl.MercatorCoordinate((a.x + b.x) / 2, (a.y + b.y) / 2).toLngLat();
  const { clientWidth, clientHeight } = map.getContainer();
  const width = Math.max(1, clientWidth - padding.left - padding.right);
  const height = Math.max(1, clientHeight - padding.top - padding.bottom);
  const focalLength = clientHeight / (2 * Math.tan(map.getVerticalFieldOfView() * RAD / 2));
  const zoom = frameZoom(b.x - a.x, b.y - a.y, width, height, focalLength, pitch, arc);
  return { center, zoom, padding, pitch, bearing: 0 };
}

export class RouteCamera {
  constructor(map) {
    this.map = map;
    this.pins = [];
    this.route = null;
    this.playing = false;
    this.framed = false;
    this.optOut = false;
    this.motion = matchMedia("(prefers-reduced-motion: reduce)");
    this.sheet = document.getElementById("booking-sheet");
    this.toolbar = document.querySelector(".map-tools");
    this.toggle = document.getElementById("orbit-toggle");
    const events = new AbortController();
    const { signal } = events;
    const interrupt = () => this.pause();
    const container = map.getContainer();
    for (const type of ["pointerdown", "wheel", "keydown"]) {
      container.addEventListener(type, (event) => {
        if (event.type !== "keydown" || event.key !== "Tab") interrupt();
      }, { capture: true, passive: true, signal });
    }
    window.addEventListener("hashchange", interrupt, { signal });
    this.motion.addEventListener("change", () => {
      if (this.motion.matches) this.pause();
      this.syncControls();
    }, { signal });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.stop();
      else if (this.framed) this.frame(this.playing, { duration: 0, preserveBearing: true });
    }, { signal });

    document.getElementById("recenter").addEventListener("click", () => this.frame(false), { signal });
    this.toggle.addEventListener("click", () => {
      this.optOut = this.playing;
      if (this.playing) this.pause();
      else this.frame(true);
    }, { signal });
    this.syncControls();

    // A user-adjusted camera is left alone when the booking sheet changes.
    const observer = new ResizeObserver(() => {
      if (!this.framed || document.hidden) return;
      clearTimeout(this.resizeTimer);
      if (this.lastLayout === JSON.stringify(this.layout())) return;
      this.resizeTimer = setTimeout(() => this.frame(this.playing, { duration: 320, preserveBearing: true }), 100);
    });
    for (const element of [container, this.sheet, this.toolbar]) observer.observe(element);
    map.once("remove", () => {
      events.abort();
      observer.disconnect();
      this.stop();
    });
  }

  layout() {
    const { clientWidth: width, clientHeight: height } = this.map.getContainer();
    const padding = framePadding(width, height, this.sheet.getBoundingClientRect(), this.toolbar.getBoundingClientRect());
    return { width, height, padding };
  }

  syncControls() {
    this.toggle.disabled = !this.route || this.motion.matches;
    this.toggle.setAttribute("aria-pressed", String(this.playing));
    this.toggle.title = this.motion.matches ? "Reduced motion" : this.playing ? "Pause orbit" : "Play orbit";
    this.toggle.setAttribute("aria-label", this.toggle.title);
  }

  setPins(points) {
    this.pause();
    this.pins = points;
    // A gesture after route calculation begins takes priority over a late fit.
    this.interrupted = false;
  }

  setRoute(points) {
    this.stop();
    this.route = points?.length > 1 ? [...this.pins, ...points] : null;
    this.playing = this.framed = false;
    this.syncControls();
  }

  fitRoute(points) {
    if (this.interrupted || !points?.length) return;
    if (this.route) this.route = points;
    this.frame(Boolean(this.route) && !this.optOut);
  }

  beginPick() {
    // A single address automatically zooms to street level. Give the next
    // pin an island-wide canvas without overriding a deliberate zoom or pan.
    if (!this.framed || this.route) {
      this.pause();
    } else if (this.pins.length === 1) {
      this.frame(false, { duration: 650, overview: true });
    }
  }

  frame(orbit, { duration = 850, preserveBearing = false, overview = false } = {}) {
    this.stop();
    this.framed = true;
    this.playing = orbit && Boolean(this.route) && !this.motion.matches;
    this.syncControls();
    if (document.hidden) return;

    const layout = this.layout();
    this.lastLayout = JSON.stringify(layout);
    const points = overview ? ISLAND : this.route ?? (this.pins.length ? this.pins : ISLAND);
    const pitch = this.playing ? 34 : 0;
    const target = plan(this.map, points, layout.padding, pitch, this.playing ? ARC : 0);
    if (this.playing && preserveBearing) target.bearing = this.map.getBearing();
    this.move({ ...target, duration: this.motion.matches ? 0 : duration });
  }

  move(options) {
    this.map.stop();
    // Detach before map.stop(), which synchronously fires moveend. The small
    // settle interval gives labels and the idle-only canopy layer time to load.
    this.end = () => {
      this.end = null;
      if (!this.playing || document.hidden || this.motion.matches) return;
      const from = this.map.getBearing();
      const bearing = from > 0.5 ? -ARC : ARC;
      this.timer = setTimeout(() => {
        this.move({ bearing, duration: Math.round(Math.abs(bearing - from) * 850) });
      }, 550);
    };
    this.map.once("moveend", this.end);
    this.map.easeTo({ ...options, easing: ease });
  }

  stop() {
    clearTimeout(this.timer);
    clearTimeout(this.resizeTimer);
    if (this.end) {
      this.map.off("moveend", this.end);
      this.end = null;
      this.map.stop();
    }
  }

  pause() {
    this.stop();
    this.playing = this.framed = false;
    this.interrupted = true;
    this.syncControls();
  }
}
