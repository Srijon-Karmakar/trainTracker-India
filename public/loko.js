// Loko (https://loko.devh.in/docs): free, no key, for use from people's browsers only.
// Don't move these calls to the server: Loko's fair-use rules ask for prior contact first.
import { buildTrack, nearestKm } from './geo.js';

const BASE = 'https://lokox.devh.in/api/v1/';
// Loko renews the map about every 5 minutes and a train every minute. Asking for the map every 2 means
// a new report waits 2 minutes at most, for one request.
export const MAP_REFRESH = 120_000;
export const TRAIN_REFRESH = 60_000;

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const iso = (seconds) => (num(seconds) ? new Date(seconds * 1000).toISOString() : null);

export const istDate = (ms = Date.now()) => new Date(ms + 19_800_000).toISOString().slice(0, 10);

const cache = new Map();
async function call(path, body, ttl) {
  const id = path + JSON.stringify(body ?? '');
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < ttl) return hit;
  const res = await fetch(BASE + path, {
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Loko answered ${res.status}`);
  const entry = { at: Date.now(), value: await res.json() }; // blocked clients get plain text, which throws here
  cache.set(id, entry);
  return entry;
}

export async function searchTrains(q) {
  const { value } = await call(`search/train?q=${encodeURIComponent(q)}`, null, 600_000);
  return value.flatMap((row) => Object.entries(row)).map(([number, name]) => ({ number, name }));
}

export async function fetchMap() {
  const { value, at } = await call('live/map', null, MAP_REFRESH - 1000);
  return { trains: normaliseMap(value), fetchedAt: at, refreshMs: MAP_REFRESH, provider: 'Loko' };
}

export function normaliseMap({ data, meta }) {
  return data.map((r, i) => ({
    number: String(r[0]),
    point: [num(r[4]), num(r[3])],
    bearing: num(r[5]),
    delay: num(r[6]),
    reported: Boolean(r[8]),
    departed: Boolean(r[7]),
    toNext: num(r[12]) > num(r[10]) ? num(r[12]) - num(r[10]) : null, // km between the last station and the next
    station: r[9],
    speed: num(r[13]),
    seenAt: num(meta?.observedAtMs?.[i]),
  })).filter((t) => t.point[0] && t.point[1]);
}

// A long-distance train can have several runs under way at once.
export function pickRun(runs, station) {
  const dated = (runs ?? []).filter((r) => r.start_date).map((r) => ({
    ...r, date: r.start_date.replace(/^(\d\d)-(\d\d)-(\d{4})$/, '$3-$2-$1'),
  })).sort((a, b) => b.date.localeCompare(a.date));
  const running = dated.filter((r) => r.status === 'running');
  const today = istDate();
  return (running.find((r) => station && r.cur_stn === station) ?? running[0]
    ?? dated.find((r) => r.date <= today) ?? dated.at(-1))?.date ?? today;
}

// `date` pins the run being followed once it is known.
export async function fetchTrain(number, station, speed, date = null) {
  const n = encodeURIComponent(number);
  const [runs, route] = await Promise.all([
    date ? null : call(`live/train/${n}`, null, 600_000).catch(() => null),
    call(`train/${n}/route`, null, 86_400_000).catch(() => null),
  ]);
  date ??= pickRun(runs?.value.runs, station);
  const { value, at } = await call('train/live/status', { train_number: number, date }, TRAIN_REFRESH - 1000);
  if (!value?.days_schedule?.length) throw new Error('Loko has no report for this train');
  return { ...normaliseTrain(number, value, route?.value, speed), runDate: date, fetchedAt: at, refreshMs: TRAIN_REFRESH, provider: 'Loko' };
}

const STATUS = { not_started: 'not-started', end: 'completed' };

export function normaliseTrain(number, live, route, speed = null) {
  const line = route?.features?.find((f) => f.geometry?.type === 'LineString');
  const places = (route?.features ?? []).filter((f) => f.geometry?.type === 'Point').map((f) => ({
    code: f.properties.code, name: f.properties.name, km: num(f.properties.km), platform: f.properties.platform,
    lng: num(f.geometry.coordinates[0]), lat: num(f.geometry.coordinates[1]),
  }));
  const byCode = new Map(places.map((p) => [p.code, p]));
  const nameOf = (code) => byCode.get(code)?.name ?? code ?? null;

  const rows = live.days_schedule;
  const stops = rows.map((d, i) => {
    const place = byCode.get(d.station_code);
    const first = i === 0, last = i === rows.length - 1;
    return {
      seq: d.sno, code: d.station_code, name: nameOf(d.station_code), halt: d.stops !== false,
      km: place?.km ?? null, lat: place?.lat ?? num(d.lat), lng: place?.lng ?? num(d.lng),
      status: d.departed ? 'departed' : 'upcoming', platform: d.platform || place?.platform || null,
      schedArr: first ? null : iso(d.sch_arrival_tm), schedDep: last ? null : iso(d.sch_departure_tm),
      arr: first ? null : iso(d.actual_arrival_tm), dep: last ? null : iso(d.actual_departure_tm),
    };
  });

  const status = STATUS[live.running_status] ?? live.running_status ?? null;
  const coords = line?.geometry.coordinates ?? null;
  const here = [num(live.lng), num(live.lat)];
  const track = buildTrack(coords, places);
  const near = byCode.get(live.curStn)?.km ?? null;
  const next = live.pitstop_next_to_curstn?.station_code;
  const message = (info) => (typeof info === 'string' ? info : info?.message)?.replace(/^\[|\]$/g, '');

  return {
    number, name: line?.properties.train_name ?? live.train_name ?? number, type: null,
    source: nameOf(live.source_station), destination: nameOf(live.destination_station),
    startDate: live.start_date ?? null, status,
    isLive: Boolean(live.lastUpdateIsoDate), updatedAt: live.lastUpdateIsoDate ?? null,
    delay: num(live.delay),
    nextHalt: next ? { code: next, name: nameOf(next), km: byCode.get(next)?.km ?? null } : null,
    exceptions: [message(live.cancelled_info), message(live.rescheduled_info)].filter(Boolean),
    position: live.curStn ? {
      km: track && here[0] && here[1] ? nearestKm(track, here, near) : near,
      point: here[0] && here[1] ? here : null,
      code: live.curStn, name: nameOf(live.curStn), speed,
      status: live.departedCurStn ? 'departed' : 'at-station',
    } : null,
    stops, places, line: coords,
  };
}
