import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DAY = 86_400_000;
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Failed calls also count towards the quota, so failures are remembered too.
function errorTtl(status) {
  if (status === 403 || status === 404) return 3_600_000;
  if (status === 429) return 300_000;
  return 60_000;
}

export function createApi({
  key, fetchImpl = fetch, cacheDir = null, base = 'https://api.railradar.in',
  liveTtl = 120_000, mapTtl = 900_000, now = Date.now, demo = false,
}) {
  const memory = new Map(); // id -> { at, value } | { at, error }
  const pending = new Map();
  let quota = null;

  async function upstream(url) {
    let res;
    try {
      res = await fetchImpl(base + url, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new ApiError(502, 'UNREACHABLE', 'Could not reach RailRadar.');
    }
    const remaining = num(res.headers.get('x-ratelimit-remaining-month'));
    if (remaining !== null) quota = { remaining, limit: num(res.headers.get('x-ratelimit-limit-month')) };
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.success) {
      throw new ApiError(res.ok ? 502 : res.status, body?.error?.code ?? 'UPSTREAM', body?.error?.message ?? 'RailRadar returned an error.');
    }
    return body.data;
  }

  const file = (id) => path.join(cacheDir, `${encodeURIComponent(id)}.json`);

  // Fresh cache -> shared in-flight request -> upstream -> stale cache on failure.
  async function cached(id, ttl, load, { disk = false } = {}) {
    let hit = memory.get(id);
    if (!hit && disk && cacheDir) {
      hit = await readFile(file(id), 'utf8').then(JSON.parse).catch(() => undefined);
      if (hit) memory.set(id, hit);
    }
    if (hit?.error && now() - hit.at < errorTtl(hit.error.status)) {
      if (hit.stale) return { ...hit.stale, stale: true };
      throw hit.error;
    }
    if (hit && !hit.error && now() - hit.at < ttl) return hit;
    if (pending.has(id)) return pending.get(id);

    const job = (async () => {
      try {
        const entry = { at: now(), value: await load() };
        memory.set(id, entry);
        if (disk && cacheDir) {
          await mkdir(cacheDir, { recursive: true });
          await writeFile(file(id), JSON.stringify(entry)).catch((e) => console.warn('Cache write failed:', e.message));
        }
        return entry;
      } catch (error) {
        const stale = hit?.error ? hit.stale : hit;
        memory.set(id, { at: now(), error, stale });
        if (stale) return { ...stale, stale: true };
        throw error;
      } finally {
        pending.delete(id);
      }
    })();
    pending.set(id, job);
    return job;
  }

  const directory = () => cached('directory', 7 * DAY, async () => Object.entries(await upstream('/v1/lookup/trains')), { disk: true });

  return {
    info: () => ({ demo, quota }),

    async search(q) {
      const query = q.trim().toLowerCase();
      if (!query) return [];
      const words = query.split(/\s+/);
      const { value } = await directory();
      return value
        .filter(([n, name]) => n.toLowerCase().startsWith(query) || words.every((w) => name.toLowerCase().includes(w)))
        .sort((a, b) => b[0].toLowerCase().startsWith(query) - a[0].toLowerCase().startsWith(query) || a[0].localeCompare(b[0]))
        .slice(0, 12)
        .map(([number, name]) => ({ number, name }));
    },

    async map() {
      const { value, at, stale } = await cached('map', mapTtl, async () => normaliseMap(await upstream('/v1/legacy/trains/live-map')));
      return { trains: value, fetchedAt: at, stale: Boolean(stale), refreshMs: mapTtl };
    },

    async train(number) {
      // Reject unknown numbers locally so typos and bots can't drain the quota.
      const known = await directory().catch(() => null);
      if (known && !known.value.some(([n]) => n.toUpperCase() === number)) {
        throw new ApiError(404, 'TRAIN_NOT_FOUND', `No train with the number ${number}.`);
      }
      const p = encodeURIComponent(number);
      const [live, route] = await Promise.all([
        cached(`live-${number}`, liveTtl, () => upstream(`/v1/trains/${p}/live`)),
        cached(`route-${number}`, 30 * DAY, () => upstream(`/v1/trains/${p}/route?format=geojson&stops=true`), { disk: true }).catch(() => null),
      ]);
      return { ...normaliseTrain(live.value, route?.value), fetchedAt: live.at, stale: Boolean(live.stale), refreshMs: liveTtl };
    },
  };
}

export function normaliseMap(rows) {
  return rows.map((r) => ({
    number: String(r.train_number),
    name: r.train_name,
    from: { name: r.current_station_name, lat: num(r.current_lat), lng: num(r.current_lng) },
    to: { name: r.next_station_name, lat: num(r.next_lat), lng: num(r.next_lng) },
    dep: num(r.departure_minutes),
    arr: num(r.next_arrival_minutes),
  })).filter((t) => t.from.lat !== null && t.from.lng !== null);
}

export function normaliseTrain(live, route) {
  const places = new Map((route?.stops ?? []).map((s) => [s.code, s]));
  const stops = (live.route ?? []).map((s) => ({
    seq: s.sequence,
    code: s.stationCode,
    name: s.stationName,
    halt: s.isHalt !== false,
    km: num(s.distance),
    lat: num(places.get(s.stationCode)?.lat),
    lng: num(places.get(s.stationCode)?.lng),
    status: s.status ?? null,
    platform: s.platform ?? null,
    schedArr: s.scheduledArrival ?? null,
    schedDep: s.scheduledDeparture ?? null,
    arr: s.actualArrival ?? null,
    dep: s.actualDeparture ?? null,
    observed: s.provenance === 'observed',
  }));

  const loc = live.currentLocation;
  let position = null;
  if (loc) {
    const i = stops.findIndex((s) => s.seq === loc.sequence || (loc.sequence === undefined && s.code === loc.stationCode));
    const past = num(loc.distanceFromLastStationKm);
    const progress = num(loc.segmentProgress);
    let km = num(loc.distanceFromOriginKm);
    if (i >= 0 && stops[i].km !== null) {
      const next = stops[i + 1]?.km;
      if (past !== null) km = stops[i].km + past;
      else if (progress !== null && next != null) km = stops[i].km + progress * (next - stops[i].km);
      else km ??= stops[i].km;
    }
    position = { km, code: loc.stationCode, name: loc.stationName, status: loc.status ?? null, speed: num(loc.speedKmh) };
  }

  const line = route?.geojson?.geometry;
  return {
    number: live.trainNumber,
    name: live.trainName,
    type: live.train?.type ?? null,
    source: live.train?.source?.name ?? stops[0]?.name ?? null,
    destination: live.train?.destination?.name ?? stops.at(-1)?.name ?? null,
    startDate: live.startDate ?? null,
    status: live.status ?? null,
    isLive: Boolean(live.isLive),
    trackingMode: live.trackingMode ?? null,
    updatedAt: live.lastUpdatedAt ?? null,
    delay: num(live.delayMinutes) ?? num(loc?.delayMinutes),
    nextHalt: live.nextHalt ? { code: live.nextHalt.stationCode, name: live.nextHalt.stationName, km: num(live.nextHalt.distance) } : null,
    exceptions: (live.exceptions ?? []).map((e) => e.message ?? e.type).filter(Boolean),
    position,
    stops,
    line: line?.type === 'LineString' ? line.coordinates : null,
  };
}
