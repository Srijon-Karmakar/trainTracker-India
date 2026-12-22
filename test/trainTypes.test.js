import test from 'node:test';
import assert from 'node:assert/strict';
import { trainType } from '../public/trainTypes.js';
import { buildTrack, pointAt } from '../public/geo.js';

test('categories from names', () => {
  assert.equal(trainType('20671', 'Nagpur - Secunderabad Vande Bharat Express'), 'vande');
  assert.equal(trainType('12952', 'New Delhi - Mumbai Central Tejas Rajdhani Express'), 'premium');
  assert.equal(trainType('12051', 'Mumbai Jan Shatabdi Express'), 'express');
  assert.equal(trainType('10107', 'Mangaluru Central MEMU Express'), 'passenger');
  assert.equal(trainType('64407', 'Ghaziabad - Delhi EMU'), 'local');
  assert.equal(trainType('04165', 'Asarva Special Fare Special'), 'special');
});

test('categories from the number alone, as on the Loko map', () => {
  for (const [number, type] of [['20671', 'vande'], ['12952', 'premium'], ['12051', 'express'], ['10103', 'express'], ['90273', 'local'], ['53172', 'passenger'], ['74001', 'passenger'], ['00101', 'special'], ['DEMO1', 'express']]) {
    assert.equal(trainType(number), type, number);
  }
});

test('a point along the track is interpolated and stays on it', () => {
  const track = buildTrack([[70, 0], [71, 0], [72, 0]], []);
  assert.ok(Math.abs(pointAt(track, track.along[2] * 0.75)[0] - 71.5) < 1e-6);
  assert.deepEqual(pointAt(track, -5), [70, 0]);
  assert.deepEqual(pointAt(track, 1e6), [72, 0]);
});
