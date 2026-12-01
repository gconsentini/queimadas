# 🔥 Queimadas Monitor

Real-time monitoring, short-term prediction and air-quality alerts for the fires
(*queimadas*) burning in the Amazon, the rest of Brazil and Latin America, on an interactive map.

**Coverage:**
- **South America:** every country, from INPE's continental hotspot files. No key needed.
- **Mexico, Central America and the Caribbean:** NASA FIRMS. Optional; needs a free `FIRMS_MAP_KEY`.
- **Weather and air quality:** the whole of Latin America, plus 82 monitored cities. These are Amazon fire-frontier towns, all Brazilian state capitals and major Latin American cities.
- **Region switcher:** jumps between the Legal Amazon, Brazil, South America and Latin America. Fires can be filtered by country or by Brazilian biome.

- **Live data:** satellite fire hotspots, weather, wind (surface and smoke-transport level) and air quality (AQI, PM2.5, CO, aerosol optical depth).
- **Predictions:**
  - where fires will burn in the next 3 days;
  - how active fires will spread over the next 24h;
  - where the smoke will travel over the next 48h.
- **Alerts:** bad air quality now or in the forecast, fast-rising AQI, incoming smoke plumes and fires close to cities. They show in the app, as browser notifications and through an optional Slack/Discord webhook.
- **Watch points:** click anywhere on the map to receive alerts for that place.
- **Interface in Brazilian Portuguese**, with a vector choropleth map (no basemap tiles) in the style of election-results maps: every Brazilian municipality is coloured by the selected metric (fires, smoke, air quality, fire risk, …), with state labels, call-out boxes for the small north-eastern states, hover cards and a forecast time bar.
- **Animated wind and smoke:** wind is drawn as flowing particle trails (surface or 850 hPa), and the smoke forecast as a continuous cloud interpolated between forecast hours, so playing the time bar shows plumes drifting smoothly over the next 48h.

No npm dependencies are needed. It runs on Node.js ≥ 22.5 only (it uses the built-in `fetch`, `node:sqlite` and `node:test`). No API keys are needed either; the only optional one is NASA FIRMS, for fires north of South America.

## Quick start

```bash
git clone git@github.com:gconsentini/queimadas.git
cd queimadas
npm start            # http://localhost:3000

# optional: add Mexico, Central America & Caribbean fires (free key:
# https://firms.modaps.eosdis.nasa.gov/api/map_key/)
FIRMS_MAP_KEY=your_key npm start
```

The first start takes about 2 minutes, because weather is fetched for the whole continent at a pace that respects Open-Meteo's per-minute limit. Weather and air-quality grids are cached in `data/cache/`, so later restarts are instant. Then:

```bash
npm test             # offline unit tests for the models and the alert engine
```

Or with Docker:

```bash
docker build -t queimadas . && docker run -p 3000:3000 -v queimadas-data:/app/data queimadas
```

## Data sources

