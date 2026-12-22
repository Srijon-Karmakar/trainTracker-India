import * as loko from './loko.js';
import { buildTrack, estimateKm, pointAt, scheduledPoint, splitAlong, toAlong } from './geo.js';
import { Basemap } from './basemap.js';
import { addTrainIcons, trainIcon } from './trainIcon.js';
import { icon } from './icons.js';
import { railsInView } from './rails.js';
import { Sheet, wide } from './sheet.js';
import { bearingOf, OTHERS_ZOOM, Trains3D } from './train3d.js';
import { paceOf, TYPES, trainType, typeName } from './trainTypes.js';

const $ = (id) => document.getElementById(id);
const INDIA = [[68, 6.5], [97.5, 36]];
const EMPTY = { type: 'FeatureCollection', features: [] };
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

let snapshot = null; // all trains, timetable positions
let train = null; // followed train
let track = null;
let wanted = null; // number the user asked for; guards against late replies
let station = null; // where the clicked run was last seen, to tell apart runs of one train
let mapTimer, trainTimer;
let tapped = null; // where on the map the followed train was tapped; null if it came from search or a link
const hiddenTypes = new Set();

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

// A card that folds to its title. Cards are rebuilt on every refresh, so what was folded is kept here.
const folded = new Set();
function foldCard(id, className, title, ...children) {
  const card = el('details', `card ${className}`, el('summary', '', el('span', '', title), icon('chevron')), ...children);
  card.open = !folded.has(id);
  card.ontoggle = () => { if (card.open) folded.delete(id); else folded.add(id); };
  return card;
}

for (const node of document.querySelectorAll('[data-icon]')) node.append(icon(node.dataset.icon));

// Loko first, called from this browser; our own server (RailRadar) if it fails.
async function either(primary, url) {
  try { return await primary(); } catch (e) {
    console.info('Loko unavailable, trying the server:', e.message);
    return get(url);
  }
}

async function get(url) {
  let res;
  try { res = await fetch(url); } catch { throw new Error('The tracker server is not responding. Is it still running?'); }
  const body = await res.json();
  if (res.ok) return body;
  const messages = {
    401: 'RailRadar rejected the API key. Check RAILRADAR_API_KEY in .env, then restart the server.',
    429: 'The RailRadar request limit has been reached. Try again later or upgrade the plan.',
  };
  throw Object.assign(new Error(messages[res.status] ?? body.message), { status: res.status });
}

/* ---------- time ---------- */
const clock = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
const hhmm = (iso) => (iso && !Number.isNaN(Date.parse(iso)) ? clock.format(new Date(iso)) : null);
function ago(ms) {
  const min = Math.floor((Date.now() - ms) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return min < 1440 ? `${Math.floor(min / 60)} h ago` : `${Math.floor(min / 1440)} d ago`;
}

/* ---------- map ---------- */
const map = new maplibregl.Map({
  container: 'map',
  bounds: INDIA,
  maxPitch: 70,
  pixelRatio: Math.min(devicePixelRatio, 2), // sharper than this only costs a phone battery
  canvasContextAttributes: { antialias: true },
  fitBoundsOptions: { padding: 20 },
  attributionControl: { compact: true, customAttribution: 'Train data: <a href="https://loko.devh.in">Loko</a>, <a href="https://railradar.in">RailRadar</a>' },
});
const basemap = new Basemap();
basemap.load(map);
map.addControl(basemap, 'top-right');
// Credits start open, then fold into their button so they don't cover a phone's map.
setTimeout(() => $('map').querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'), 6000);

// The part of the map hidden behind the search bar, sheet or side card.
const covered = () => (wide.matches ? { top: 0, right: 0, bottom: 0, left: $('panel').getBoundingClientRect().right } : { top: 76, right: 0, bottom: sheet.covered, left: 0 });
const sheet = new Sheet({ panel: $('panel'), handle: $('handle'), content: $('content'),
  onChange: () => { if (!riding) map.easeTo({ padding: covered(), duration: reduceMotion ? 0 : 280 }); } });
function fit(bounds, options) {
  map.setPadding(covered());
  map.fitBounds(bounds, { bearing: 0, animate: !reduceMotion, ...options });
}
fit(INDIA, { padding: 16, animate: false });

// Makes room for the sheet, and pans at the same zoom only if the train would otherwise be out of sight.
function reveal(at) {
  const next = covered(), now = map.getPadding(), { clientWidth: w, clientHeight: h } = map.getContainer();
  const p = map.project(at), edge = 48;
  const x = p.x + (next.left - next.right - now.left + now.right) / 2, y = p.y + (next.top - next.bottom - now.top + now.bottom) / 2;
  const seen = x > next.left + edge && x < w - next.right - edge && y > next.top + edge && y < h - next.bottom - edge;
  map.easeTo({ padding: next, ...(!seen && { center: at }), duration: reduceMotion ? 0 : 400 });
}
const pin = new maplibregl.Marker({ element: el('div', 'pin'), offset: [0, -34] });
const trains3d = new Trains3D();
const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14 });

