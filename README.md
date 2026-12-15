# Singapore 3D Map

A 3D map of Singapore: OpenStreetMap vector tiles in a custom day/night theme, extruded buildings,
a sky, and low-poly 3D trees placed from real Meta & WRI canopy height data and drawn with WebGL2.

It uses the same approach as the map on [nextstopsg.app/demo.html](https://nextstopsg.app/demo.html),
rewritten from scratch with only the map: no bus stops, buses or arrival information.

## Run

There's no build step. Serve the folder over HTTP (ES modules don't load from `file://`):

```sh
python3 -m http.server 5173
# open http://localhost:5173
```

## How it works

| Piece | File | Notes |
| --- | --- | --- |
| Map engine | `index.html` | [MapLibre GL JS](https://maplibre.org/) 5 from jsDelivr |
| Tiles + base style | `src/theme.js` | [OpenFreeMap](https://openfreemap.org/) "Liberty" (OpenMapTiles schema), fetched as JSON and restyled |
| Day / night theme | `src/theme.js` | Paint overrides applied with `setPaintProperty`, plus `setSky` / `setLight` |
| 3D buildings | `src/theme.js` | Liberty's `building-3d` fill-extrusion, recoloured by height, growing in from z13.5 |
| Real canopy tiles | `data/canopy/`, `src/canopy.js` | 2 km × 2 km binary crown tiles extracted from Meta & WRI's 1 m Global Canopy Height Map |
| Canopy builder | `scripts/build_canopy.py` | Downloads only Singapore's byte ranges from the S3 GeoTIFFs and extracts crown positions, heights, and radii |
| Tree placement | `src/placement.js` | Places real canopy crowns first (kept clear of buildings, roads, and water), infills missed roadside verges, and falls back to procedural area trees if canopy tiles are absent |
| Tree rendering | `src/trees.js` | A `custom` layer in `3d` mode: instanced trunks + faceted icosphere crowns + blob shadows, sharing the depth buffer with buildings |

To regenerate `data/canopy/` from source (requires Python 3 and `numpy`):

```sh
python3 scripts/build_canopy.py --out data/canopy
```

Bus stop and bus station POIs are filtered out of the base style.

URL options: `?theme=day|night`, and the camera position is stored in the URL hash.

## Credits

Map data © OpenStreetMap contributors. Tiles by OpenFreeMap / OpenMapTiles. Canopy height © Meta & WRI (CC BY 4.0).
