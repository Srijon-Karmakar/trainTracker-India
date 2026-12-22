import * as loko from './loko.js';
import { buildTrack, estimateKm, scheduledPoint, splitTrack } from './geo.js';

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
  style: 'https://tiles.openfreemap.org/styles/positron',
  bounds: INDIA,
  fitBoundsOptions: { padding: 20 },
  attributionControl: { customAttribution: 'Train data: <a href="https://loko.devh.in">Loko</a>, <a href="https://railradar.in">RailRadar</a>' },
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
const pin = new maplibregl.Marker({ element: el('div', 'pin') });
const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10 });

const ready = new Promise((resolve) => map.once('load', resolve)).then(() => {
  for (const id of ['done', 'ahead', 'stops', 'trains']) map.addSource(id, { type: 'geojson', data: EMPTY });
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  map.addLayer({ id: 'ahead', type: 'line', source: 'ahead', layout: round, paint: { 'line-color': '#8fabd4', 'line-width': 4 } });
  map.addLayer({ id: 'done', type: 'line', source: 'done', layout: round, paint: { 'line-color': '#1f5fbf', 'line-width': 4 } });
  map.addLayer({ id: 'trains', type: 'circle', source: 'trains', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 3.5, 8, 6, 12, 9],
    'circle-color': ['match', ['get', 'state'], 'late', '#e0480b', 'guess', '#8a9098', '#17191c'],
    'circle-stroke-color': '#fff', 'circle-stroke-width': 1,
  } });
  map.addLayer({ id: 'stops', type: 'circle', source: 'stops', paint: {
    'circle-radius': 4.5, 'circle-color': '#fff', 'circle-stroke-color': '#1f5fbf', 'circle-stroke-width': 2.5,
  } });
  map.addLayer({ id: 'stop-names', type: 'symbol', source: 'stops', minzoom: 5.5,
    layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-offset': [0, 1], 'text-anchor': 'top' },
    paint: { 'text-color': '#17191c', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  map.addLayer({ id: 'train-numbers', type: 'symbol', source: 'trains', minzoom: 8,
    layout: { 'text-field': ['get', 'number'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-offset': [0, 0.9], 'text-anchor': 'top' },
    paint: { 'text-color': '#17191c', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });

  map.on('mousemove', 'trains', ({ features: [f] }) => {
    map.getCanvas().style.cursor = 'pointer';
    popup.setLngLat(f.geometry.coordinates).setText(f.properties.label).addTo(map);
  });
  map.on('mouseleave', 'trains', () => { map.getCanvas().style.cursor = ''; popup.remove(); });
  map.on('click', 'trains', ({ features: [f] }) => { popup.remove(); select(f.properties.number, f.properties.station); });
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
function dotLabel(t) {
  if (!t.point) return `${t.number} ${t.name}, timetable position`;
  if (!t.reported) return `${t.number}, estimated position`;
  return [t.number, t.delay === null ? null : delayText(t.delay), t.seenAt ? `reported ${ago(t.seenAt)}` : null].filter(Boolean).join(', ');
}

function drawTrains() {
  if (!snapshot) return;
  const now = Date.now();
  setData('trains', { type: 'FeatureCollection', features: snapshot.trains
    .filter((t) => t.number !== wanted)
    .map((t) => point(t.point ?? scheduledPoint(t, now), { number: t.number, station: t.station ?? '', state: dotState(t), label: dotLabel(t) })) });
}

function drawFollowed() {
  if (!train) return;
  if (!track) {
    if (train.position?.point) pin.setLngLat(train.position.point).addTo(map);
    return;
  }
  const km = estimateKm(train, Date.now());
  if (km === null) {
    setData('done', EMPTY); setData('ahead', lineFeature(track.coords)); pin.remove();
    return;
  }
  const s = splitTrack(track, km);
  setData('done', lineFeature(s.done));
  setData('ahead', lineFeature(s.ahead));
  pin.setLngLat(s.point).addTo(map);
}

function clearFollowed() {
  train = null; track = null;
  pin.remove();
  for (const id of ['done', 'ahead', 'stops']) setData(id, EMPTY);
}

/* ---------- data loading: only while the tab is visible, to save requests ---------- */
function renderSummary() {
  const count = (state) => snapshot.trains.filter((t) => dotState(t) === state).length.toLocaleString('en-IN');
  if (snapshot.provider !== 'Loko') {
    $('summary').textContent = `${count('guess')} trains on the map, placed by timetable. Select one to see its reported position and delay.`;
    return;
  }
  const key = (state, text) => el('li', '', el('i', `dot ${state}`), text);
  $('summary').replaceChildren(
    `${snapshot.trains.length.toLocaleString('en-IN')} trains on the map. Select one to follow it.`,
    el('ul', 'key', key('ok', `${count('ok')} within 15 minutes of schedule`), key('late', `${count('late')} more than 15 minutes late`), key('guess', `${count('guess')} with an estimated position`)));
}

async function loadMap() {
  clearTimeout(mapTimer);
  if (document.hidden) return;
  let wait = 60_000;
  try {
    snapshot = await either(loko.fetchMap, '/api/map');
    wait = Math.max(5_000, snapshot.fetchedAt + snapshot.refreshMs - Date.now() + 500);
    renderSummary();
    showInfo(snapshot);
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
    const dot = snapshot?.trains.find((t) => t.number === number && t.point && (!station || t.station === station));
    const data = await either(() => loko.fetchTrain(number, station, dot?.speed ?? null), `/api/trains/${encodeURIComponent(number)}`);
    if (number !== wanted) return;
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
    if ((first || fit) && track) {
      const box = track.coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(track.coords[0], track.coords[0]));
      map.fitBounds(box, { padding: 50, maxZoom: 11, animate: !reduceMotion });
    }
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
function board(number, title, subtitle) {
  const close = el('button', 'close', 'Close');
  close.type = 'button';
  close.onclick = () => select(null);
  return el('header', 'board', el('div', 'top', el('span', 'num', number), close), el('h1', '', title), subtitle ? el('p', '', subtitle) : null);
}

function renderMessage(number, message) {
  $('train').replaceChildren(board(number, 'Train'), el('p', 'now', message));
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
  const route = t.source && t.destination ? `${t.source} to ${t.destination}` : null;
  const parts = [board(t.number, t.name, route)];
  if (t.exceptions.length) parts.push(el('p', 'notice', t.exceptions.join(' ')));

  const now = el('div', 'now', el('p', 'where', whereText(t)));
  if (t.delay !== null && t.isLive) now.append(el('p', `delay ${t.delay > 0 ? 'late' : 'ontime'}`, delayText(t.delay).replace(/^o/, 'O')));
  const meta = el('p', 'meta', metaText(t));
  meta.id = 'meta';
  now.append(meta);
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
  train = null; track = null;
  loadTrain({ fit: true });
  await ready;
  if (number !== wanted) return;
  if (!train) clearFollowed();
  drawTrains();
  if (!number) map.fitBounds(INDIA, { padding: 20, animate: !reduceMotion });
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
    const b = el('button', '', el('b', '', r.number), el('span', '', r.name));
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