const ready = new Promise((resolve) => map.once('load', resolve)).then(async () => {
  await addTrainIcons(map);
  for (const id of ['done', 'ahead', 'stops', 'trains', 'near']) map.addSource(id, { type: 'geojson', data: EMPTY });
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  for (const id of ['ahead', 'done']) {
    map.addLayer({ id: `${id}-edge`, type: 'line', source: id, layout: round, paint: { 'line-color': '#fff', 'line-width': 8 } });
  }
  map.addLayer({ id: 'ahead', type: 'line', source: 'ahead', layout: round, paint: { 'line-color': '#8fabd4', 'line-width': 4 } });
  map.addLayer({ id: 'done', type: 'line', source: 'done', layout: round, paint: { 'line-color': '#1f5fbf', 'line-width': 4 } });
  // Zoomed out, every train is a dot and icons appear only where they fit; from zoom 6 every train has its icon.
  map.addLayer({ id: 'train-dots', type: 'circle', source: 'trains', maxzoom: 6, paint: {
    'circle-radius': 2.5,
    'circle-color': ['match', ['get', 'type'], ...Object.entries(TYPES).flatMap(([type, { colour }]) => [type, colour]), '#17191c'],
    'circle-stroke-color': '#fff', 'circle-stroke-width': 1,
  } });
  map.addLayer(trains3d);
  // Keeps the 3D models clickable.
  map.addLayer({ id: 'train-hits', type: 'circle', source: 'near', minzoom: OTHERS_ZOOM, paint: { 'circle-radius': 22, 'circle-opacity': 0 } });
  // Zoomed out, icons come from all trains; close up, from the few in view, which are redrawn as they run.
  const badge = (offset) => ({
    'icon-image': ['concat', 'train-', ['get', 'type'], ['case', ['==', ['get', 'state'], 'late'], '-late', '']],
    'icon-offset': offset,
    'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.6, 8, 0.8, 12, 1.1],
    'icon-overlap': ['step', ['zoom'], 'never', 6, 'always'], 'icon-padding': 5,
  });
  const faded = { 'icon-opacity': ['match', ['get', 'state'], 'guess', 0.7, 1] };
  map.addLayer({ id: 'trains', type: 'symbol', source: 'trains', maxzoom: OTHERS_ZOOM, layout: badge([0, 0]), paint: faded });
  map.addLayer({ id: 'trains-near', type: 'symbol', source: 'near', minzoom: OTHERS_ZOOM, layout: badge([0, -30]), paint: faded }); // above the 3D model
  map.addLayer({ id: 'stops', type: 'circle', source: 'stops', paint: {
    'circle-radius': 4.5, 'circle-color': '#fff', 'circle-stroke-color': '#1f5fbf', 'circle-stroke-width': 2.5,
  } });
  map.addLayer({ id: 'stop-names', type: 'symbol', source: 'stops', minzoom: 5.5,
    layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-offset': [0, 1], 'text-anchor': 'top' },
    paint: { 'text-color': '#17191c', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  for (const [id, source, range] of [['train-numbers', 'trains', { minzoom: 8, maxzoom: OTHERS_ZOOM }], ['near-numbers', 'near', { minzoom: OTHERS_ZOOM }]]) map.addLayer({ id, type: 'symbol', source, ...range,
    layout: { 'text-field': ['get', 'number'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-offset': [0, 1.4], 'text-anchor': 'top' },
    paint: { 'text-color': '#17191c', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });

  const trainLayers = ['trains', 'trains-near', 'train-dots', 'train-hits'];
  map.on('mousemove', trainLayers, ({ features: [f] }) => {
    map.getCanvas().style.cursor = 'pointer';
    popup.setLngLat(f.geometry.coordinates).setText(f.properties.label).addTo(map);
  });
  map.on('mouseleave', trainLayers, () => { map.getCanvas().style.cursor = ''; popup.remove(); });
  // A fingertip is bigger than a dot: take the closest train within reach.
  map.on('click', ({ point: { x, y } }) => {
    const reach = matchMedia('(pointer: coarse)').matches ? 22 : 6;
    const away = (f) => {
      const p = map.project(f.geometry.coordinates);
      const lift = map.getZoom() >= OTHERS_ZOOM ? 33 : 0; // the badge floats above the 3D model
      return Math.min(Math.hypot(p.x - x, p.y - y), Math.hypot(p.x - x, p.y - lift - y));
    };
    const [f] = map.queryRenderedFeatures([[x - reach, y - reach], [x + reach, y + reach]], { layers: trainLayers }).sort((a, b) => away(a) - away(b));
    if (f) { popup.remove(); select(f.properties.number, f.properties.station, f.geometry.coordinates); }
  });
});

const setData = (id, data) => map.getSource(id).setData(data);
const lineFeature = (coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });
const point = (coordinates, properties) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates } });

const dotState = (t) => (!t.point || !t.reported ? 'guess' : t.delay > 15 ? 'late' : 'ok');
const delayText = (min) => (min > 0 ? `${duration(min)} late` : min < 0 ? `${duration(-min)} early` : 'on time');
function duration(min) {
  const h = Math.floor(min / 60);
  return h ? `${h} h${min % 60 ? ` ${min % 60} min` : ''}` : `${min} min`;
}
const typeOf = (t) => (t.type ??= trainType(t.number, t.name));
function dotLabel(t) {
  if (!t.point) return `${t.number} ${t.name}, timetable position`;
  if (!t.reported) return `${t.number}, estimated position`;
  const report = !t.seenAt ? null : pace(t) ? `position now estimated from a report ${ago(t.seenAt)}` : `reported ${ago(t.seenAt)}`;
  return [t.number, t.delay === null ? null : delayText(t.delay), report].filter(Boolean).join(', ');
}

function drawTrains() {
  if (!snapshot) return;
  const now = Date.now();
  const shown = snapshot.trains
    .filter((t) => t.number !== wanted && !hiddenTypes.has(typeOf(t)))
    .map((t) => ({ t, at: t.point ? straightOn(t, moved(t, now)) : scheduledPoint(t, now) }));
  setData('trains', { type: 'FeatureCollection', features: shown.map(({ t, at }) => trainFeature(t, at)) });
  pickNear();
}

const trainFeature = (t, at) => point(at, { number: t.number, station: t.station ?? '', state: dotState(t), type: typeOf(t), label: `${dotLabel(t)} (${typeName(typeOf(t))})` });

/* ---------- running trains: every train in view keeps moving between reports ---------- */
const RUN = 10 / 60; // hours a train may run on after a report
const pace = (t) => (t.bearing === null ? 0 : paceOf(typeOf(t), t.speed, t.departed));
const upToRun = (from, to) => Math.min(RUN, Math.max(0, (to - from) / 3_600_000));
// Km covered since the report, so a train is drawn where it should be now. Never past the next station: which way
// it goes from there isn't known. Time before and after we first saw the report count separately, as in estimateKm.
const moved = (t, now) => Math.min(pace(t) * (upToRun(t.seenAt ?? t.since, t.since) + upToRun(t.since, now)), t.toNext ?? Infinity);
function straightOn(t, km) {
  if (!km) return t.point;
  const rad = Math.PI / 180;
  return [t.point[0] + km * Math.sin(t.bearing * rad) / (111.32 * Math.cos(t.point[1] * rad)), t.point[1] + km * Math.cos(t.bearing * rad) / 110.57];
}

let near = []; // trains around the view, close up
let rails = null, railsStale = true, nearTimer = 0, nearDrawn = 0;

function pickNear() {
  if (map.getZoom() < OTHERS_ZOOM || !snapshot) { near = []; trains3d.others = []; return; }
  if (railsStale) { rails = railsInView(map); railsStale = false; }
  const b = map.getBounds(), w = (b.getEast() - b.getWest()) * 0.4, h = (b.getNorth() - b.getSouth()) * 0.4;
  const now = Date.now();
  near = snapshot.trains.filter((t) => {
    if (t.number === wanted || hiddenTypes.has(typeOf(t))) return false;
    const [x, y] = t.point ?? scheduledPoint(t, now);
    return x > b.getWest() - w && x < b.getEast() + w && y > b.getSouth() - h && y < b.getNorth() + h;
  });
  for (const t of near) {
    // Once a train has its stretch of track it keeps it, unless that ended where the loaded map did.
    if (t.point && t.bearing !== null && rails && t.railsTried !== rails && !t.path?.whole) {
      t.railsTried = rails;
      const path = rails.path(t.point, t.bearing, 4000, 1000 * Math.min(pace(t) * RUN * 2, t.toNext ?? Infinity) + 200);
      if (path && (!t.path || path.along.at(-1) - path.start > t.path.along.at(-1) - t.path.start)) t.path = path;
    }
  }
  if (!nearTimer) runNear();
}

function runNear() {
  nearTimer = 0;
  if (!near.length || document.hidden || map.getZoom() < OTHERS_ZOOM) { trains3d.others = []; return; }
  const now = Date.now();
  let running = false;
  const placed = near.map((t) => {
    const type = typeOf(t);
    if (!t.point) { running = true; return { t, point: scheduledPoint(t, now), type, bearing: headingBetween(t.from, t.to) }; }
    const km = moved(t, now);
    running ||= pace(t) > 0;
    if (!t.path) return { t, point: straightOn(t, km), type, bearing: t.bearing };
    const along = Math.min(t.path.start + km, t.path.along.at(-1));
    return { t, point: pointAt(t.path, along), type, track: t.path, along };
  });
  trains3d.others = placed;
  if (now - nearDrawn > 200) { nearDrawn = now; setData('near', { type: 'FeatureCollection', features: placed.map(({ t, point: at }) => trainFeature(t, at)) }); }
  map.triggerRepaint();
  if (running && !reduceMotion) nearTimer = setTimeout(() => requestAnimationFrame(runNear), 25);
}
ready.then(() => {
  map.on('sourcedata', (e) => { if (e.sourceId === 'openmaptiles' && e.tile) railsStale = true; });
  map.on('moveend', () => { if (!riding) { railsStale = true; pickNear(); } });
  map.on('idle', () => { if (railsStale) pickNear(); });
});

const headingBetween = (a, b) => (b.lat === null || b.lng === null || (a.lat === b.lat && a.lng === b.lng) ? null : bearingOf([a.lng, a.lat], [b.lng, b.lat]));

/* ---------- the followed train: glides into place, then moves with its reported speed ---------- */
let along = null; // where the 3D train is drawn, km along the track
let frameId = 0, lastFrame = 0, lastLine = 0;
let riding = false, cameraReady = false;

const target = (ms = Date.now()) => {
  const km = train && track ? estimateKm(train, ms) : null;
  return km === null ? null : toAlong(track, km);
};
const kmPerPixel = () => 40_075 * Math.cos(map.getCenter().lat * Math.PI / 180) / (512 * 2 ** map.getZoom());
const animate = () => { frameId ||= requestAnimationFrame(frame); };

function frame(time) {
  frameId = 0;
  const now = Date.now();
  const goal = target(now);
  if (goal === null || document.hidden) return;
  const rate = target(now + 1000) - goal; // km a second
  const dt = Math.min(0.1, (time - lastFrame) / 1000);
  lastFrame = time;
  along ??= Math.max(0, goal - 140 * kmPerPixel());
  const gap = goal - along;
  // Drawn a little ahead of a new report: ease off until it catches up. Trains don't jump backwards.
  const early = !reduceMotion && gap < 0 && gap > -5;
  const settled = reduceMotion || early || Math.abs(gap) < 0.002;
  along = early ? along + rate * 0.35 * dt : settled ? goal : along + gap * (1 - Math.exp(-dt / 0.7));
  trains3d.followed = { track, along, type: trainType(train.number, train.name) };
  pin.setLngLat(pointAt(track, along)).addTo(map);
  pin.getElement().hidden = map.getZoom() > 13; // the 3D train is plain to see by then
  if (time - lastLine > (settled ? 1000 : 60)) { lastLine = time; drawLine(); }
  if (riding && cameraReady) {
    const { center, bearing } = rideCamera();
    const turn = ((bearing - map.getBearing() + 540) % 360) - 180;
    map.jumpTo({ center, padding: covered(), bearing: map.getBearing() + turn * (1 - Math.exp(-dt / 1.5)) });
  }
  map.triggerRepaint();
  // Real motion only shows close up; further out the 2-second redraw is enough.
  if (!settled || riding) animate();
  else if (map.getZoom() >= OTHERS_ZOOM && rate > 0 && !reduceMotion) setTimeout(animate, 40); // slow enough to spare the battery
}

function drawLine() {
  const s = splitAlong(track, along);
  setData('done', lineFeature(s.done));
  setData('ahead', lineFeature(s.ahead));
}

// Looks back at the nose of the train from beside the track.
const rideCamera = () => ({
  center: pointAt(track, along - 0.12),
  bearing: bearingOf(pointAt(track, along - 0.3), pointAt(track, along + 0.05)) + 140,
});

function setRiding(on) {
  if (on === riding) return;
  riding = on;
  cameraReady = false;
  const button = $('ride');
  if (button) button.replaceChildren(...rideLabel());
  if (!on) return;
  along = target() ?? along;
  sheet.set('peek', { quiet: true });
  map.once('moveend', () => { cameraReady = riding; animate(); });
  map.flyTo({ ...rideCamera(), padding: covered(), zoom: 15.8, pitch: 62, duration: reduceMotion ? 0 : 3500, essential: true });
}
const rideLabel = () => (riding ? [icon('close'), 'Stop riding'] : [icon('ride'), 'Ride along in 3D']);

// Never zooms out by itself: a tapped train stays where it is, a searched one is flown to.
function showTrain() {
  const goal = target();
  const at = goal === null ? train.position?.point : pointAt(track, goal);
  if (!at) { if (track) fitRoute(); return; }
  if (tapped) reveal(at);
  else map.flyTo({ center: at, zoom: Math.max(map.getZoom(), 8), padding: covered(), animate: !reduceMotion });
}

function fitRoute() {
  const box = track.coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(track.coords[0], track.coords[0]));
  fit(box, { padding: wide.matches ? 50 : 28, maxZoom: 11, pitch: 35 });
}
// Any touch of the map hands the camera back.
for (const event of ['pointerdown', 'wheel', 'keydown']) $('map').addEventListener(event, (e) => { if (!e.target.closest?.('[data-keeps-ride]')) setRiding(false); }, { capture: true, passive: true });

function drawFollowed() {
  if (!train) return;
  if (!track) {
    pin.getElement().hidden = false;
    if (train.position?.point) pin.setLngLat(train.position.point).addTo(map);
    return;
  }
  if (target() === null) {
    pin.remove();
    trains3d.followed = null;
    setData('done', EMPTY); setData('ahead', lineFeature(track.coords));
    return;
  }
  animate();
}

function clearFollowed() {
  train = null; track = null; along = null;
  trains3d.followed = null;
  pin.remove();
  for (const id of ['done', 'ahead', 'stops']) setData(id, EMPTY);
}

/* ---------- data loading: only while the tab is visible, to save requests ---------- */
function renderSummary() {
  const count = (state) => snapshot.trains.filter((t) => dotState(t) === state).length.toLocaleString('en-IN');
  const live = snapshot.provider === 'Loko';
  $('summary').replaceChildren(
    el('h1', '', `${snapshot.trains.length.toLocaleString('en-IN')} trains on the map`),
    el('p', '', live ? 'Tap one to follow it.' : 'Placed by timetable. Tap one for its reported position.'),
    typeFilter(),
    live ? foldCard('note', 'key-note', 'Punctuality', el('p', '', `${count('ok')} are within 15 minutes of schedule. ${count('late')} are later than that and carry a yellow clock. ${count('guess')} have an estimated position and look faded. Close up, trains run at their reported speed, or a typical one if none is reported.`)) : '');
}

function typeFilter() {
  const totals = {};
  for (const t of snapshot.trains) totals[typeOf(t)] = (totals[typeOf(t)] ?? 0) + 1;
  const list = el('fieldset', 'types', el('legend', 'sr', 'Show on the map'));
  for (const [type, { label }] of Object.entries(TYPES)) {
    const name = el('span', '', typeName(type));
    name.title = label;
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !hiddenTypes.has(type);
    box.onchange = () => { if (box.checked) hiddenTypes.delete(type); else hiddenTypes.add(type); ready.then(drawTrains); };
    list.append(el('label', '', box, trainIcon(type, 'key-icon'), name, el('b', '', (totals[type] ?? 0).toLocaleString('en-IN'))));
  }
  return list;
}

// Loko gives speeds only on the all-trains map.
const reportedSpeed = (number) => {
  const runs = snapshot?.trains.filter((t) => t.number === number && t.point) ?? [];
  return (runs.find((t) => t.station === station) ?? (runs.length === 1 ? runs[0] : null))?.speed ?? null;
};

function setPace(t) {
  if (t.position) t.position.cruise = paceOf(trainType(t.number, t.name), t.position.speed, true);
  if (t.position) t.position.pace = paceOf(trainType(t.number, t.name), t.position.speed, t.position.status === 'departed' && t.status !== 'completed' && t.status !== 'cancelled');
}

async function loadMap() {
  clearTimeout(mapTimer);
  if (document.hidden) return;
  let wait = 60_000;
  try {
    const before = new Map(snapshot?.trains.map((t) => [`${t.number} ${t.point}`, t]));
    snapshot = await either(loko.fetchMap, '/api/map');
    for (const t of snapshot.trains) {
      const same = t.point && before.get(`${t.number} ${t.point}`); // nothing new reported: carry on, don't start over
      t.since = same?.since ?? Date.now();
      if (same) t.path = same.path;
    }
    wait = Math.max(5_000, snapshot.fetchedAt + snapshot.refreshMs - Date.now() + 500);
    renderSummary();
    showInfo(snapshot);
    if (train?.position && train.position.speed === null) { // opened from a link before the map arrived
      train.position.speed = reportedSpeed(train.number);
      setPace(train);
      renderTrain(false);
    }
    await ready;
    drawTrains();
  } catch (e) {
    if (e.status === 403 || e.status === 404) wait = 3_600_000;
    if (!snapshot) {
      $('summary').textContent = e.status === 403 || e.status === 404
        ? 'This API key can’t load the all-trains map. Search for a train to follow it.'
        : `Couldn’t load the all-trains map. ${e.message}`;
    }
  }
  clearTimeout(mapTimer);
  mapTimer = setTimeout(loadMap, wait);
}

async function loadTrain({ fit = false } = {}) {
  clearTimeout(trainTimer);
  const number = wanted;
  if (!number || document.hidden) return;
  let wait = 60_000;
  try {
    const data = await either(() => loko.fetchTrain(number, station, reportedSpeed(number), train?.runDate), `/api/trains/${encodeURIComponent(number)}`);
    if (number !== wanted) return;
    if (data.position) data.position.speed ??= reportedSpeed(number); // the map may have arrived meanwhile
    setPace(data);
    data.runDate ??= train?.runDate;
    station = data.position?.code ?? station; // follow this run, not the spot where it was clicked
    // A newer report of the same spot is no news: run on from when the train was first seen there.
    const same = train?.position && data.position?.km != null && Math.abs(train.position.km - data.position.km) < 0.05 && train.position.status === data.position.status;
    data.since = same ? train.since : Date.now();
    data.heldFrom = same ? train.heldFrom : Date.parse(data.updatedAt) || Date.now();
    const first = !train;
    train = data;
    wait = Math.max(5_000, data.fetchedAt + data.refreshMs - Date.now() + 500);
    renderTrain(first || fit);
    showInfo(data);
    await ready;
    if (number !== wanted) return;
    track = buildTrack(data.line, data.places?.length ? data.places : data.stops);
    setData('stops', { type: 'FeatureCollection', features: data.stops.filter((s) => s.halt && s.lat !== null && s.lng !== null).map((s) => point([s.lng, s.lat], { name: s.name })) });
    drawFollowed();
    if (first || fit) showTrain();
  } catch (e) {
    if (number !== wanted) return;
    if (!train) renderMessage(number, e.message);
    if (!train && (e.status === 404 || e.status === 400)) return; // no such train; one already followed is retried
  }
  clearTimeout(trainTimer);
  trainTimer = setTimeout(loadTrain, wait);
}

function showInfo({ demo, quota, provider }) {
  $('demo').hidden = !demo;
  $('foot').textContent = `Not affiliated with Indian Railways. Check official sources before you travel.${demo ? '' : ` Data: ${provider ?? 'RailRadar'}.`}${quota ? ` ${quota.remaining.toLocaleString('en-IN')} API requests left this month.` : ''}`;
}

/* ---------- panel ---------- */
function board(number, name, subtitle) {
  const close = el('button', 'close', icon('close'));
  close.setAttribute('aria-label', 'Close');
  close.type = 'button';
  close.onclick = () => select(null);
  const type = trainType(number, name);
  return el('header', 'card board', el('div', 'top', trainIcon(type, 'key-icon'), el('span', 'num', name ? `${number}, ${typeName(type)}` : number), close), el('h1', '', name ?? 'Train'), subtitle ? el('p', '', subtitle) : null);
}

function renderMessage(number, message) {
  $('train').replaceChildren(board(number, null), el('p', 'card now', message));
}

function whereText(t) {
  const p = t.position;
  if (!p) return t.status ? t.status.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase()) : 'No position reported';
  if (t.status === 'cancelled') return 'Cancelled';
  if (t.status === 'completed') return `Arrived at ${t.destination ?? p.name}`;
  if (t.status === 'not-started') return `Not started yet, at ${p.name}`;
  if (p.status === 'at-station') return `At ${p.name}`;
  return t.nextHalt ? `Past ${p.name}, next stop ${t.nextHalt.name}` : `Past ${p.name}`;
}

