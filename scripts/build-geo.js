// Builds public/geo/mapa.json: Brazilian municipalities and states (IBGE) plus the
// Latin American countries (Natural Earth via world-atlas), simplified and packed.
//
//   node scripts/build-geo.js
//
// Rings are stored as flat integer arrays in thousandths of a degree, delta-encoded:
// [lon0, lat0, dLon1, dLat1, ...].
import { writeFile, mkdir } from 'node:fs/promises';
import { regions } from '../src/config.js';

const IBGE = 'https://servicodados.ibge.gov.br/api';
const MALHA = (level) => `${IBGE}/v3/malhas/paises/BR?formato=application/vnd.geo%2Bjson&qualidade=minima&intrarregiao=${level}`;
const WORLD = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json';

const UF = {
  11: 'RO', 12: 'AC', 13: 'AM', 14: 'RR', 15: 'PA', 16: 'AP', 17: 'TO', 21: 'MA', 22: 'PI', 23: 'CE', 24: 'RN', 25: 'PB', 26: 'PE', 27: 'AL', 28: 'SE', 29: 'BA',
  31: 'MG', 32: 'ES', 33: 'RJ', 35: 'SP', 41: 'PR', 42: 'SC', 43: 'RS', 50: 'MS', 51: 'MT', 52: 'GO', 53: 'DF',
};
const UF_NAME = {
  RO: 'Rondônia', AC: 'Acre', AM: 'Amazonas', RR: 'Roraima', PA: 'Pará', AP: 'Amapá', TO: 'Tocantins', MA: 'Maranhão', PI: 'Piauí', CE: 'Ceará', RN: 'Rio Grande do Norte',
  PB: 'Paraíba', PE: 'Pernambuco', AL: 'Alagoas', SE: 'Sergipe', BA: 'Bahia', MG: 'Minas Gerais', ES: 'Espírito Santo', RJ: 'Rio de Janeiro', SP: 'São Paulo', PR: 'Paraná',
  SC: 'Santa Catarina', RS: 'Rio Grande do Sul', MS: 'Mato Grosso do Sul', MT: 'Mato Grosso', GO: 'Goiás', DF: 'Distrito Federal',
};
// Natural Earth name -> [name used by the fire data, Portuguese name].
const COUNTRY = {
  Argentina: ['Argentina', 'Argentina'], Bolivia: ['Bolivia', 'Bolívia'], Brazil: ['Brasil', 'Brasil'], Chile: ['Chile', 'Chile'], Colombia: ['Colombia', 'Colômbia'],
  Ecuador: ['Ecuador', 'Equador'], Guyana: ['Guyana', 'Guiana'], Paraguay: ['Paraguay', 'Paraguai'], Peru: ['Peru', 'Peru'], Suriname: ['Suriname', 'Suriname'],
  Uruguay: ['Uruguay', 'Uruguai'], Venezuela: ['Venezuela', 'Venezuela'], France: ['French Guiana', 'Guiana Francesa'], Mexico: ['Mexico', 'México'],
  Guatemala: ['Guatemala', 'Guatemala'], Belize: ['Belize', 'Belize'], Honduras: ['Honduras', 'Honduras'], 'El Salvador': ['El Salvador', 'El Salvador'],
  Nicaragua: ['Nicaragua', 'Nicarágua'], 'Costa Rica': ['Costa Rica', 'Costa Rica'], Panama: ['Panama', 'Panamá'], Cuba: ['Cuba', 'Cuba'], Haiti: ['Haiti', 'Haiti'],
  'Dominican Rep.': ['Dominican Republic', 'República Dominicana'], Jamaica: ['Jamaica', 'Jamaica'], 'Puerto Rico': ['Puerto Rico', 'Porto Rico'],
  'Trinidad and Tobago': ['Trinidad and Tobago', 'Trinidad e Tobago'], Bahamas: ['Bahamas', 'Bahamas'], 'United States of America': ['United States', 'Estados Unidos'],
  'Falkland Is.': ['Falkland Islands', 'Ilhas Malvinas'],
};

const bbox = regions['latin-america'].bbox;
const get = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
};

