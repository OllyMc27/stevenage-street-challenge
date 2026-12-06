# Stevenage Street Challenge

Stevenage Street Challenge is a free, static geography game built around real
street geometry in Stevenage, Hertfordshire. Players match five street names
to five colour-coded, numbered roads in each of three rounds.

## Features

- A deterministic five-minute daily challenge based on the Europe/London date
- Unlimited easy, medium, hard and mixed practice games
- Drag-and-drop, touchscreen, click-to-place and keyboard-friendly controls
- A custom label-free vector map with roads, buildings, green space, water and railways
- Local personal bests, averages and daily streaks
- Answer-free results that can be copied and shared
- Responsive layouts for phones, tablets, desktops and large displays
- No accounts, tracking, advertising, API keys or live map requests during play

## Run locally

Serve the repository root with any static web server. For example, with a
recent Node.js installation:

```powershell
npx serve .
```

Or with Python:

```powershell
python -m http.server 8000
```

Then open `http://localhost:8000/`.

Opening `index.html` directly is not supported because browsers normally block
local `fetch()` requests for the bundled map file.

## Checks

The project uses a zero-dependency integrity test:

```powershell
node tests/check-project.mjs
```

## Update the map

The checked-in data is generated from genuine OpenStreetMap ways covering
Stevenage, Great Ashby and nearby residential areas.

```powershell
node scripts/update-map-data.mjs
node tests/check-project.mjs
```

The updater first tries public Overpass instances. If they are unavailable, it
downloads small tiles from the official OpenStreetMap API, combines duplicate
ways, simplifies geometry and writes `data/map-data.json`. Please run updates
responsibly and avoid repeatedly fetching unchanged data.

Difficulty uses road classification, total named-road length and a small
curated group of well-known main routes. Segments with the same road name are
grouped while disconnected geometry remains intact.

## Deployment

The workflow in `.github/workflows/deploy.yml` publishes the repository as a
GitHub Pages site whenever `main` is updated. Relative paths keep the site
compatible with repository subpaths.

## Licence and attribution

Application source is available under the MIT License. The bundled processed
map extract contains © OpenStreetMap contributors data and is available under
the ODbL. See [ATTRIBUTION.md](ATTRIBUTION.md) for full details and third-party
licences.