function metaText(t) {
  const source = !t.isLive ? 'From the timetable, no live report'
    : t.updatedAt ? `Reported ${ago(Date.parse(t.updatedAt))}` : 'Live report';
  const moving = t.isLive && t.position?.pace && t.position.status !== 'at-station' ? '. Position since then is estimated' : '';
  return `${source}${moving}${t.stale ? '. Couldn’t refresh, showing the last answer' : ''}`;
}

function renderTrain(scroll) {
  const t = train;
  pin.getElement().replaceChildren(trainIcon(trainType(t.number, t.name), ''));
  const route = t.source && t.destination ? `${t.source} to ${t.destination}` : null;
  const named = t.source && t.destination && [t.source, t.destination].every((end) => t.name.includes(end.split(' ')[0]));
  const top = board(t.number, t.name, named ? null : route); // don't say the route twice
  const parts = [top];
  if (t.exceptions.length) parts.push(el('p', 'card notice', icon('alert'), el('span', '', t.exceptions.join(' '))));

  const now = foldCard('now', 'now', whereText(t));
  const facts = el('div', 'facts');
  if (t.delay !== null && t.isLive) facts.append(el('p', t.delay > 0 ? 'late' : 'ontime', icon('clock'), delayText(t.delay).replace(/^o/, 'O')));
  if (t.isLive && t.position?.speed) facts.append(el('p', '', icon('gauge'), `${Math.round(t.position.speed)} km/h`));
  if (facts.childElementCount) top.append(facts);
  const meta = el('p', 'meta', metaText(t));
  meta.id = 'meta';
  now.append(meta);
  if (t.position?.km != null && (t.line || t.stops.some((s) => s.lat !== null))) {
    const ride = el('button', 'ride', ...rideLabel());
    ride.id = 'ride';
    ride.type = 'button';
    ride.onclick = () => { if (track) setRiding(!riding); };
    const whole = el('button', 'ride plain', icon('route'), 'Whole route');
    whole.type = 'button';
    whole.onclick = () => { if (track) { setRiding(false); fitRoute(); } };
    now.append(el('div', 'actions', ride, whole));
  }
  parts.push(now);

  const km = t.position?.km;
  const halts = t.stops.filter((s) => s.halt);
  const isPast = (s) => (km != null && s.km !== null ? s.km <= km + 0.05 : s.status === 'departed');
  const hereIndex = t.position ? halts.findLastIndex(isPast) : -1;
  const list = el('ol', 'stops');
  halts.forEach((s, i) => {
    const sched = hhmm(s.schedArr ?? s.schedDep);
    const real = hhmm(s.schedArr ? s.arr : s.dep);
    const li = el('li', `${i <= hereIndex ? 'past' : ''} ${i === hereIndex ? 'here' : ''}`.trim(),
      el('span', 'st', s.name), el('time', '', real ?? sched ?? '–'),
      el('small', '', s.platform ? `Platform ${s.platform}` : ''),
      el('small', real && real !== sched ? 'late' : '', real && sched && real !== sched ? `due ${sched}` : ''));
    if (i === hereIndex) li.setAttribute('aria-current', 'location');
    list.append(li);
  });
  parts.push(foldCard('stops', 'stops-card', `${halts.length} stops`, list));
  $('train').replaceChildren(...parts);
  if (scroll) $('content').scrollTop = 0;
}

