// Central configuration. Everything can be overridden through environment variables.

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

// Named regions. The app covers `config.domain`; the others are zoom/filter presets.
export const regions = {
  amazon: { label: 'Amazônia Legal', bbox: { south: -18.5, north: 5.5, west: -74, east: -43.5 } },
  brazil: { label: 'Brasil', bbox: { south: -34, north: 5.5, west: -74.5, east: -34.5 } },
  'south-america': { label: 'América do Sul', bbox: { south: -56, north: 13, west: -82, east: -34 } },
  'latin-america': { label: 'América Latina', bbox: { south: -56, north: 33, west: -118, east: -34 } },
};

const domain = regions[process.env.DOMAIN] ? process.env.DOMAIN : 'latin-america';

export const config = {
  port: num(process.env.PORT, 3000),
  dbPath: process.env.DB_PATH || 'data/queimadas.db',
  cacheDir: process.env.CACHE_DIR || 'data/cache',

  domain,
  bbox: regions[domain].bbox,

  // Weather / air-quality model grid. Only land nodes are fetched, and every node
  // costs one Open-Meteo "call" (free tier: 10k calls/day, 5k/hour, 600/min).
  gridStep: num(process.env.GRID_STEP, 2.5),
  // Resolution of the fire-ignition probability and smoke concentration grids.
  riskStep: num(process.env.RISK_STEP, 0.5),

  // How many past days of hotspots to load.
  fireHistoryDays: num(process.env.FIRE_HISTORY_DAYS, 7),

  refresh: {
    firesMin: num(process.env.REFRESH_FIRES_MIN, 15),
    weatherMin: num(process.env.REFRESH_WEATHER_MIN, 360),
    airMin: num(process.env.REFRESH_AIR_MIN, 60),
  },

  alerts: {
    // US AQI value at which an alert is raised (101 = "Unhealthy for Sensitive Groups").
    aqiThreshold: num(process.env.ALERT_AQI_THRESHOLD, 101),
    // Optional Slack/Discord/generic webhook that receives new alerts.
    webhookUrl: process.env.ALERT_WEBHOOK_URL || '',
  },

  // Optional NASA FIRMS key (free: https://firms.modaps.eosdis.nasa.gov/api/map_key/)
  // to add Mexico, Central America and the Caribbean, which INPE does not cover.
  firmsKey: process.env.FIRMS_MAP_KEY || '',

  sources: {
    inpe: 'https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/diario/America_Sul',
    firms: 'https://firms.modaps.eosdis.nasa.gov/api/area/csv',
    weather: 'https://api.open-meteo.com/v1/forecast',
    air: 'https://air-quality-api.open-meteo.com/v1/air-quality',
    elevation: 'https://api.open-meteo.com/v1/elevation',
  },
};