const pack = (ring) => {
  const out = [];
  let px = 0;
  let py = 0;
  for (const [lon, lat] of ring) {
    const x = Math.round(lon * 1000);
    const y = Math.round(lat * 1000);
    if (out.length && x === px && y === py) continue;
    out.push(x - px, y - py);
    px = x;
    py = y;
  }
  return out;
};

const polysOf = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);

function ringArea(r) {
  let a = 0;
  for (let k = 0, n = r.length; k < n; k++) {
    const [x0, y0] = r[k];
    const [x1, y1] = r[(k + 1) % n];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/** Centroid of the largest outer ring, as [lat, lon]. */
function labelPoint(polys) {
  const ring = polys.map((p) => p[0]).sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)))[0];
  const A = ringArea(ring);
  let cx = 0;
  let cy = 0;
  for (let k = 0, n = ring.length; k < n; k++) {
    const [x0, y0] = ring[k];
    const [x1, y1] = ring[(k + 1) % n];
    const f = x0 * y1 - x1 * y0;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  return [+(cy / (6 * A)).toFixed(3), +(cx / (6 * A)).toFixed(3)];
}

/** Decodes a TopoJSON object into GeoJSON-like geometries. */
function topoFeatures(topo, name) {
  const { scale, translate } = topo.transform;
  const arcs = topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => [(x += dx) * scale[0] + translate[0], (y += dy) * scale[1] + translate[1]]);
  });
  const ring = (idx) =>
    idx.flatMap((i, k) => {
      const a = i < 0 ? [...arcs[~i]].reverse() : arcs[i];
      return k ? a.slice(1) : a;
    });
  return topo.objects[name].geometries.map((g) => ({
    properties: g.properties,
    geometry: {
      type: g.type,
      coordinates: g.type === 'Polygon' ? g.arcs.map(ring) : g.type === 'MultiPolygon' ? g.arcs.map((p) => p.map(ring)) : [],
    },
  }));
}

const overlaps = (ring) => {
  const lons = ring.map((p) => p[0]);
  const lats = ring.map((p) => p[1]);
  return Math.max(...lons) >= bbox.west - 5 && Math.min(...lons) <= bbox.east + 5 && Math.max(...lats) >= bbox.south - 5 && Math.min(...lats) <= bbox.north + 5;
};

const [munGeo, ufGeo, world, names] = await Promise.all([get(MALHA('municipio')), get(MALHA('UF')), get(WORLD), get(`${IBGE}/v1/localidades/municipios?view=nivelado`)]);
const munName = new Map(names.map((m) => [String(m['municipio-id']), m['municipio-nome']]));

const municipalities = munGeo.features.map((f) => ({
  id: Number(f.properties.codarea),
  name: munName.get(f.properties.codarea) ?? '',
  polys: polysOf(f.geometry).map((p) => p.map(pack)),
}));

const states = ufGeo.features.map((f) => {
  const uf = UF[f.properties.codarea];
  const polys = polysOf(f.geometry);
  return { code: Number(f.properties.codarea), uf, name: UF_NAME[uf], label: labelPoint(polys), polys: polys.map((p) => p.map(pack)) };
});

const countries = [];
for (const f of topoFeatures(world, 'countries')) {
  const names = COUNTRY[f.properties.name];
  if (!names || !f.geometry.coordinates.length) continue;
  const polys = polysOf(f.geometry).filter((p) => overlaps(p[0]));
  if (!polys.length) continue;
  countries.push({ key: names[0], name: names[1], label: labelPoint(polys), polys: polys.map((p) => p.map(pack)) });
}

await mkdir(new URL('../public/geo/', import.meta.url), { recursive: true });
const out = new URL('../public/geo/mapa.json', import.meta.url);
const json = JSON.stringify({ source: 'IBGE malhas (qualidade mínima), Natural Earth 1:50m via world-atlas', countries, states, municipalities });
await writeFile(out, json);
console.log(`wrote ${out.pathname}: ${(json.length / 1e6).toFixed(2)} MB, ${countries.length} countries, ${states.length} states, ${municipalities.length} municipalities`);
