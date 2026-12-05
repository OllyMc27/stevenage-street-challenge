#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = resolve(ROOT, "data/map-data.json");
const BBOX = "51.865,-0.245,51.965,-0.135";
const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.nchc.org.tw/api/interpreter"
];

const queries = {
  roads: `[out:json][timeout:180];way["highway"](${BBOX});out tags geom;`,
  places: `[out:json][timeout:180];(
    way["landuse"~"^(grass|forest|meadow|recreation_ground|village_green|cemetery|allotments)$"](${BBOX});
    way["leisure"~"^(park|garden|nature_reserve|pitch|playground)$"](${BBOX});
    way["natural"~"^(wood|water|wetland|scrub|heath)$"](${BBOX});
    way["waterway"](${BBOX});
    way["railway"~"^(rail|light_rail|platform)$"](${BBOX});
  );out tags geom;`,
  buildings: `[out:json][timeout:240];way["building"](${BBOX});out tags geom;`
};

async function fetchOverpass(label, query) {
  let lastError;
  for (const endpoint of ENDPOINTS) {
    try {
      process.stdout.write(`Downloading ${label} from ${new URL(endpoint).host}... `);
      const requestUrl = `${endpoint}?data=${encodeURIComponent(query)}`;
      const response = await fetch(requestUrl, {
        headers: {
          "user-agent": "StevenageStreetChallengeDataUpdater/1.0"
        },
        signal: AbortSignal.timeout(300_000)
      });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      const json = await response.json();
      console.log(`${json.elements?.length ?? 0} ways`);
      return json.elements ?? [];
    } catch (error) {
      lastError = error;
      console.log(`failed (${error.message})`);
    }
  }
  throw new Error(`Unable to retrieve ${label}: ${lastError?.message ?? "unknown error"}`);
}

function decodeXml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)));
}

function attributes(source) {
  const values = {};
  for (const match of source.matchAll(/([\w:]+)="([^"]*)"/g)) values[match[1]] = decodeXml(match[2]);
  return values;
}

function parseOsmXml(xml, ways) {
  const nodes = new Map();
  for (const match of xml.matchAll(/<node\b([^>]*)>/g)) {
    const attrs = attributes(match[1]);
    if (attrs.id && attrs.lon && attrs.lat) nodes.set(attrs.id, { lon: Number(attrs.lon), lat: Number(attrs.lat) });
  }
  for (const match of xml.matchAll(/<way\b([^>]*)>([\s\S]*?)<\/way>/g)) {
    const attrs = attributes(match[1]);
    if (!attrs.id || ways.has(attrs.id)) continue;
    const body = match[2];
    const tags = {};
    for (const tag of body.matchAll(/<tag\b([^>]*)\/>/g)) {
      const pair = attributes(tag[1]);
      if (pair.k) tags[pair.k] = pair.v ?? "";
    }
    const geometry = [...body.matchAll(/<nd\b([^>]*)\/>/g)]
      .map(nd => nodes.get(attributes(nd[1]).ref))
      .filter(Boolean);
    if (geometry.length >= 2) ways.set(attrs.id, { type: "way", id: Number(attrs.id), tags, geometry });
  }
}

async function fetchOsmTiles() {
  const [south, west, north, east] = BBOX.split(",").map(Number);
  const tileSize = 0.025;
  const tiles = [];
  for (let lat = south; lat < north; lat += tileSize) {
    for (let lon = west; lon < east; lon += tileSize) {
      tiles.push([
        lon,
        lat,
        Math.min(east, Number((lon + tileSize).toFixed(6))),
        Math.min(north, Number((lat + tileSize).toFixed(6)))
      ]);
    }
  }
  console.log(`Falling back to ${tiles.length} official OpenStreetMap API tiles.`);
  const ways = new Map();
  for (let index = 0; index < tiles.length; index += 1) {
    const bbox = tiles[index].join(",");
    process.stdout.write(`Downloading tile ${index + 1}/${tiles.length}... `);
    const response = await fetch(`https://api.openstreetmap.org/api/0.6/map?bbox=${bbox}`, {
      headers: { "user-agent": "StevenageStreetChallengeDataUpdater/1.0" },
      signal: AbortSignal.timeout(300_000)
    });
    if (!response.ok) throw new Error(`OpenStreetMap tile ${index + 1} failed: ${response.status} ${response.statusText}`);
    parseOsmXml(await response.text(), ways);
    console.log(`${ways.size} unique ways collected`);
  }
  return [...ways.values()];
}

function round(value) {
  return Number(value.toFixed(5));
}

function pointDistance(a, b) {
  const dx = (a[0] - b[0]) * Math.cos(((a[1] + b[1]) * Math.PI) / 360);
  const dy = a[1] - b[1];
  return Math.sqrt(dx * dx + dy * dy) * 111_320;
}

function perpendicularDistance(point, start, end) {
  const x = point[0], y = point[1];
  const x1 = start[0], y1 = start[1], x2 = end[0], y2 = end[1];
  const dx = x2 - x1, dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(x - x1, y - y1);
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}

function simplify(points, tolerance = 0.000025) {
  if (points.length <= 2) return points;
  let max = 0, index = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const distance = perpendicularDistance(points[i], points[0], points.at(-1));
    if (distance > max) { max = distance; index = i; }
  }
  if (max <= tolerance) return [points[0], points.at(-1)];
  return [...simplify(points.slice(0, index + 1), tolerance).slice(0, -1), ...simplify(points.slice(index), tolerance)];
}