// Cities monitored for air quality alerts: Amazon fire-frontier towns, Brazilian state
// capitals and major Latin American cities.
const city = (id, name, state, country, lat, lon) => ({ id, name, state, country, lat, lon });
export const cities = [
  city('manaus', 'Manaus', 'AM', 'Brasil', -3.119, -60.022),
  city('porto-velho', 'Porto Velho', 'RO', 'Brasil', -8.761, -63.9),
  city('rio-branco', 'Rio Branco', 'AC', 'Brasil', -9.975, -67.81),
  city('belem', 'Belém', 'PA', 'Brasil', -1.456, -48.502),
  city('santarem', 'Santarém', 'PA', 'Brasil', -2.443, -54.708),
  city('macapa', 'Macapá', 'AP', 'Brasil', 0.035, -51.07),
  city('boa-vista', 'Boa Vista', 'RR', 'Brasil', 2.82, -60.672),
  city('palmas', 'Palmas', 'TO', 'Brasil', -10.184, -48.334),
  city('cuiaba', 'Cuiabá', 'MT', 'Brasil', -15.601, -56.097),
  city('sao-luis', 'São Luís', 'MA', 'Brasil', -2.53, -44.303),
  city('maraba', 'Marabá', 'PA', 'Brasil', -5.368, -49.118),
  city('altamira', 'Altamira', 'PA', 'Brasil', -3.204, -52.206),
  city('itaituba', 'Itaituba', 'PA', 'Brasil', -4.276, -55.984),
  city('novo-progresso', 'Novo Progresso', 'PA', 'Brasil', -7.147, -55.381),
  city('sao-felix-do-xingu', 'São Félix do Xingu', 'PA', 'Brasil', -6.645, -51.995),
  city('sinop', 'Sinop', 'MT', 'Brasil', -11.864, -55.509),
  city('alta-floresta', 'Alta Floresta', 'MT', 'Brasil', -9.875, -56.086),
  city('humaita', 'Humaitá', 'AM', 'Brasil', -7.506, -63.021),
  city('labrea', 'Lábrea', 'AM', 'Brasil', -7.259, -64.798),
  city('apui', 'Apuí', 'AM', 'Brasil', -7.197, -59.891),
  city('tefe', 'Tefé', 'AM', 'Brasil', -3.354, -64.711),
  city('ji-parana', 'Ji-Paraná', 'RO', 'Brasil', -10.885, -61.951),
  city('vilhena', 'Vilhena', 'RO', 'Brasil', -12.74, -60.146),
  city('cruzeiro-do-sul', 'Cruzeiro do Sul', 'AC', 'Brasil', -7.631, -72.67),
  city('imperatriz', 'Imperatriz', 'MA', 'Brasil', -5.526, -47.479),
  city('araguaina', 'Araguaína', 'TO', 'Brasil', -7.191, -48.207),
  city('brasilia', 'Brasília', 'DF', 'Brasil', -15.794, -47.882),
  city('sao-paulo', 'São Paulo', 'SP', 'Brasil', -23.55, -46.633),
  city('rio-de-janeiro', 'Rio de Janeiro', 'RJ', 'Brasil', -22.907, -43.173),
  city('belo-horizonte', 'Belo Horizonte', 'MG', 'Brasil', -19.917, -43.934),
  city('salvador', 'Salvador', 'BA', 'Brasil', -12.971, -38.501),
  city('fortaleza', 'Fortaleza', 'CE', 'Brasil', -3.732, -38.527),
  city('recife', 'Recife', 'PE', 'Brasil', -8.048, -34.877),
  city('teresina', 'Teresina', 'PI', 'Brasil', -5.089, -42.802),
  city('natal', 'Natal', 'RN', 'Brasil', -5.795, -35.209),
  city('joao-pessoa', 'João Pessoa', 'PB', 'Brasil', -7.119, -34.845),
  city('maceio', 'Maceió', 'AL', 'Brasil', -9.665, -35.735),
  city('aracaju', 'Aracaju', 'SE', 'Brasil', -10.947, -37.073),
  city('goiania', 'Goiânia', 'GO', 'Brasil', -16.686, -49.264),
  city('campo-grande', 'Campo Grande', 'MS', 'Brasil', -20.469, -54.62),
  city('corumba', 'Corumbá', 'MS', 'Brasil', -19.009, -57.651),
  city('curitiba', 'Curitiba', 'PR', 'Brasil', -25.428, -49.273),
  city('florianopolis', 'Florianópolis', 'SC', 'Brasil', -27.595, -48.548),
  city('porto-alegre', 'Porto Alegre', 'RS', 'Brasil', -30.035, -51.218),
  city('vitoria', 'Vitória', 'ES', 'Brasil', -20.315, -40.312),
  city('barreiras', 'Barreiras', 'BA', 'Brasil', -12.153, -44.99),
  city('bogota', 'Bogotá', '', 'Colômbia', 4.711, -74.072),
  city('medellin', 'Medellín', '', 'Colômbia', 6.244, -75.581),
  city('leticia', 'Leticia', '', 'Colômbia', -4.215, -69.94),
  city('caracas', 'Caracas', '', 'Venezuela', 10.48, -66.904),
  city('quito', 'Quito', '', 'Equador', -0.18, -78.468),
  city('lima', 'Lima', '', 'Peru', -12.046, -77.043),
  city('iquitos', 'Iquitos', '', 'Peru', -3.749, -73.253),
  city('pucallpa', 'Pucallpa', '', 'Peru', -8.379, -74.554),
  city('puerto-maldonado', 'Puerto Maldonado', '', 'Peru', -12.593, -69.189),
  city('la-paz', 'La Paz', '', 'Bolívia', -16.5, -68.15),
  city('santa-cruz', 'Santa Cruz de la Sierra', '', 'Bolívia', -17.784, -63.182),
  city('trinidad-bo', 'Trinidad', '', 'Bolívia', -14.833, -64.9),
  city('cobija', 'Cobija', '', 'Bolívia', -11.026, -68.769),
  city('asuncion', 'Asunción', '', 'Paraguai', -25.264, -57.576),
  city('buenos-aires', 'Buenos Aires', '', 'Argentina', -34.604, -58.382),
  city('cordoba-ar', 'Córdoba', '', 'Argentina', -31.42, -64.188),
  city('corrientes', 'Corrientes', '', 'Argentina', -27.469, -58.83),
  city('salta', 'Salta', '', 'Argentina', -24.782, -65.423),
  city('santiago', 'Santiago', '', 'Chile', -33.449, -70.669),
  city('montevideo', 'Montevideo', '', 'Uruguai', -34.901, -56.164),
  city('georgetown', 'Georgetown', '', 'Guiana', 6.801, -58.155),
  city('paramaribo', 'Paramaribo', '', 'Suriname', 5.852, -55.204),
  city('cayenne', 'Cayenne', '', 'Guiana Francesa', 4.938, -52.335),
  city('panama', 'Cidade do Panamá', '', 'Panamá', 8.983, -79.517),
  city('san-jose-cr', 'San José', '', 'Costa Rica', 9.928, -84.091),
  city('managua', 'Managua', '', 'Nicarágua', 12.114, -86.236),
  city('tegucigalpa', 'Tegucigalpa', '', 'Honduras', 14.072, -87.192),
  city('san-salvador', 'San Salvador', '', 'El Salvador', 13.692, -89.218),
  city('guatemala', 'Cidade da Guatemala', '', 'Guatemala', 14.634, -90.506),
  city('merida', 'Mérida', '', 'México', 20.967, -89.623),
  city('mexico-city', 'Cidade do México', '', 'México', 19.433, -99.133),
  city('guadalajara', 'Guadalajara', '', 'México', 20.659, -103.349),
  city('monterrey', 'Monterrey', '', 'México', 25.686, -100.316),
  city('havana', 'Havana', '', 'Cuba', 23.113, -82.366),
  city('santo-domingo', 'Santo Domingo', '', 'República Dominicana', 18.486, -69.931),
  city('port-au-prince', 'Port-au-Prince', '', 'Haiti', 18.594, -72.307),
].filter((c) => c.lat >= config.bbox.south && c.lat <= config.bbox.north && c.lon >= config.bbox.west && c.lon <= config.bbox.east);

// US EPA AQI categories.
export const aqiLevels = [
  { max: 50, key: 'good', label: 'Boa', color: '#00a65a' },
  { max: 100, key: 'moderate', label: 'Moderada', color: '#e5c300' },
  { max: 150, key: 'usg', label: 'Ruim para grupos sensíveis', color: '#ff7e00' },
  { max: 200, key: 'unhealthy', label: 'Ruim', color: '#e3001b' },
  { max: 300, key: 'very-unhealthy', label: 'Muito ruim', color: '#8f3f97' },
  { max: Infinity, key: 'hazardous', label: 'Perigosa', color: '#7e0023' },
];

export function aqiLevel(aqi) {
  if (aqi == null || Number.isNaN(aqi)) return null;
  const idx = aqiLevels.findIndex((l) => aqi <= l.max);
  return { ...aqiLevels[idx], rank: idx };
}
