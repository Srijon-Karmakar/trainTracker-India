import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateKm } from '../public/geo.js';

const T = Date.parse('2026-12-22T10:00:00Z');
const iso = (min) => new Date(T + min * 60_000).toISOString();
const stop = (code, km, arr, dep, halt = true) => ({ code, km, halt, arr: arr === null ? null : iso(arr), dep: dep === null ? null : iso(dep) });
const make = (extra = {}) => ({
  isLive: true, status: 'running', updatedAt: iso(0), since: T, heldFrom: T, nextHalt: { km: 10 },
  position: { km: 5, code: 'A', status: 'departed', speed: 60, pace: 60, cruise: 60 },
  stops: [stop('A', 0, null, -5), stop('B', 10, 5, 7), stop('C', 12, 9, 9, false), stop('D', 30, 25, 26)], ...extra,
});
const at = (train, min) => estimateKm(train, T + min * 60_000);

test('a followed train runs by expected times, waits at a halt and then goes on', () => {
  const t = make();
  assert.equal(at(t, 2.5), 7.5);
  assert.equal(at(t, 6), 10);
  assert.equal(at(t, 8), 11);
  assert.ok(at(t, 15) > 12 && at(t, 15) < 30);
});

test('expected times already past do not hold the train', () => {
  const t = make({ stops: [stop('A', 0, null, -50), stop('B', 10, -40, -38), stop('D', 30, -20, null)] });
  assert.equal(at(t, 2), 7);
  assert.equal(at(t, 5), 10);
  assert.ok(at(t, 10) > 10);
});

test('a train at a station leaves at its expected time', () => {
  const t = make({ position: { km: 10, code: 'B', status: 'at-station', speed: 0, pace: 0, cruise: 60 } });
  assert.equal(at(t, 6), 10);
  assert.ok(at(t, 8) > 10);
});

test('it never runs backwards, and gives up 20 minutes after the last news', () => {
  const t = make();
  let last = 0;
  for (let m = 0; m <= 40; m += 0.25) { const km = at(t, m); assert.ok(km >= last, `${m} min`); last = km; }
  assert.equal(at(t, 21), at(t, 60));
  assert.equal(at(make({ status: 'completed' }), 10), 5);
});