/* ---------- selection, kept in the URL so a train can be shared ---------- */
function select(number, seenAt = null, at = null) {
  station = seenAt || null;
  tapped = at;
  const hash = number ? `#${encodeURIComponent(number)}` : '';
  if (location.hash !== hash) history.pushState(null, '', hash || location.pathname);
  applyHash();
}

async function applyHash() {
  let number = null;
  try { number = decodeURIComponent(location.hash.slice(1)).toUpperCase() || null; } catch { /* malformed link */ }
  if (number === wanted) return;
  wanted = number;
  clearTimeout(trainTimer);
  $('overview').hidden = Boolean(number);
  $('train').hidden = !number;
  document.title = number ? `${number} – Train tracker` : 'Train tracker – Indian Railways on a map';
  if (number) renderMessage(number, 'Finding this train…');
  setRiding(false);
  sheet.set(number ? 'half' : 'peek', { quiet: true });
  if (tapped) reveal(tapped);
  else map.easeTo({ padding: covered(), ...(!number && { pitch: 0, bearing: 0 }), duration: reduceMotion ? 0 : 400 });
  $('content').scrollTop = 0;
  train = null; track = null; along = null;
  trains3d.followed = null;
  loadTrain({ fit: true });
  await ready;
  if (number !== wanted) return;
  if (!train) clearFollowed();
  drawTrains();
  if (!train && tapped) { // hold its place while the details load
    pin.getElement().replaceChildren(trainIcon(trainType(number), ''));
    pin.getElement().hidden = false;
    pin.setLngLat(tapped).addTo(map);
  }
}

