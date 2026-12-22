import assert from 'node:assert/strict';
import { test } from 'node:test';
import { floorGrowth, restGrowth } from './lib/heap-floor.mjs';

// the agent's heap in two CI runs of the same code: the medians called the first one a leak
const RUNS = [
	[
		33, 56.7, 64.3, 23, 34.8, 23.3, 22.2, 67.6, 23.7, 53.2, 19.4, 31.5, 22.3, 24.2, 17.9, 49.7,
		49.6, 50, 77.6, 38.3, 20.1, 46.8, 62.6, 35.7, 52.6, 76, 66, 20, 68.8, 47.3
	],
	[
		31.1, 57.9, 55.5, 19.4, 24.2, 31.2, 18.6, 50.4, 54.9, 26.8, 24.7, 24.5, 52.2, 18.7, 69.1, 18.9,
		53.2, 17.8, 38.2, 38.3, 78.6, 41.3, 20.4, 41.8, 31.3, 47.5, 25.6, 17.5, 29.4, 51
	]
];
test('a heap that only swings has not grown', () => {
	for (const run of RUNS) assert.ok(floorGrowth(run) < 5, String(floorGrowth(run)));
});
test('a leak under the same swing is seen', () => {
	for (const run of RUNS) assert.ok(floorGrowth(run.map((v, i) => v + i)) > 12.5);
});
test('too short a run says nothing', () => assert.ok(Number.isNaN(floorGrowth([1, 2, 3]))));

test('what is held at rest after each round may swing, not climb', () => {
	assert.equal(restGrowth([10, 50, 60, 52, 58, 51, 57, 53, 59, 51]), 1);
	assert.equal(restGrowth([10, 50, 55, 60, 65, 70, 75, 80, 85, 90]), 30);
	assert.ok(Number.isNaN(restGrowth([1, 2, 3])));
});
