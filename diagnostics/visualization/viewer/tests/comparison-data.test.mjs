import test from 'node:test';
import assert from 'node:assert/strict';
import {alignedFrames, compatibilityIssue} from '../src/comparison-data.ts';

const frames = (...times) => times.map(valid_time => ({valid_time}));

test('comparison matches exact instants across different run start times and leaves gaps', () => {
  assert.deepEqual(alignedFrames(
    frames('2026-07-01T00:06:00Z', '2026-07-01T00:12:00Z', '2026-07-01T00:18:00Z', '2026-07-01T00:24:00'),
    frames('2026-07-01T08:18:00+08:00', '2026-07-01T00:06:00+00:00', '2026-07-01T00:24:00')
  ), [1, undefined, 0, undefined]);
});

test('a shared comparison legend requires matching variable, units, overlap and color scale', () => {
  const weather_style = {min: 0, max: 75, step: 1, colors: [[0, 0, 0]], over: [1, 1, 1]};
  const a = {variable: 'CREF', units: 'dBZ', extent: [10, 10, 20, 20], weather_style};
  assert.equal(compatibilityIssue(a, {...a, extent: [12, 12, 23, 23]}), '');
  assert.match(compatibilityIssue(a, {...a, variable: 'VIL'}), /variable/);
  assert.match(compatibilityIssue(a, {...a, units: 'mm'}), /units/);
  assert.match(compatibilityIssue(a, {...a, extent: [20, 20, 30, 30]}), /overlap/);
  assert.match(compatibilityIssue(a, {...a, weather_style: {...weather_style, max: 85}}), /color scales/);
});
