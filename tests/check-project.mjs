import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const pathFromRoot = path => resolve(root, path);
const required = [
  "index.html", "assets/styles.css", "assets/app.js", "assets/favicon.svg",
  "data/map-data.json", "vendor/leaflet/leaflet.js", "vendor/leaflet/leaflet.css",
  "scripts/update-map-data.mjs", "ATTRIBUTION.md", "LICENSE", ".nojekyll"
];

await Promise.all(required.map(path => access(pathFromRoot(path))));

const [html, css, app, mapText] = await Promise.all([
  readFile(pathFromRoot("index.html"), "utf8"),
  readFile(pathFromRoot("assets/styles.css"), "utf8"),
  readFile(pathFromRoot("assets/app.js"), "utf8"),
  readFile(pathFromRoot("data/map-data.json"), "utf8")
]);
const data = JSON.parse(mapText);

assert.match(html, /<title>Stevenage Street Challenge<\/title>/);
assert.match(html, /OpenStreetMap contributors/);
assert.match(html, /Europe\/London|today’s challenge/i);
assert.match(app, /timeZone:\s*"Europe\/London"/);
assert.match(app, /STREETS_PER_ROUND\s*=\s*5/);
assert.match(app, /TOTAL_STREETS\s*=\s*ROUND_COUNT\s*\*\s*STREETS_PER_ROUND/);
assert.match(html, /Fifteen streets/);
assert.match(app, /navigator\.clipboard/);
assert.match(app, /requestFullscreen/);
assert.doesNotMatch(css, /@import\s+url\(https?:/i, "Styles must not load remote resources");

const externalResources = [...html.matchAll(/<(?:script|link)[^>]+(?:src|href)="(https?:\/\/[^\"]+)"/gi)];
assert.equal(externalResources.length, 0, "Scripts and stylesheets must be bundled locally");

const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
assert.equal(new Set(ids).size, ids.length, "HTML ids must be unique");

assert.equal(data.meta.source, "OpenStreetMap contributors");
assert.equal(data.meta.licence, "ODbL 1.0");
assert.ok(data.roads.length >= 500, `Expected at least 500 named roads, found ${data.roads.length}`);
assert.ok(data.contextRoads.length >= 5000, "Context roads are unexpectedly sparse");
assert.ok(data.places.length >= 500, "Landscape features are unexpectedly sparse");
assert.ok(data.buildings.length >= 3000, "Building context is unexpectedly sparse");

const names = new Set();
const counts = { easy: 0, medium: 0, hard: 0 };
for (const road of data.roads) {
  assert.equal(typeof road.n, "string");
  assert.ok(!names.has(road.n), `Duplicate grouped road name: ${road.n}`);
  names.add(road.n);
  assert.ok(["easy", "medium", "hard"].includes(road.d));
  counts[road.d] += 1;
  assert.ok(road.l >= 70);
  assert.ok(Array.isArray(road.g) && road.g.length > 0);
  assert.ok(road.g.every(line => line.length >= 2 && line.every(point => point.length === 2 && point.every(Number.isFinite))));
}
for (const [difficulty, count] of Object.entries(counts)) assert.ok(count >= 15, `${difficulty} needs at least fifteen roads`);
for (const knownRoad of ["Six Hills Way", "Fairlands Way", "Gunnels Wood Road", "Broadhall Way"]) {
  assert.ok(names.has(knownRoad), `${knownRoad} is missing from the current map extract`);
}

const dataSizeMiB = Buffer.byteLength(mapText) / 1024 / 1024;
assert.ok(dataSizeMiB < 6, `Map data is too large (${dataSizeMiB.toFixed(2)} MiB)`);

console.log(`Project checks passed.`);
console.log(`${data.roads.length} named roads (${counts.easy} easy, ${counts.medium} medium, ${counts.hard} hard)`);
console.log(`${data.contextRoads.length} road segments, ${data.places.length} landscape features, ${data.buildings.length} buildings`);
console.log(`Bundled map: ${dataSizeMiB.toFixed(2)} MiB`);

