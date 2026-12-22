import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi, normaliseTrain } from '../lib/api.js';
import { buildTrack, estimateKm, scheduledPoint, splitTrack } from '../public/geo.js';

// Shapes copied from the RailRadar API reference.
const live = {
  trainNumber: '12919', trainName: 'Malwa SF Express', status: 'running', isLive: true, delayMinutes: 4,
  lastUpdatedAt: '2026-11-02T14:00:00+05:30',
  nextHalt: { stationCode: 'C', stationName: 'Cee', distance: 30 },
  currentLocation: { stationCode: 'B', stationName: 'Bee', sequence: 2, status: 'departed', distanceFromLastStationKm: 5, speedKmh: 60 },
  route: [
    { sequence: 1, stationCode: 'A', stationName: 'Ay', isHalt: true, distance: 0 },
    { sequence: 2, stationCode: 'B', stationName: 'Bee', isHalt: false, distance: 10 },
    { sequence: 3, stationCode: 'C', stationName: 'Cee', isHalt: true, distance: 30 },
  ],
  exceptions: [],
};
const route = {
  stops: [{ code: 'A', lat: 0, lng: 0 }, { code: 'B', lat: 0, lng: 0.1 }, { code: 'C', lat: 0, lng: 0.3 }],
  geojson: { geometry: { type: 'LineString', coordinates: [[0, 0], [0.1, 0], [0.2, 0], [0.3, 0]] } },
};
const reply = (data, status = 200) => Response.json(status < 400 ? { success: true, data } : { success: false, error: { code: 'X', message: 'no' } },
  { status, headers: { 'x-ratelimit-remaining-month': '42', 'x-ratelimit-limit-month': '500' } });

test('train is placed on the track from its distance past the last station', () => {
  const t = normaliseTrain(live, route);
  assert.equal(t.position.km, 15);
  const { point } = splitTrack(buildTrack(t.line, t.stops), 15);
  assert.ok(Math.abs(point[0] - 0.15) < 1e-6);
});

test('estimate moves with speed but stops at the next halt and after 10 minutes', () => {
  const t = normaliseTrain(live, route);
  const at = Date.parse(live.lastUpdatedAt);
  assert.equal(estimateKm(t, at + 5 * 60_000), 20);
  assert.equal(estimateKm(t, at + 60 * 60_000), 25);
  t.nextHalt.km = 18;
  assert.equal(estimateKm(t, at + 5 * 60_000), 18);
  t.isLive = false;
  assert.equal(estimateKm(t, at + 5 * 60_000), 15);
});

test('timetable position works across midnight IST', () => {
  const t = { from: { lat: 0, lng: 0 }, to: { lat: 0, lng: 1 }, dep: 1430, arr: 10 };
  assert.ok(Math.abs(scheduledPoint(t, Date.parse('2026-12-22T00:00:00+05:30'))[0] - 0.5) < 1e-6);
  assert.equal(scheduledPoint(t, Date.parse('2026-12-22T00:30:00+05:30'))[0], 1);
  assert.equal(scheduledPoint(t, Date.parse('2026-12-21T23:40:00+05:30'))[0], 0);
});

test('requests are shared and cached; unknown trains cost nothing', async () => {
  const calls = [];
  let clock = 1e12;
  const api = createApi({ key: 'k', now: () => clock, fetchImpl: async (url) => {
    calls.push(new URL(url).pathname);
    return reply(url.includes('/lookup/') ? { 12919: 'Malwa SF Express' } : url.includes('/route') ? route : live);
  } });
  await Promise.all([api.train('12919'), api.train('12919'), api.train('12919')]);
  assert.equal(calls.length, 3); // directory, live, route
  await assert.rejects(api.train('99999'), { status: 404 });
  assert.equal(calls.length, 3);
  clock += 121_000;
  await api.train('12919');
  assert.equal(calls.length, 4); // only live again
  assert.deepEqual(api.info().quota, { remaining: 42, limit: 500 });
});

test('failures are cached, and old data is served as stale', async () => {
  let clock = 1e12, status = 200, calls = 0;
  const api = createApi({ key: 'k', mapTtl: 1000, now: () => clock, fetchImpl: async () => { calls++; return reply([], status); } });
  await api.map();
  clock += 2000; status = 429;
  assert.equal((await api.map()).stale, true);
  assert.equal((await api.map()).stale, true);
  assert.equal(calls, 2);
});