function coordinates(element, tolerance) {
  const raw = (element.geometry ?? []).map(({ lon, lat }) => [round(lon), round(lat)]);
  return simplify(raw, tolerance);
}

function lengthOf(lines) {
  return Math.round(lines.reduce((total, line) => total + line.slice(1).reduce((sum, point, index) => sum + pointDistance(line[index], point), 0), 0));
}

function centroid(lines) {
  let total = 0, lon = 0, lat = 0;
  for (const line of lines) {
    for (let index = 1; index < line.length; index += 1) {
      const distance = pointDistance(line[index - 1], line[index]);
      total += distance;
      lon += ((line[index - 1][0] + line[index][0]) / 2) * distance;
      lat += ((line[index - 1][1] + line[index][1]) / 2) * distance;
    }
  }
  if (!total) return lines[0]?.[0] ?? [-0.195, 51.902];
  return [round(lon / total), round(lat / total)];
}

const roadRank = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4, unclassified: 5, residential: 6, living_street: 7, service: 8 };
const curatedEasy = new Set([
  "Six Hills Way", "Fairlands Way", "Gunnels Wood Road", "Broadhall Way", "Monkswood Way",
  "Lytton Way", "St George's Way", "Gresley Way", "Stevenage Road", "Hitchin Road",
  "London Road", "North Road", "Bedford Road", "Chells Way", "Chells Lane", "Grace Way"
]);

function buildRoads(elements) {
  const groups = new Map();
  const context = [];
  for (const element of elements) {
    const line = coordinates(element, 0.000018);
    if (line.length < 2) continue;
    const type = element.tags?.highway ?? "road";
    context.push({ t: type, c: line });
    const name = element.tags?.name?.trim();
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, { name, lines: [], types: [], junction: false });
    const group = groups.get(name);
    group.lines.push(line);
    group.types.push(type);
    group.junction ||= element.tags?.junction === "roundabout";
  }

  const playable = [...groups.values()].map(group => {
    const length = lengthOf(group.lines);
    const type = group.types.sort((a, b) => (roadRank[a] ?? 50) - (roadRank[b] ?? 50))[0];
    let difficulty = "hard";
    if (curatedEasy.has(group.name) || (["trunk", "primary", "secondary"].includes(type) && length >= 650)) difficulty = "easy";
    else if (["tertiary", "unclassified"].includes(type) || length >= 650) difficulty = "medium";
    return { n: group.name, t: type, d: difficulty, l: length, p: centroid(group.lines), g: group.lines };
  }).filter(road => road.l >= 70 && !/^(A|B|M)\d+($|\s)/i.test(road.n));

  playable.sort((a, b) => a.n.localeCompare(b.n, "en-GB"));
  return { playable, context };
}

function featureType(tags) {
  if (tags.railway) return "rail";
  if (tags.waterway) return "water-line";
  if (tags.natural === "water" || tags.natural === "wetland") return "water";
  if (tags.natural === "wood" || tags.landuse === "forest") return "wood";
  if (tags.leisure === "pitch") return "pitch";
  return "green";
}

function buildPlaces(elements) {
  return elements.map(element => ({
    t: featureType(element.tags ?? {}),
    c: coordinates(element, 0.00004)
  })).filter(feature => feature.c.length >= 2);
}

function buildBuildings(elements) {
  const records = [];
  const cells = new Map();
  for (const element of elements) {
    const coords = coordinates(element, 0.00002);
    if (coords.length < 4) continue;
    const mid = coords[Math.floor(coords.length / 2)];
    const key = `${Math.floor(mid[0] * 500)}:${Math.floor(mid[1] * 500)}`;
    const used = cells.get(key) ?? 0;
    if (used >= 8) continue;
    cells.set(key, used + 1);
    records.push(coords);
  }
  return records;
}

let roadElements;
let placeElements;
let buildingElements;
try {
  [roadElements, placeElements, buildingElements] = await Promise.all([
    fetchOverpass("roads", queries.roads),
    fetchOverpass("landscape", queries.places),
    fetchOverpass("buildings", queries.buildings)
  ]);
} catch (error) {
  console.warn(`Overpass unavailable: ${error.message}`);
  const elements = await fetchOsmTiles();
  roadElements = elements.filter(element => element.tags.highway);
  buildingElements = elements.filter(element => element.tags.building);
  placeElements = elements.filter(element =>
    element.tags.railway || element.tags.waterway || element.tags.natural || element.tags.leisure || element.tags.landuse
  );
}

const { playable, context } = buildRoads(roadElements);
const payload = {
  meta: {
    source: "OpenStreetMap contributors",
    licence: "ODbL 1.0",
    licenceUrl: "https://www.openstreetmap.org/copyright",
    generated: new Date().toISOString(),
    bbox: BBOX.split(",").map(Number)
  },
  roads: playable,
  contextRoads: context,
  places: buildPlaces(placeElements),
  buildings: buildBuildings(buildingElements)
};

await mkdir(dirname(OUTPUT), { recursive: true });
await writeFile(OUTPUT, JSON.stringify(payload));
const size = Buffer.byteLength(JSON.stringify(payload));
console.log(`Wrote ${OUTPUT}`);
console.log(`${playable.length} playable road names, ${context.length} road segments, ${payload.places.length} landscape features, ${payload.buildings.length} buildings`);
console.log(`${(size / 1024 / 1024).toFixed(2)} MiB`);

