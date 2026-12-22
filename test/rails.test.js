import test from 'node:test';
import assert from 'node:assert/strict';
import { Rails } from '../public/rails.js';
import { estimateKm, pointAt } from '../public/geo.js';

// A line east along the equator, cut in two pieces that overlap, the second drawn backwards; a branch north.
const rails = new Rails([[[70, 0], [70.02, 0]], [[70.05, 0], [70.0195, 0]], [[70.02, 0], [70.02, 0.05]]], 0);

test('a train follows the rails across cut lines, in its own direction', () => {
  const east = rails.path([70.01, 0.001], 80, 500, 3000);
  assert.ok(east.whole);
  const [lng, lat] = pointAt(east, east.start + 2.5);
  assert.ok(Math.abs(lng - (70.01 + 2.5 / 111.32)) < 1e-4 && Math.abs(lat) < 1e-6, `${lng} ${lat}`);
  const west = rails.path([70.03, 0], 270, 0, 2000);
  assert.ok(pointAt(west, west.start + 1.5)[0] < 70.03);
});

test('a train standing at the very end of a piece carries on to the next', () => {
  const cut = new Rails([[[70, 0], [70.02, 0]], [[70.0202, 0], [70.05, 0]]], 0);
  assert.ok(cut.path([70.02, 0], 90, 0, 2000).whole);
});

test('no track nearby, or none running that way, gives no path', () => {
  assert.equal(rails.path([71, 1], 90, 0, 1000), null);
  assert.equal(rails.path([70.005, 0], 0, 0, 1000), null);
});

test('an old report still moves for 10 minutes from when it was first seen', () => {
  const at = (min) => Date.parse('2026-01-01T10:00:00Z') + min * 60_000;
  const train = { isLive: true, updatedAt: '2026-01-01T10:00:00Z', since: at(40), nextHalt: { km: 500 }, position: { km: 100, speed: 0, pace: 60, status: 'departed' } };
  assert.equal(estimateKm(train, at(40)), 110);
  assert.equal(estimateKm(train, at(45)), 115);
  assert.equal(estimateKm(train, at(90)), 120);
});