| Data | Source | Refresh |
|---|---|---|
| Fire hotspots, South America (all satellites, with FRP, country, biome, days without rain and fire risk) | [INPE – Programa Queimadas](https://terrabrasilis.dpi.inpe.br/queimadas/portal/), daily `America_Sul` CSVs | 15 min |
| Fire hotspots, Mexico, Central America and Caribbean (VIIRS NOAA-20/21, MODIS) | [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/api/area/), optional | 15 min |
| Weather: temperature, humidity, precipitation, wind at 10 m and 850 hPa (past 6 days + 3-day forecast) | [Open-Meteo](https://open-meteo.com/en/docs) | 6 h |
| Air quality: US AQI, PM2.5, PM10, CO, aerosol optical depth (CAMS forecast) | [Open-Meteo Air Quality](https://open-meteo.com/en/docs/air-quality-api) | 1 h (cities) and 6 h (grid) |

Weather and air quality are sampled on a 2.5° grid over Latin America. Only land nodes are fetched: 476 of 1,224, chosen with a bundled elevation mask, [`src/data/`](src/data). Cities and user watch points are fetched on top of that. The models run on a 0.5° grid.

Where the two fire sources overlap, INPE is used south of the Panama–Colombia border and FIRMS north of it.

## Prediction models

All the models are in [`src/models/`](src/models) and kept deliberately transparent.

### 1. Fire weather danger ([`fireDanger.js`](src/models/fireDanger.js))
An index from 0 to 1. It combines:
- minimum relative humidity;
- maximum temperature;
- maximum wind;
- drought, measured in days without rain (from INPE, with Open-Meteo precipitation as a fallback).

Recent rain scales the index down. The classic Angström index is shown alongside it for reference.

### 2. Where new fires will appear ([`ignition.js`](src/models/ignition.js))
A logistic regression is **retrained on every refresh** from the last 7 days of hotspots and the matching weather. It predicts the probability of fire in each 0.5° cell for today, tomorrow and the day after. Its features are:
- fire in the cell yesterday;
- fire in neighbouring cells;
- older activity, decayed over time;
- **downwind pressure**: neighbouring fires weighted by how well the day's wind blows from them towards the cell;
- weather danger;
- interactions between those terms.

The model is **back-tested** on yesterday, using only earlier days for training. Its AUC and hit rate are shown in the app next to a persistence baseline ("burned yesterday ⇒ burns today"), so you can see whether weather and wind add skill. In a first live run over South America, the model scored an AUC of 0.904 against 0.871 for the baseline.

Predictions are only made within about 110 km of fire activity in the past week, because that is where the model is trained.

### 3. Fire spread ([`spread.js`](src/models/spread.js))
Hotspots are clustered into fire events, and each event is projected as an elliptical fire front at 6, 12 and 24 hours:
- the head rate of spread depends on wind, fire danger and fuel (by biome);
- the ellipse's length-to-breadth ratio follows Anderson (1983);
- fires only advance during the active part of the day.

### 4. Smoke transport ([`smoke.js`](src/models/smoke.js))
A Lagrangian particle model:
- each fire emits PM2.5 in proportion to its fire radiative power (≈ 0.02 kg/MJ, Ichoku & Kaufman 2005);
- the particles are carried by the forecast wind, mostly at 850 hPa where plumes travel, and spread by turbulent diffusion;
- they are removed over time;
- concentrations are estimated within a 1.5 km mixing layer;
- a 12-hour spin-up accounts for smoke that is already in the air.

The model produces 48-hour smoke maps and per-city smoke series. Those series feed the "smoke plume" alerts.

> ⚠️ These models are experimental and meant for situational awareness. They do not replace official warnings from INPE, Defesa Civil or health authorities.

## Alerts

[`src/alerts/engine.js`](src/alerts/engine.js) evaluates every city and watch point:

| Kind | Trigger |
|---|---|
| `aqi-current` | US AQI ≥ threshold (default 101, "Unhealthy for sensitive groups") |
| `aqi-forecast` | CAMS forecast reaches a worse AQI category within 48 h |
| `aqi-rising` | AQI up by ≥ 50 points in 6 h |
| `smoke-plume` | The smoke model brings ≥ 25 µg/m³ of fire PM2.5 within 48 h |
| `fire-nearby` | A fire cluster with ≥ 50 MW within 25 km |

Alerts are stored in SQLite and de-duplicated per kind and location. A new alert is notified once. It is notified again only if it escalates, and it resolves on its own when the condition clears. Clients get alerts live through Server-Sent Events (`/api/alerts/stream`).

## Configuration

| Variable | Default | |
|---|---|---|
| `PORT` | `3000` | |
| `DB_PATH` | `data/queimadas.db` | SQLite file |
| `DOMAIN` | `latin-america` | Monitored area: `amazon`, `brazil`, `south-america` or `latin-america` |
| `FIRMS_MAP_KEY` | – | NASA FIRMS key, to add Mexico, Central America and the Caribbean |
| `CACHE_DIR` | `data/cache` | Disk cache for the weather and air-quality grids |
| `ALERT_WEBHOOK_URL` | – | Slack/Discord/Mattermost-compatible webhook for new alerts |
| `ALERT_AQI_THRESHOLD` | `101` | AQI threshold for the monitored cities |
| `GRID_STEP` / `RISK_STEP` | `2.5` / `0.5` | Weather grid / model grid resolution in degrees |
| `FIRE_HISTORY_DAYS` | `7` | Days of hotspots used for the map and for training |
| `REFRESH_FIRES_MIN` / `REFRESH_WEATHER_MIN` / `REFRESH_AIR_MIN` | `15` / `360` / `60` | Refresh intervals |

The defaults use about 6,000 Open-Meteo calls a day, within the free tier (10,000 a day) for non-commercial use. A built-in limiter keeps requests under the 600-per-minute cap.

## API

| Endpoint | Returns |
|---|---|
| `GET /api/status` | Last refresh times and errors |
| `GET /api/stats` | Detections per day, by state and by biome |
| `GET /api/areas` | Unique fires in the last 24h and the 24h before, by municipality (IBGE code), state, country and biome; also `brazilDaily`, unique fires in Brazil for each of the last 7 days |
| `GET /api/fires?hours=24&filter=country:Bolivia` | Hotspots, collapsed to one per pixel per day. `filter` takes `country:<name>` or `biome:<name>` |
| `GET /api/clusters?limit=` | Fire clusters with spread forecasts, largest first (optional limit) |
| `GET /api/grid?hours=0` | Weather, wind, danger and air quality on the grid, at +N hours |
| `GET /api/locations` | Cities and watch points: AQI now, 48 h forecast, smoke series, history |
| `GET /api/predictions/ignition` | Fire probability grids, back-test metrics and coefficients |
| `GET /api/predictions/smoke` | Smoke concentration snapshots, 0–48 h; also `cams`, CAMS surface PM2.5 on the grid every 3h for 48h |
| `GET /api/point?lat=&lon=` | Everything known about one point |
| `GET /api/alerts`, `GET /api/alerts/stream` | Active and recent alerts, live SSE stream |
| `GET/POST /api/watchpoints`, `DELETE /api/watchpoints/:id` | Manage watch points |

## Project layout

```
src/
  server.js            HTTP server, REST API, SSE, static files
  monitor.js           refresh scheduling, model runs, read models
  sources/             INPE, NASA FIRMS and Open-Meteo clients
  data/                bundled elevation grid used as a land mask
  models/              fire danger, clustering, spread, ignition, smoke
  alerts/engine.js     alert rules, de-duplication, webhook
public/                Leaflet map front end (no build step)
  vectormap.js         canvas choropleth of municipalities, states and countries
  flow.js              animated wind particles
  geo/mapa.json        IBGE municipal/state meshes + Natural Earth countries
scripts/build-geo.js   rebuilds public/geo/mapa.json
test/                  node:test unit tests (offline, synthetic data)
```
