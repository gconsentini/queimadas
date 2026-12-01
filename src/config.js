// Central configuration. Everything can be overridden through environment variables.

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  port: num(process.env.PORT, 3000),
  dbPath: process.env.DB_PATH || 'data/queimadas.db',

  // Legal Amazon bounding box (approximate).
  bbox: { south: -18.5, north: 5.5, west: -74, east: -43.5 },

  // Weather / air-quality model grid. Every node costs one Open-Meteo "call",
  // so keep this coarse (free tier: 10k calls/day, 600/min).
  gridStep: num(process.env.GRID_STEP, 2),
  // Resolution of the fire-ignition probability and smoke concentration grids.
  riskStep: num(process.env.RISK_STEP, 0.5),

  // How many past days of INPE hotspots to load.
  fireHistoryDays: num(process.env.FIRE_HISTORY_DAYS, 7),

  refresh: {
    firesMin: num(process.env.REFRESH_FIRES_MIN, 15),
    weatherMin: num(process.env.REFRESH_WEATHER_MIN, 180),
    airMin: num(process.env.REFRESH_AIR_MIN, 60),
  },

  alerts: {
    // US AQI value at which an alert is raised (101 = "Unhealthy for Sensitive Groups").
    aqiThreshold: num(process.env.ALERT_AQI_THRESHOLD, 101),
    // Optional Slack/Discord/generic webhook that receives new alerts.
    webhookUrl: process.env.ALERT_WEBHOOK_URL || '',
  },

  sources: {
    inpe: 'https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/diario/Brasil',
    weather: 'https://api.open-meteo.com/v1/forecast',
    air: 'https://air-quality-api.open-meteo.com/v1/air-quality',
  },
};

// Cities monitored for air quality alerts (state capitals and fire-frontier towns).
export const cities = [
  { id: 'manaus', name: 'Manaus', state: 'AM', lat: -3.119, lon: -60.022 },
  { id: 'porto-velho', name: 'Porto Velho', state: 'RO', lat: -8.761, lon: -63.9 },
  { id: 'rio-branco', name: 'Rio Branco', state: 'AC', lat: -9.975, lon: -67.81 },
  { id: 'belem', name: 'Belém', state: 'PA', lat: -1.456, lon: -48.502 },
  { id: 'santarem', name: 'Santarém', state: 'PA', lat: -2.443, lon: -54.708 },
  { id: 'macapa', name: 'Macapá', state: 'AP', lat: 0.035, lon: -51.07 },
  { id: 'boa-vista', name: 'Boa Vista', state: 'RR', lat: 2.82, lon: -60.672 },
  { id: 'palmas', name: 'Palmas', state: 'TO', lat: -10.184, lon: -48.334 },
  { id: 'cuiaba', name: 'Cuiabá', state: 'MT', lat: -15.601, lon: -56.097 },
  { id: 'sao-luis', name: 'São Luís', state: 'MA', lat: -2.53, lon: -44.303 },
  { id: 'maraba', name: 'Marabá', state: 'PA', lat: -5.368, lon: -49.118 },
  { id: 'altamira', name: 'Altamira', state: 'PA', lat: -3.204, lon: -52.206 },
  { id: 'itaituba', name: 'Itaituba', state: 'PA', lat: -4.276, lon: -55.984 },
  { id: 'novo-progresso', name: 'Novo Progresso', state: 'PA', lat: -7.147, lon: -55.381 },
  { id: 'sao-felix-do-xingu', name: 'São Félix do Xingu', state: 'PA', lat: -6.645, lon: -51.995 },
  { id: 'sinop', name: 'Sinop', state: 'MT', lat: -11.864, lon: -55.509 },
  { id: 'alta-floresta', name: 'Alta Floresta', state: 'MT', lat: -9.875, lon: -56.086 },
  { id: 'humaita', name: 'Humaitá', state: 'AM', lat: -7.506, lon: -63.021 },
  { id: 'labrea', name: 'Lábrea', state: 'AM', lat: -7.259, lon: -64.798 },
  { id: 'apui', name: 'Apuí', state: 'AM', lat: -7.197, lon: -59.891 },
  { id: 'tefe', name: 'Tefé', state: 'AM', lat: -3.354, lon: -64.711 },
  { id: 'ji-parana', name: 'Ji-Paraná', state: 'RO', lat: -10.885, lon: -61.951 },
  { id: 'vilhena', name: 'Vilhena', state: 'RO', lat: -12.74, lon: -60.146 },
  { id: 'cruzeiro-do-sul', name: 'Cruzeiro do Sul', state: 'AC', lat: -7.631, lon: -72.67 },
  { id: 'imperatriz', name: 'Imperatriz', state: 'MA', lat: -5.526, lon: -47.479 },
  { id: 'araguaina', name: 'Araguaína', state: 'TO', lat: -7.191, lon: -48.207 },
];

// US EPA AQI categories.
export const aqiLevels = [
  { max: 50, key: 'good', label: 'Good', color: '#00a65a' },
  { max: 100, key: 'moderate', label: 'Moderate', color: '#e5c300' },
  { max: 150, key: 'usg', label: 'Unhealthy for sensitive groups', color: '#ff7e00' },
  { max: 200, key: 'unhealthy', label: 'Unhealthy', color: '#e3001b' },
  { max: 300, key: 'very-unhealthy', label: 'Very unhealthy', color: '#8f3f97' },
  { max: Infinity, key: 'hazardous', label: 'Hazardous', color: '#7e0023' },
];

export function aqiLevel(aqi) {
  if (aqi == null || Number.isNaN(aqi)) return null;
  const idx = aqiLevels.findIndex((l) => aqi <= l.max);
  return { ...aqiLevels[idx], rank: idx };
}
