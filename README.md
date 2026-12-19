# Singapore 3D Map · Private Bus Charter

A mobile-friendly 3D map of Singapore with a private bus charter booking workflow (`A → B`), live at **[offline.sg/maps/](https://offline.sg/maps/)**.

Built from scratch with zero build step using MapLibre GL JS, OpenStreetMap vector tiles, real Meta & WRI tree-canopy heights, Photon/Nominatim geocoding, and OSRM road routing.

## Features

- **Google-Maps-style responsive shell:**
  - **Desktop:** collapsible floating top-left booking card (`372 px` wide) over a full-screen Singapore map, with compact `Auto / Day / Night`, `Tilt`, and `Trees` controls in the top-right pill.
  - **Mobile (`<= 640 px`):** full-width collapsible bottom sheet (`max-height: 74dvh`, `overscroll-behavior: contain`, `44 px+` touch targets, `16 px` inputs to prevent iOS Safari zoom) that auto-collapses when tapping the map to set a pin and dynamically pads `fitBounds` above the sheet.
- **Island-wide start & north-up tilt camera:**
  - Opens zoomed out across all of Singapore (`bearing = 0`, `pitch = 0`) when no URL `#hash` is present.
  - Strictly locks perspective to **north-up only** (rotation disabled across mouse, touch, keyboard, and route framing) while letting users freely control **tilt** (`0°–75°`) via the top-right `Tilt` slider & presets, vertical right-click / `Ctrl+drag`, two-finger touch pitch, or `Shift + ↑/↓`.
- **3-step private charter booking workflow:**
  1. **Route & Mode:** `One-way`, `Two-way` (return), `Multi-stop` (up to 4 intermediate stops), and `Hourly` disposal (drop-off optional). Set points via Singapore address/postal-code search, tap-on-map pin picking, draggable `A` / `1..4` / `B` pins with reverse geocoding, `Use my location`, and `Swap A & B`, with a live `13-Seater Minibus` price estimate updating in real time.
  2. **100 m Pickup Zone Optimization:** draws a `100 m` circle around Pickup (`A`) and queries road-snapped candidates inside that circle in a single OSRM Table call to find a shorter/cheaper pickup point (e.g., avoiding one-way loops or divided-road U-turns). When a short walk saves distance/fare, the route starts from the closer pickup spot with a dotted walk connector and clear callout (plus an optional `Keep exact pin` toggle).
  3. **Bus & Price Estimate:** continuous route line rendered cleanly above all bridges, 3D buildings, and trees, live road distance & driving ETA, 3-tier fleet selection (`13-Seater Minibus`, `23-Seater Midibus`, `45-Seater Coach`), itemized SGD breakdown, passenger count check, and trip notes.
  4. **Confirm & Handoff:** formatted booking summary (including any closer pickup spot) with **Confirm via WhatsApp** (`wa.me`), **Confirm via Email** (`mailto:`), and **Copy Booking Summary** fallback.
- **Real 3D Singapore environment:** height-graded opaque 3D buildings, day/night sky and lighting themes, bus-stop POIs stripped from the base style, and **481,457** real satellite-derived tree crowns rendered with WebGL2 instancing.

## Configuration (`src/config.js`)

Edit [`src/config.js`](src/config.js) to set operator contact details and charter rates:

```js
export const CONFIG = {
  brand: "SG Bus Charter",
  whatsapp: "6591234567",        // Digits only with country code; "" hides WhatsApp button
  email: "bookings@offline.sg",  // Booking email; "" hides Email button
  currency: "SGD",
  currencySymbol: "S$",
  timing: {
    peakSurcharge: 15,      // 07:00–09:29 and 17:00–19:59
    midnightSurcharge: 25,  // 23:00–06:59
  },
  fleet: [
    { id: "minibus13", name: "13-Seater Minibus", seats: 13, luggage: "10 bags", base: 55,  perKm: 1.5, perHour: 65,  extraStop: 15, minHours: 3 },
    { id: "midibus23", name: "23-Seater Midibus", seats: 23, luggage: "16 bags", base: 75,  perKm: 2.0, perHour: 85,  extraStop: 20, minHours: 3 },
    { id: "coach45",   name: "45-Seater Coach",   seats: 45, luggage: "35 bags", base: 110, perKm: 2.8, perHour: 115, extraStop: 25, minHours: 3 },
  ],
};
```

### Pricing Formulas (`src/pricing.js`)

- **One-way / Multi-stop:** `base + round(distanceKm × perKm) + extraStops × extraStop + departureSurcharge`
- **Two-way (Return):** `2 × round(base + distanceKm × perKm) + extraStops × extraStop + departureSurcharge + returnSurcharge`
- **Hourly Disposal:** `max(hours, minHours) × perHour + extraStops × extraStop + departureSurcharge`
- **Departure-time bands:** Peak (`07:00–09:30` & `17:00–20:00`: `+S$15`), Late-night (`23:00–07:00`: `+S$25`), Off-peak (`S$0`). A live notice on Step 1 warns users when departure timing affects the fare, and the clickable 3-step header lets them jump directly between completed steps.

### URL Parameters

- `?theme=day` or `?theme=night` — override system dark-mode detection
- `?wa=6591234567` / `?email=bookings@offline.sg` — dynamically test handoff links without editing `src/config.js`
- `#zoom/lat/lng/bearing/pitch` — camera state synced in the URL hash

## Architecture & File Map

| File | Purpose |
| --- | --- |
| `index.html` | App shell, top-right display & tilt controls, tap-map banner, and booking sheet container |
| `style.css` | Light/night CSS custom properties, desktop floating card, mobile bottom sheet (`<= 640 px`), tilt popover, pickup-zone callout, and pin styles |
| `src/main.js` | MapLibre island overview init, north-up bearing lock with user tilt controls, post-3D label anchor, theme switching, debounced canopy/tree updates, and booking setup |
| `src/booking.js` | 3-step clickable booking UI state machine, live Step 1 small-bus estimate, 100 m pickup-optimization workflow, typeahead search, map pin picking, geolocation, and WhatsApp/Email handoff |
| `src/datetimePicker.js` | Custom quick-jump multi-month calendar (`Tomorrow`, `+1 wk`, `+1 mo`, `+2 mo`, 4 month tabs) and 15-minute departure time picker with inline surcharge tags |
| `src/config.js` | Operator WhatsApp/email settings, fleet definitions, SGD rates, and `resolveContact()` |
| `src/geocode.js` | Singapore-bounded search via Photon (`photon.komoot.io`) with Nominatim fallback & reverse geocoding |
| `src/routing.js` | Multi-waypoint road routing via OSRM (`router.project-osrm.org`), 100 m pickup-zone Table API optimizer (`findCheapestPickup`), geodesic `circlePolygon`, and `1.3×` haversine fallback |
| `src/routeLayer.js` | Continuous GeoJSON casing/line layers above bridges & 3D layers, 100 m pickup circle, dotted walk connector, draggable `A`/`1..4`/`B` DOM markers, and north-up `fitBounds` |
| `src/pricing.js` | Pure itemized SGD fare estimator (`estimateFare`) |
| `src/theme.js` | Fetches OpenFreeMap Liberty style once, strips bus POIs and sprite patterns, extrudes solid 3D buildings, applies day/night overrides |
| `src/canopy.js` | Lazily fetches and caches `2 km × 2 km` binary canopy tiles (`data/canopy/*.bin`) |
| `src/placement.js` | Combines real canopy crowns with roadside verge infill, culling buildings, roads, and water polygons |
| `src/trees.js` | Custom WebGL2 `"3d"` layer drawing instanced low-poly trees and day ground shadows |
| `scripts/build_canopy.py` | Offline Python + NumPy pipeline to rebuild `data/canopy/` from Meta & WRI GeoTIFFs |
| `data/canopy/` | `index.json` + 259 binary crown tiles (`2.89 MB` payload, `3.3 MB` on disk) |

## 3D Map & Real Canopy Pipeline

### Base Map (`src/theme.js`)

Fetches OpenFreeMap's `"Liberty"` vector style (`openmaptiles` schema), filters out `bus` POIs (`class == "bus"` and `subclass` in `bus_stop` / `bus_station`), removes bright `fill-pattern` sprite hatching on `road_area_pattern` and `landcover_wetland`, sets opaque height-graded `building-3d` extrusions (`fill-extrusion-opacity: 1`) growing from `z13.5` to `z15`, and swaps day/night colors in-place via `setPaintProperty`, `setSky`, and `setLight`.

### Real Canopy Extraction (`scripts/build_canopy.py`)

Extracts Singapore tree crowns from Meta & WRI's 1 m Global Canopy Height Map (EPSG:3857 BigTIFF COGs on AWS Open Data: `132232213.tif` and `132232231.tif`):

1. Streams only the HTTP byte ranges intersecting Singapore (`~137 MB` across the two tiles).
2. Decodes DEFLATE + TIFF `Predictor=2` strips in `2,048`-row bands, smooths with a `3×3` binomial kernel, detects `7×7` local height peaks (`>= 3 m`), and estimates crown radius along 8 directions.
3. Filters to Singapore + nearby islands with `6.5 m` minimum spacing, producing **481,457 crowns** across **259** `2,000 m × 2,000 m` tiles (`6` bytes per crown `<HHBB` at `0.25 m` resolution).

To regenerate `data/canopy/` from source (requires Python 3 and `numpy`):

```sh
python3 scripts/build_canopy.py --out data/canopy
```

### WebGL2 & Placement Performance (`src/trees.js`, `src/placement.js`, `src/main.js`)

- **Mesh & shader:** `28` triangles (`84` vertices) per tree (`4`-sided trunk + `20`-face organic icosahedron) with precomputed flat outward normals, left-handed Mercator CCW winding, `gl.CULL_FACE` (`BACK`), zero per-frame matrix allocations, zoom grow-in floor at `z15.0`, and day shadows only for `z >= 15.4`.
- **Placement:** `MAX_TREES = 8,000`, `viewBox` + lng/lat bounding-box pre-rejection before Mercator projection, direct spatial-grid bucket loops, uniform deterministic hash thinning (`a[5] - b[5]`) with crown-width compensation instead of circular distance clipping, smooth vertex-shader horizon fade (`u_center` / `u_fade`), and `120 ms` debounced `idle` updates cancelled on `movestart`.

## Extending with a Backend

The frontend is intentionally decoupled so backend features can be added without rewriting the map or UI flow:

- **Booking submission & persistence:** Replace or augment the `Step 3` WhatsApp/Email links in `src/booking.js` with a `POST` to your API (e.g., Cloudflare Worker + D1/Supabase) returning a booking reference ID.
- **Live quote engine:** Swap `estimateFare()` in `src/pricing.js` for an async quote endpoint (keeping the `{ total, currency, symbol, items, vehicle }` response shape).
- **Authenticated OneMap v2 search:** Plug an OneMap search call ahead of Photon/Nominatim inside `searchPlaces()` in `src/geocode.js` via a small token proxy.

## Hosting & Deployment (`offline.sg/maps/`)

This repository is published at **[https://offline.sg/maps/](https://offline.sg/maps/)** via [`jianqianggu/offline-site`](https://github.com/jianqianggu/offline-site):

- `.github/workflows/pages.yml` in `offline-site` clones `https://github.com/jianqianggu/singapore-3d-map.git` into `site/maps/` during its `Deploy Pages` workflow (stripping `.git`, `README.md`, `package.json`, and `scripts/`).
- Updates pushed here are picked up by `offline-site`'s automated hourly sync deploy, or immediately by triggering `Deploy Pages` on `offline-site`:

```sh
gh workflow run pages.yml --repo jianqianggu/offline-site
```

## Local Development & Verification

Serve over HTTP (ES modules do not load from `file://`):

```sh
python3 -m http.server 5173
# open http://localhost:5173
```

Syntax-check all modules:

```sh
for f in src/*.js; do node --check "$f"; done
```

## Credits & External Services

- **Base map & vector tiles:** © OpenStreetMap contributors, served by [OpenFreeMap](https://openfreemap.org/) / OpenMapTiles
- **Map engine:** [MapLibre GL JS](https://maplibre.org/)
- **Canopy height data:** [High Resolution Canopy Height Maps](https://registry.opendata.aws/dataforgood-fb-forests/) © Meta & WRI (CC BY 4.0)
- **Geocoding:** [Photon](https://photon.komoot.io/) & [Nominatim](https://nominatim.openstreetmap.org/)
- **Road routing:** [OSRM](https://project-osrm.org/)
