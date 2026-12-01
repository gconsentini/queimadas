# 🔥 Queimadas Monitor

Real-time monitoring, short-term prediction and air-quality alerts for the fires
(*queimadas*) burning in the Brazilian Amazon, on an interactive map.

- **Live data:** satellite fire hotspots, weather, wind (surface and smoke-transport level) and air quality (AQI, PM2.5, CO, aerosol optical depth).
- **Predictions:**
  - where fires will burn in the next 3 days;
  - how active fires will spread over the next 24h;
  - where the smoke will travel over the next 48h.
- **Alerts:** bad air quality now or in the forecast, fast-rising AQI, incoming smoke plumes and fires close to cities. They show in the app, as browser notifications and through an optional Slack/Discord webhook.
- **Watch points:** click anywhere on the map to receive alerts for that place.

No API keys and no npm dependencies are needed. It runs on Node.js ≥ 22.5 only (it uses the built-in `fetch`, `node:sqlite` and `node:test`).

## Quick start

```bash
git clone git@github.com:gconsentini/queimadas.git
cd queimadas
npm start            # http://localhost:3000
```

The first data load takes about 15 seconds. Then:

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
| Fire hotspots (all satellites, with FRP, biome, days without rain and fire risk) | [INPE – Programa Queimadas](https://terrabrasilis.dpi.inpe.br/queimadas/portal/), daily CSVs | 15 min |
| Weather: temperature, humidity, precipitation, wind at 10 m and 850 hPa (past 6 days + 3-day forecast) | [Open-Meteo](https://open-meteo.com/en/docs) | 3 h |
| Air quality: US AQI, PM2.5, PM10, CO, aerosol optical depth (CAMS forecast) | [Open-Meteo Air Quality](https://open-meteo.com/en/docs/air-quality-api) | 1 h (cities) and 3 h (grid) |

Weather and air quality are sampled on a 2° grid over the Legal Amazon, plus 26 cities and any user watch points. The models run on a 0.5° grid.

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

The model is **back-tested** on yesterday, using only earlier days for training. Its AUC and hit rate are shown in the app next to a persistence baseline ("burned yesterday ⇒ burns today"), so you can see whether weather and wind add skill. In a first live run the model scored an AUC of 0.957 against 0.926 for the baseline.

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
| `ALERT_WEBHOOK_URL` | – | Slack/Discord/Mattermost-compatible webhook for new alerts |
| `ALERT_AQI_THRESHOLD` | `101` | AQI threshold for the monitored cities |
| `GRID_STEP` / `RISK_STEP` | `2` / `0.5` | Weather grid / model grid resolution in degrees |
| `FIRE_HISTORY_DAYS` | `7` | Days of hotspots used for the map and for training |
| `REFRESH_FIRES_MIN` / `REFRESH_WEATHER_MIN` / `REFRESH_AIR_MIN` | `15` / `180` / `60` | Refresh intervals |

The defaults use about 4,000 Open-Meteo calls a day, within the free tier (10,000 a day) for non-commercial use.

## API

| Endpoint | Returns |
|---|---|
| `GET /api/status` | Last refresh times and errors |
| `GET /api/stats` | Detections per day, by state and by biome |
| `GET /api/fires?hours=24&biome=Amazônia` | Hotspots (compact rows) |
| `GET /api/clusters` | Fire clusters with spread forecasts |
| `GET /api/grid?hours=0` | Weather, wind, danger and air quality on the grid, at +N hours |
| `GET /api/locations` | Cities and watch points: AQI now, 48 h forecast, smoke series, history |
| `GET /api/predictions/ignition` | Fire probability grids, back-test metrics and coefficients |
| `GET /api/predictions/smoke` | Smoke concentration snapshots, 0–48 h |
| `GET /api/point?lat=&lon=` | Everything known about one point |
| `GET /api/alerts`, `GET /api/alerts/stream` | Active and recent alerts, live SSE stream |
| `GET/POST /api/watchpoints`, `DELETE /api/watchpoints/:id` | Manage watch points |

## Project layout

```
src/
  server.js            HTTP server, REST API, SSE, static files
  monitor.js           refresh scheduling, model runs, read models
  sources/             INPE and Open-Meteo clients
  models/              fire danger, clustering, spread, ignition, smoke
  alerts/engine.js     alert rules, de-duplication, webhook
public/                Leaflet map front end (no build step)
test/                  node:test unit tests (offline, synthetic data)
```
