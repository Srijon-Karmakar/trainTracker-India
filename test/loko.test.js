import test from 'node:test';
import assert from 'node:assert/strict';
import { normaliseMap, normaliseTrain, pickRun } from '../public/loko.js';
import { buildTrack, nearestKm } from '../public/geo.js';

// Trimmed from real Loko responses for 10103 on 2026-12-22.
const pt = (code, name, km, lng, lat) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: { code, name, km, type: 'station' } });
const route = { features: [
  { type: 'Feature', geometry: { type: 'LineString', coordinates: [[72.836, 18.94], [73.2, 18.3], [73.42, 17.77], [73.5, 17.6], [74, 15.27]] }, properties: { train_name: 'Mandovi Express' } },
  pt('CSMT', 'Mumbai CSM Trm', 0, 72.836, 18.94), pt('KLBN', 'Kalambani Budruk', 150, 73.42, 17.77), pt('KHED', 'Khed', 171, 73.5, 17.6), pt('MAO', 'Madgaon Jn', 435, 74, 15.27),
] };
const live = {
  curStn: 'KLBN', departedCurStn: true, delay: 348, lat: 17.7, lng: 73.453, lastUpdateIsoDate: '2026-12-22T17:04:00+05:30',
  pitstop_next_to_curstn: { station_code: 'KHED' }, running_status: 'running', source_station: 'CSMT', destination_station: 'MAO', train_name: 'MANDOVI EXPRESS',
  rescheduled_info: { message: '[Train is Rescheduled]' },
  days_schedule: [
    { station_code: 'CSMT', departed: true, stops: true, sno: 0, sch_departure_tm: 1797903600, actual_departure_tm: 1797912660, sch_arrival_tm: 1797903600 },
    { station_code: 'KHED', departed: false, stops: true, sno: 55, sch_arrival_tm: 1797917000, actual_arrival_tm: 1797938000 },
  ],
};

test('Loko train: names, times and position between stations', () => {
  const t = normaliseTrain('10103', live, route);
  assert.equal(t.name, 'Mandovi Express');
  assert.equal(t.position.name, 'Kalambani Budruk');
  assert.equal(t.nextHalt.name, 'Khed');
  assert.ok(t.position.km > 150 && t.position.km < 171, String(t.position.km));
  assert.equal(t.stops[0].schedArr, null);
  assert.equal(t.stops[0].schedDep, '2026-12-22T01:40:00.000Z'); // 07:10 IST
  assert.deepEqual(t.exceptions, ['Train is Rescheduled']);
});

test('Loko train still works without a route', () => {
  const t = normaliseTrain('10103', live, null);
  assert.equal(t.name, 'MANDOVI EXPRESS');
  assert.deepEqual(t.position.point, [73.453, 17.7]);
  assert.equal(t.line, null);
});

test('Loko map rows', () => {
  const [t] = normaliseMap({ data: [['00113', 8, 2, 21.8169, 76.35436, 357.1, 1492, 1, 1, 'BRGJ', 522.2, 'KNW', 527.4, 0]], meta: { observedAtMs: [1797939413000] } });
  assert.deepEqual(t, { number: '00113', point: [76.35436, 21.8169], bearing: 357.1, delay: 1492, reported: true, departed: true, toNext: 527.4 - 522.2, station: 'BRGJ', speed: 0, seenAt: 1797939413000 });
});

test('the run matching the clicked dot wins, then the newest running one', () => {
  const runs = [{ start_date: '2026-12-20', status: 'running', cur_stn: 'A' }, { start_date: '21-12-2026', status: 'running', cur_stn: 'B' }];
  assert.equal(pickRun(runs, 'A'), '2026-12-20');
  assert.equal(pickRun(runs, null), '2026-12-21');
});

test('position on a line that doubles back stays near the last station', () => {
  const stops = [[0, 0], [50, 0.45], [100, 0.9], [150, 0.45], [200, 0]].map(([km, lng]) => ({ km, lng, lat: 0 }));
  const track = buildTrack([[0, 0], [0.45, 0], [0.9, 0], [0.45, 0], [0, 0]], stops);
  assert.ok(Math.abs(nearestKm(track, [0.6, 0], 50) - 66.7) < 1);
  assert.ok(Math.abs(nearestKm(track, [0.3, 0], 150) - 166.7) < 1);
});
