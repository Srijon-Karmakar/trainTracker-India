// Pure position maths, shared by the browser, the demo data and the tests.
// Points are [lng, lat].
const RAD = Math.PI / 180;

export function haversineKm([lng1, lat1], [lng2, lat2]) {
  const a = Math.sin((lat2 - lat1) * RAD / 2) ** 2
    + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin((lng2 - lng1) * RAD / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

// Minutes since midnight in India, whatever the viewer's time zone.
export const istMinutes = (ms) => ((ms + 19_800_000) % 86_400_000) / 60_000;

// Timetable position between two stations; dep/arr are minutes of the day.
export function scheduledPoint(t, ms) {
  const a = [t.from.lng, t.from.lat];
  if (t.to.lat === null || t.to.lng === null || t.dep === null || t.arr === null) return a;
  const span = (t.arr - t.dep + 1440) % 1440;
  const gone = ((istMinutes(ms) - t.dep + 2160) % 1440) - 720; // nearest side of midnight
  const f = span ? Math.min(1, Math.max(0, gone / span)) : Number(gone > 0);
  return [a[0] + (t.to.lng - a[0]) * f, a[1] + (t.to.lat - a[1]) * f];
}

// Ties timetable kilometres to the drawn track, whose length never quite matches.
export function buildTrack(line, stops) {
  const placed = stops.filter((s) => s.km !== null && s.lat !== null && s.lng !== null);
  const coords = line?.length > 1 ? line : placed.map((s) => [s.lng, s.lat]);
  if (coords.length < 2) return null;
  const along = [0];
  for (let i = 1; i < coords.length; i++) along.push(along[i - 1] + haversineKm(coords[i - 1], coords[i]));

  const marks = [];
  let from = 0;
  for (const s of placed) {
    const prev = marks.at(-1);
    if (prev && s.km <= prev.km) continue;
    // Search ahead only a plausible distance so routes that double back stay in order.
    const reach = prev ? prev.at + (s.km - prev.km) * 1.5 + 10 : Infinity;
    let best = from, bestD = Infinity;
    for (let i = from; i < coords.length && along[i] <= reach; i++) {
      const d = haversineKm(coords[i], [s.lng, s.lat]);
      if (d < bestD) { bestD = d; best = i; }
    }
    marks.push({ km: s.km, at: along[best] });
    from = best;
  }
  return { coords, along, marks };
}

export function toAlong({ marks, along }, km) {
  if (marks.length < 2) return Math.min(km, along.at(-1));
  if (km <= marks[0].km) return marks[0].at;
  const i = marks.findIndex((m) => m.km >= km);
  if (i < 0) return marks.at(-1).at;
  const a = marks[i - 1], b = marks[i];
  return a.at + (b.at - a.at) * (km - a.km) / (b.km - a.km);
}

// The point a given distance along the drawn track, clamped to its ends.
export function pointAt({ coords, along }, d) {
  let lo = 0, hi = along.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (along[mid] <= d) lo = mid; else hi = mid;
  }
  const f = Math.min(1, Math.max(0, (d - along[lo]) / (along[hi] - along[lo] || 1)));
  return [coords[lo][0] + (coords[hi][0] - coords[lo][0]) * f, coords[lo][1] + (coords[hi][1] - coords[lo][1]) * f];
}

// Splits the track at a timetable kilometre: where the train is, and the line on each side.
export const splitTrack = (track, km) => splitAlong(track, toAlong(track, km));

export function splitAlong({ coords, along }, d) {
  let i = along.findIndex((x) => x >= d);
  if (i < 0) i = along.length - 1;
  if (i === 0) i = 1;
  const len = along[i] - along[i - 1];
  const f = len ? (d - along[i - 1]) / len : 0;
  const a = coords[i - 1], b = coords[i];
  const point = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  return { point, done: [...coords.slice(0, i), point], ahead: [point, ...coords.slice(i)] };
}

const HOUR = 3_600_000;
const ENDED = ['completed', 'cancelled', 'not-started'];

// Runs a train on from its last report by the expected times at the stations ahead, waiting at halts.
// Times that have already passed are replaced by a run at `cruise` km/h. Ends 20 minutes after the position was
// last news: by then something else is going on.
function byExpectedTimes({ position: p, updatedAt, since, heldFrom }, stops, ms) {
  const reported = Date.parse(updatedAt);
  const now = Math.min(ms, Math.max(reported, since ?? 0) + HOUR / 3);
  let km = p.km, time = heldFrom ?? reported;
  if (p.status === 'at-station') {
    const leaves = Date.parse(stops.find((s) => s.code === p.code)?.dep);
    time = Math.max(reported, leaves || reported + 120_000);
  }
  for (const s of stops) {
    if (s.km === null || s.km <= p.km + 0.05) continue;
    if (now <= time) return km;
    const far = s.km - km;
    const due = (Date.parse(s.arr ?? s.dep) - time) / HOUR;
    const hours = due > 0 ? Math.min(far / (p.cruise * 0.4), Math.max(far / 160, due)) : far / p.cruise;
    const arrives = time + hours * HOUR;
    if (now < arrives) return km + far * (now - time) / (arrives - time);
    km = s.km;
    time = s.halt ? Math.max(arrives + 60_000, Date.parse(s.dep) || 0) : arrives;
  }
  return km;
}

// Where a train should be by now. Uses expected times when there are any (`cruise` is set by the app);
// otherwise carries the last report forward at its reported speed: never past the next halt,
// and never for more than 10 minutes, counted afresh from when we first saw the report (`since`) so that an
// already old report still moves. `pace` stands in when no speed is reported.
export function estimateKm(train, ms) {
  const { position: p, nextHalt, updatedAt } = train;
  if (!p || p.km === null) return null;
  if (ENDED.includes(train.status)) return p.km;
  if (train.isLive && updatedAt && p.cruise && train.stops?.some((s) => s.km > p.km + 0.05 && (s.arr || s.dep))) return byExpectedTimes(train, train.stops, ms);
  const speed = p.pace ?? p.speed;
  if (!train.isLive || !speed || p.status === 'at-station' || !updatedAt) return p.km;
  const upTo10 = (from, to) => Math.min(10 / 60, Math.max(0, (to - from) / 3_600_000));
  const reported = Date.parse(updatedAt);
  const hours = train.since ? upTo10(reported, train.since) + upTo10(train.since, ms) : upTo10(reported, ms);
  const km = p.km + speed * hours;
  return nextHalt?.km != null ? Math.max(p.km, Math.min(km, nextHalt.km)) : km;
}

function toKm({ marks }, d) {
  if (marks.length < 2) return d;
  let i = marks.findIndex((m) => m.at >= d);
  if (i < 0) return marks.at(-1).km;
  if (i === 0) return marks[0].km;
  const a = marks[i - 1], b = marks[i];
  return a.km + (b.km - a.km) * (d - a.at) / (b.at - a.at);
}

// Timetable kilometre of the point on the track closest to a reported position.
// `around` is the last station's kilometre: it stops the match jumping to another
// part of a route that loops or doubles back.
export function nearestKm(track, [lng, lat], around = null) {
  const { coords, along } = track;
  const lo = around === null ? 0 : toAlong(track, around) - 20;
  const hi = around === null ? Infinity : toAlong(track, around) + 150;
  const kx = 111.32 * Math.cos(lat * RAD), ky = 110.57;
  let best = Infinity, at = null;
  for (let i = 1; i < coords.length; i++) {
    if (along[i] < lo || along[i - 1] > hi) continue;
    const ax = (coords[i - 1][0] - lng) * kx, ay = (coords[i - 1][1] - lat) * ky;
    const dx = (coords[i][0] - coords[i - 1][0]) * kx, dy = (coords[i][1] - coords[i - 1][1]) * ky;
    const len = dx * dx + dy * dy;
    const f = len ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len)) : 0;
    const d = Math.hypot(ax + dx * f, ay + dy * f);
    if (d < best) { best = d; at = along[i - 1] + (along[i] - along[i - 1]) * f; }
  }
  // Far off the mapped line (a diversion, or a bad map): trust the station instead.
  return at === null || best > 25 ? around : toKm(track, at);
}
