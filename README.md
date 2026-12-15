# Singapore 3D Map

A 3D map of Singapore: OpenStreetMap vector tiles in a custom day/night theme, extruded buildings,
a sky, and procedurally placed low-poly 3D trees drawn with WebGL2.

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
| Tree placement | `src/placement.js` | Reads the loaded tiles with `querySourceFeatures`: street trees along roads, jittered-grid trees in parks/woods, kept off roads and out of buildings |
| Tree rendering | `src/trees.js` | A `custom` layer in `3d` mode: instanced trunks + faceted icosphere crowns + blob shadows, sharing the depth buffer with buildings |

Bus stop and bus station POIs are filtered out of the base style.

URL options: `?theme=day|night`, and the camera position is stored in the URL hash.

## Credits

Map data © OpenStreetMap contributors. Tiles by OpenFreeMap / OpenMapTiles.
