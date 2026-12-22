// Simulated upstream used when no API key is set. Station positions are real;
// the trains and their timings are invented and named so nobody mistakes them.
import { haversineKm } from '../public/geo.js';

const S = {
  NDLS: ['New Delhi', 28.643, 77.219], MTJ: ['Mathura Jn', 27.480, 77.673], KOTA: ['Kota Jn', 25.223, 75.881],
  RTM: ['Ratlam Jn', 23.340, 75.050], BRC: ['Vadodara Jn', 22.310, 73.181], ST: ['Surat', 21.205, 72.841],
  MMCT: ['Mumbai Central', 18.969, 72.819], CNB: ['Kanpur Central', 26.454, 80.351], PRYJ: ['Prayagraj Jn', 25.446, 81.829],
  DDU: ['Pt DD Upadhyaya Jn', 25.281, 83.119], GAYA: ['Gaya Jn', 24.803, 84.999], DHN: ['Dhanbad Jn', 23.792, 86.428],
  HWH: ['Howrah Jn', 22.583, 88.342], AGC: ['Agra Cantt', 27.158, 77.990], VGLJ: ['Jhansi', 25.444, 78.553],
  BPL: ['Bhopal Jn', 23.267, 77.413], NGP: ['Nagpur Jn', 21.152, 79.089], BPQ: ['Balharshah', 19.850, 79.352],
  BZA: ['Vijayawada Jn', 16.518, 80.620], MAS: ['Chennai Central', 13.082, 80.275], BBS: ['Bhubaneswar', 20.266, 85.843],
  VSKP: ['Visakhapatnam', 17.722, 83.290], KPD: ['Katpadi Jn', 12.972, 79.138], SBC: ['Bengaluru', 12.978, 77.569],
  PUNE: ['Pune Jn', 18.529, 73.874], SUR: ['Solapur', 17.664, 75.893], SC: ['Secunderabad', 17.434, 78.502], KZJ: ['Kazipet Jn', 17.974, 79.510],
};
const PATHS = [
  ['Delhi – Mumbai', 'NDLS MTJ KOTA RTM BRC ST MMCT', 90],
  ['Delhi – Howrah', 'NDLS CNB PRYJ DDU GAYA DHN HWH', 85],
  ['Delhi – Chennai', 'NDLS MTJ AGC VGLJ BPL NGP BPQ BZA MAS', 75],
  ['Howrah – Chennai', 'HWH BBS VSKP BZA MAS', 65],
  ['Chennai – Bengaluru', 'MAS KPD SBC', 70],
  ['Pune – Secunderabad', 'PUNE SUR SC KZJ', 60],
];
const TRAINS = PATHS.flatMap(([name, p, speed], i) => [
  { number: `DEMO${i * 2 + 1}`, name: `Demo ${name}`, codes: p.split(' '), speed, delay: [4, 0, 27][i % 3] },
  { number: `DEMO${i * 2 + 2}`, name: `Demo ${name.split(' – ').reverse().join(' – ')}`, codes: p.split(' ').reverse(), speed, delay: [0, 12, 0][i % 3] },
]);

const iso = (ms) => `${new Date(ms + 19_800_000).toISOString().slice(0, 19)}+05:30`;
const istMinutes = (ms) => Math.floor(((ms + 19_800_000) % 86_400_000) / 60_000);

function run(t, now) {
  let km = 0;
  const stops = t.codes.map((code, i) => {
    const [name, lat, lng] = S[code];
    if (i) { const [, a, b] = S[t.codes[i - 1]]; km += haversineKm([b, a], [lng, lat]); }
    return { code, name, lat, lng, km };
  });
  const period = (km / t.speed) * 3_600_000;
  const offset = (Number(t.number.slice(4)) * 0.37 % 1) * period;
  const elapsed = (now + offset) % period;
  const start = now - elapsed;
  const at = (elapsed / 3_600_000) * t.speed;
  const i = Math.max(0, stops.findLastIndex((s) => s.km <= at));
  return { stops, at, i, time: (s) => start + (s.km / t.speed) * 3_600_000 };
}

export function demoFetch(url) {
  const { pathname } = new URL(url);
  const now = Date.now();
  const ok = (data) => Promise.resolve(Response.json({ success: true, data }));
  if (pathname === '/v1/lookup/trains') return ok(Object.fromEntries(TRAINS.map((t) => [t.number, t.name])));
  if (pathname === '/v1/legacy/trains/live-map') {
    return ok(TRAINS.map((t) => {
      const { stops, i, time } = run(t, now);
      const a = stops[i], b = stops[i + 1] ?? a;
      return {
        train_number: t.number, train_name: t.name,
        current_station_name: a.name, current_lat: a.lat, current_lng: a.lng, departure_minutes: istMinutes(time(a)),
        next_station_name: b.name, next_lat: b.lat, next_lng: b.lng, next_arrival_minutes: istMinutes(time(b)),
      };
    }));
  }
  const [, number, what] = pathname.match(/^\/v1\/trains\/([^/]+)\/(live|route)$/) ?? [];
  const t = TRAINS.find((x) => x.number === number);
  if (!t) return Promise.resolve(Response.json({ success: false, error: { code: 'TRAIN_NOT_FOUND', message: 'No such demo train.' } }, { status: 404 }));
  const { stops, at, i, time } = run(t, now);
  if (what === 'route') {
    return ok({
      stops: stops.map((s, n) => ({ sequence: n + 1, ...s })),
      geojson: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: stops.map((s) => [s.lng, s.lat]) } },
    });
  }
  const late = t.delay * 60_000;
  const next = stops[i + 1];
  return ok({
    trainNumber: t.number, trainName: t.name, status: 'running', isLive: true, trackingMode: 'simulated',
    lastUpdatedAt: iso(now), delayMinutes: t.delay,
    train: { type: 'Simulated train', source: { name: stops[0].name }, destination: { name: stops.at(-1).name } },
    nextHalt: next && { stationCode: next.code, stationName: next.name, distance: next.km },
    currentLocation: { stationCode: stops[i].code, stationName: stops[i].name, sequence: i + 1, status: 'departed', distanceFromLastStationKm: at - stops[i].km, speedKmh: t.speed },
    route: stops.map((s, n) => ({
      sequence: n + 1, stationCode: s.code, stationName: s.name, isHalt: true, distance: s.km, status: n <= i ? 'departed' : 'upcoming',
      scheduledArrival: n ? iso(time(s) - late) : undefined, scheduledDeparture: n < stops.length - 1 ? iso(time(s) - late) : undefined,
      actualArrival: n ? iso(time(s)) : undefined, actualDeparture: n < stops.length - 1 ? iso(time(s)) : undefined,
      provenance: n <= i ? 'observed' : 'predicted',
    })),
    exceptions: [],
  });
}
