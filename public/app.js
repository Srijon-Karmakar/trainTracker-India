import * as loko from './loko.js';
import { buildTrack, estimateKm, pointAt, scheduledPoint, splitAlong, toAlong } from './geo.js';
import { Basemap } from './basemap.js';
import { addTrainIcons, trainIcon } from './trainIcon.js';
import { bearingOf, OTHERS_ZOOM, Trains3D } from './train3d.js';
import { TYPES, trainType, typeName } from './trainTypes.js';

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
const hiddenTypes = new Set();

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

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
  canvasContextAttributes: { antialias: true },
  fitBoundsOptions: { padding: 20 },
  attributionControl: { customAttribution: 'Train data: <a href="https://loko.devh.in">Loko</a>, <a href="https://railradar.in">RailRadar</a>' },
});
const basemap = new Basemap();
basemap.load(map);
map.addControl(basemap, 'top-left');
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
const pin = new maplibregl.Marker({ element: el('div', 'pin'), offset: [0, -34] });
const trains3d = new Trains3D();
const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14 });

const ready = new Promise((resolve) => map.once('load', resolve)).then(async () => {
  await addTrainIcons(map);
  for (const id of ['done', 'ahead', 'stops', 'trains']) map.addSource(id, { type: 'geojson', data: EMPTY });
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
  map.addLayer({ id: 'train-hits', type: 'circle', source: 'trains', minzoom: OTHERS_ZOOM, paint: { 'circle-radius': 22, 'circle-opacity': 0 } });
  map.addLayer({ id: 'trains', type: 'symbol', source: 'trains', layout: {
    'icon-image': ['concat', 'train-', ['get', 'type'], ['case', ['==', ['get', 'state'], 'late'], '-late', '']],
    'icon-offset': ['step', ['zoom'], ['literal', [0, 0]], OTHERS_ZOOM, ['literal', [0, -30]]], // above the 3D model
    'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.6, 8, 0.8, 12, 1.1],
    'icon-overlap': ['step', ['zoom'], 'never', 6, 'always'], 'icon-padding': 5,
  }, paint: { 'icon-opacity': ['match', ['get', 'state'], 'guess', 0.7, 1] } });
  map.addLayer({ id: 'stops', type: 'circle', source: 'stops', paint: {
    'circle-radius': 4.5, 'circle-color': '#fff', 'circle-stroke-color': '#1f5fbf', 'circle-stroke-width': 2.5,
  } });
  map.addLayer({ id: 'stop-names', type: 'symbol', source: 'stops', minzoom: 5.5,
    layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-offset': [0, 1], 'text-anchor': 'top' },
    paint: { 'text-color': '#17191c', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  map.addLayer({ id: 'train-numbers', type: 'symbol', source: 'trains', minzoom: 8,
    layout: { 'text-field': ['get', 'number'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-offset': [0, 1.4], 'text-anchor': 'top' },
    paint: { 'text-color': '#17191c', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });

  const trainLayers = ['trains', 'train-dots', 'train-hits'];
  map.on('mousemove', trainLayers, ({ features: [f] }) => {
    map.getCanvas().style.cursor = 'pointer';
    popup.setLngLat(f.geometry.coordinates).setText(f.properties.label).addTo(map);
  });
  map.on('mouseleave', trainLayers, () => { map.getCanvas().style.cursor = ''; popup.remove(); });
  map.on('click', trainLayers, ({ features: [f] }) => { popup.remove(); select(f.properties.number, f.properties.station); });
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
  return [t.number, t.delay === null ? null : delayText(t.delay), t.seenAt ? `reported ${ago(t.seenAt)}` : null].filter(Boolean).join(', ');
}

function drawTrains() {
  if (!snapshot) return;
  const now = Date.now();
  const shown = snapshot.trains
    .filter((t) => t.number !== wanted && !hiddenTypes.has(typeOf(t)))
    .map((t) => ({ t, at: t.point ?? scheduledPoint(t, now) }));
  setData('trains', { type: 'FeatureCollection', features: shown
    .map(({ t, at }) => point(at, { number: t.number, station: t.station ?? '', state: dotState(t), type: typeOf(t), label: `${dotLabel(t)} (${typeName(typeOf(t))})` })) });
  trains3d.others = shown.map(({ t, at }) => ({ point: at, type: typeOf(t), bearing: t.point ? t.bearing : headingBetween(t.from, t.to) }));
}

const headingBetween = (a, b) => (b.lat === null || b.lng === null || (a.lat === b.lat && a.lng === b.lng) ? null : bearingOf([a.lng, a.lat], [b.lng, b.lat]));

/* ---------- the followed train: runs up its route, then moves with its reported speed ---------- */
let along = null; // where the 3D train is drawn, km along the track
let frameId = 0, lastFrame = 0, lastLine = 0;
let riding = false, cameraReady = false;

const target = () => {
  const km = train && track ? estimateKm(train, Date.now()) : null;
  return km === null ? null : toAlong(track, km);
};
const animate = () => { frameId ||= requestAnimationFrame(frame); };

function frame(time) {
  frameId = 0;
  const goal = target();
  if (goal === null || document.hidden) return;
  const dt = Math.min(0.1, (time - lastFrame) / 1000);
  lastFrame = time;
  along ??= 0;
  const gap = goal - along;
  const settled = reduceMotion || Math.abs(gap) < 0.002;
  along = settled ? goal : along + gap * (1 - Math.exp(-dt / 0.7));
  trains3d.followed = { track, along, type: trainType(train.number, train.name) };
  pin.setLngLat(pointAt(track, along)).addTo(map);
  pin.getElement().hidden = map.getZoom() > 13; // the 3D train is plain to see by then
  if (time - lastLine > (settled ? 1000 : 60)) { lastLine = time; drawLine(); }
  if (riding && cameraReady) {
    const { center, bearing } = rideCamera();
    const turn = ((bearing - map.getBearing() + 540) % 360) - 180;
    map.jumpTo({ center, bearing: map.getBearing() + turn * (1 - Math.exp(-dt / 1.5)) });
  }
  map.triggerRepaint();
  // Real motion only shows close up; further out the 2-second redraw is enough.
  if (!settled || riding || (map.getZoom() >= OTHERS_ZOOM && train.position?.speed && !reduceMotion)) animate();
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
  if (button) button.textContent = rideText();
  if (!on) return;
  along = target() ?? along;
  map.once('moveend', () => { cameraReady = riding; animate(); });
  map.flyTo({ ...rideCamera(), zoom: 15.8, pitch: 62, duration: reduceMotion ? 0 : 3500, essential: true });
}
const rideText = () => (riding ? 'Show the whole route' : 'Ride along in 3D');

function fitRoute() {
  const box = track.coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(track.coords[0], track.coords[0]));
  map.fitBounds(box, { padding: 50, maxZoom: 11, pitch: 35, bearing: 0, animate: !reduceMotion });
}
// Any touch of the map hands the camera back.
for (const event of ['pointerdown', 'wheel', 'keydown']) $('map').addEventListener(event, () => setRiding(false), { capture: true, passive: true });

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
    live ? `${snapshot.trains.length.toLocaleString('en-IN')} trains on the map. Select one to follow it.`
      : `${count('guess')} trains on the map, placed by timetable. Select one to see its reported position and delay.`,
    typeFilter(),
    live ? el('p', 'key-note', `${count('ok')} are within 15 minutes of schedule. ${count('late')} are later than that and carry a yellow clock. ${count('guess')} have an estimated position and look faded.`) : '');
}

function typeFilter() {
  const totals = {};
  for (const t of snapshot.trains) totals[typeOf(t)] = (totals[typeOf(t)] ?? 0) + 1;
  const list = el('fieldset', 'types', el('legend', '', 'Show on the map'));
  for (const [type, { label }] of Object.entries(TYPES)) {
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !hiddenTypes.has(type);
    box.onchange = () => { if (box.checked) hiddenTypes.delete(type); else hiddenTypes.add(type); ready.then(drawTrains); };
    list.append(el('label', '', box, trainIcon(type, 'key-icon'), el('span', '', label), el('b', '', (totals[type] ?? 0).toLocaleString('en-IN'))));
  }
  return list;
}

// Loko gives speeds only on the all-trains map.
const reportedSpeed = (number) => snapshot?.trains.find((t) => t.number === number && t.point && (!station || t.station === station))?.speed ?? null;

async function loadMap() {
  clearTimeout(mapTimer);
  if (document.hidden) return;
  let wait = 60_000;
  try {
    snapshot = await either(loko.fetchMap, '/api/map');
    wait = Math.max(5_000, snapshot.fetchedAt + snapshot.refreshMs - Date.now() + 500);
    renderSummary();
    showInfo(snapshot);
    if (train?.position && train.position.speed === null) { // opened from a link before the map arrived
      train.position.speed = reportedSpeed(train.number);
      $('meta').textContent = metaText(train);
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
    const data = await either(() => loko.fetchTrain(number, station, reportedSpeed(number)), `/api/trains/${encodeURIComponent(number)}`);
    if (number !== wanted) return;
    if (data.position) data.position.speed ??= reportedSpeed(number); // the map may have arrived meanwhile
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
    if ((first || fit) && track) fitRoute();
  } catch (e) {
    if (number !== wanted) return;
    if (!train) renderMessage(number, e.message);
    if (e.status === 404 || e.status === 400) return;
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
  const close = el('button', 'close', 'Close');
  close.type = 'button';
  close.onclick = () => select(null);
  return el('header', 'board', el('div', 'top', el('span', 'num', name ? `${number}, ${typeName(trainType(number, name))}` : number), close), el('h1', '', name ?? 'Train'), subtitle ? el('p', '', subtitle) : null);
}

function renderMessage(number, message) {
  $('train').replaceChildren(board(number, null), el('p', 'now', message));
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
  const speed = t.isLive && t.position?.speed ? `, ${Math.round(t.position.speed)} km/h` : '';
  return `${source}${speed}${t.stale ? '. Couldn’t refresh, showing the last answer' : ''}`;
}

function renderTrain(scroll) {
  const t = train;
  pin.getElement().replaceChildren(trainIcon(trainType(t.number, t.name), ''));
  const route = t.source && t.destination ? `${t.source} to ${t.destination}` : null;
  const parts = [board(t.number, t.name, route)];
  if (t.exceptions.length) parts.push(el('p', 'notice', t.exceptions.join(' ')));

  const now = el('div', 'now', el('p', 'where', whereText(t)));
  if (t.delay !== null && t.isLive) now.append(el('p', `delay ${t.delay > 0 ? 'late' : 'ontime'}`, delayText(t.delay).replace(/^o/, 'O')));
  const meta = el('p', 'meta', metaText(t));
  meta.id = 'meta';
  now.append(meta);
  if (t.position?.km != null && (t.line || t.stops.some((s) => s.lat !== null))) {
    const ride = el('button', 'ride', rideText());
    ride.id = 'ride';
    ride.type = 'button';
    ride.onclick = () => { if (!track) return; if (riding) { setRiding(false); fitRoute(); } else setRiding(true); };
    now.append(ride);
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
  parts.push(list);
  $('train').replaceChildren(...parts);
  if (scroll) $('panel').scrollTop = 0;
}

/* ---------- selection, kept in the URL so a train can be shared ---------- */
function select(number, seenAt = null) {
  station = seenAt || null;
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
  train = null; track = null; along = null;
  trains3d.followed = null;
  loadTrain({ fit: true });
  await ready;
  if (number !== wanted) return;
  if (!train) clearFollowed();
  drawTrains();
  if (!number) map.fitBounds(INDIA, { padding: 20, pitch: 0, bearing: 0, animate: !reduceMotion });
}

/* ---------- search ---------- */
let searchId = 0;
let debounce;
function hideResults() { searchId++; clearTimeout(debounce); $('results').hidden = true; }
function choose(number) { $('q').value = ''; hideResults(); select(number); }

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

$('q').addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(runSearch, 300); });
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
addEventListener('popstate', applyHash);
addEventListener('hashchange', applyHash);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadMap(); loadTrain(); } });
ready.then(() => setInterval(() => {
  if (document.hidden) return;
  drawTrains();
  drawFollowed();
  if (train && $('meta')) $('meta').textContent = metaText(train);
}, 2000));
loadMap();
applyHash();
