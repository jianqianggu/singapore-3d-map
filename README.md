# Singapore 3D Map · Private Bus Charter

A mobile-friendly 3D map of Singapore with a private bus charter booking workflow (`A → B`),
hosted at [offline.sg/maps/](https://offline.sg/maps/).

Built with OpenStreetMap vector tiles, MapLibre GL JS, real Meta & WRI tree-canopy heights,
Photon/Nominatim geocoding, and OSRM road routing—zero build step.

## Run

Serve the folder over HTTP (ES modules don't load from `file://`):

```sh
python3 -m http.server 5173
# open http://localhost:5173
```

## Configure WhatsApp, Email & SGD Rates

Edit `src/config.js`:

- `whatsapp`: digits only with country code (e.g. `"6591234567"`)
- `email`: booking inbox (e.g. `"bookings@offline.sg"`)
- `fleet`: 13-seater Minibus, 23-seater Midibus, and 45-seater Coach rates (`base`, `perKm`, `perHour`, `extraStop`, `minHours`)

You can also test handoff links dynamically with `?wa=6591234567&email=bookings@offline.sg`.

## How it works

| Piece | File | Notes |
| --- | --- | --- |
| Map & shell | `index.html`, `style.css`, `src/main.js` | Responsive floating top-left card on desktop, collapsible bottom sheet on mobile (`<= 640px`), top-right Day/Night & Trees pill |
| Booking UI | `src/booking.js` | 3-step charter flow: (1) Route & Mode (One-way, Two-way, Multi-stop, Hourly), (2) Fleet & SGD Estimate, (3) Confirm & WhatsApp/Email handoff |
| Geocoding | `src/geocode.js` | Singapore address/postal search via Photon (`photon.komoot.io`) with Nominatim fallback & reverse geocoding for dropped/dragged pins |
| Routing & map pins | `src/routing.js`, `src/routeLayer.js` | Driving route via OSRM (`router.project-osrm.org`, haversine fallback), glowing route polyline, draggable `A`/`1..4`/`B` pins |
| Pricing | `src/pricing.js`, `src/config.js` | Itemized SGD charter estimator |
| Base style & 3D buildings | `src/theme.js` | Restyled OpenFreeMap "Liberty" with day/night palettes, `setSky`/`setLight`, and bus POIs filtered out |
| Real canopy & WebGL2 trees | `data/canopy/`, `src/canopy.js`, `src/placement.js`, `src/trees.js` | 2 km × 2 km binary crown tiles extracted from Meta & WRI's 1 m Global Canopy Height Map, drawn with instanced WebGL2 |

To regenerate `data/canopy/` from source (requires Python 3 and `numpy`):

```sh
python3 scripts/build_canopy.py --out data/canopy
```

## Credits

Map data © OpenStreetMap contributors. Tiles by OpenFreeMap / OpenMapTiles. Canopy height © Meta & WRI (CC BY 4.0).