/* ---------- search ---------- */
let searchId = 0;
let debounce;
function hideResults() { searchId++; clearTimeout(debounce); $('results').hidden = true; }
function choose(number) { $('q').value = ''; $('clear').hidden = true; $('q').blur(); hideResults(); select(number); }

async function runSearch() {
  const q = $('q').value.trim();
  if (!q) { hideResults(); return []; }
  const id = ++searchId;
  let rows = [], message = 'No train matches that. Try the 5-digit number.';
  try { rows = await either(() => loko.searchTrains(q), `/api/search?q=${encodeURIComponent(q)}`); } catch (e) { message = e.message; }
  if (id !== searchId) return [];
  $('results').replaceChildren(...(rows.length ? rows.map((r) => {
    const b = el('button', '', trainIcon(trainType(r.number, r.name), 'key-icon'), el('b', '', r.number), el('span', '', r.name));
    b.type = 'button';
    b.onclick = () => choose(r.number);
    return el('li', '', b);
  }) : [el('li', '', el('p', '', message))]));
  $('results').hidden = false;
  return rows;
}

$('clear').addEventListener('click', () => { $('q').value = ''; $('clear').hidden = true; hideResults(); $('q').focus(); });
$('q').addEventListener('input', () => { $('clear').hidden = !$('q').value; clearTimeout(debounce); debounce = setTimeout(runSearch, 300); });
$('search').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearTimeout(debounce);
  const q = $('q').value.trim().toUpperCase();
  const rows = await runSearch();
  const exact = rows.find((r) => r.number.toUpperCase() === q) ?? (rows.length === 1 ? rows[0] : null);
  if (exact) choose(exact.number);
});
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { hideResults(); $('q').focus(); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const items = [$('q'), ...$('results').querySelectorAll('button')];
  const next = items[items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)];
  if (next && !$('results').hidden) { e.preventDefault(); next.focus(); }
});
document.addEventListener('click', (e) => { if (!$('search').contains(e.target)) hideResults(); });

/* ---------- start ---------- */
// Back, forward or an edited link: forget which run was tapped before.
for (const event of ['popstate', 'hashchange']) addEventListener(event, () => { station = null; tapped = null; applyHash(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadMap(); loadTrain(); } });
ready.then(() => setInterval(() => {
  if (document.hidden) return;
  drawTrains();
  drawFollowed();
  if (train && $('meta')) $('meta').textContent = metaText(train);
}, 2000));
loadMap();
applyHash();
