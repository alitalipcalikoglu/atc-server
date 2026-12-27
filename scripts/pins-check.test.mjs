// scripts/pins-check.mjs: the pinned versions are found where they are written, and compared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { behind, newestOfLine, older, readPins } from './pins-check.mjs';

// a pin that moved to another file or form must fail here, not pass the daily check unseen
test('every pinned version is found in the source', () => {
	const pins = readPins();
	assert.deepEqual(Object.keys(pins), ['node', 'restic', 'caddy', 'caddy-rules', 'rclone']);
	for (const v of Object.values(pins)) assert.match(v, /^\d+\.\d+\.\d+$/);
});

test('versions are compared as numbers', () => {
	assert.equal(older('1.9.0', '1.10.0'), true);
	assert.equal(older('1.10.0', '1.9.0'), false);
	assert.equal(older('26.15.0', '26.15.0'), false);
});

test('a newer Node of the same line is behind, a new major line is not', () => {
	const index = [
		{ version: 'v27.1.0' },
		{ version: 'v26.16.1' },
		{ version: 'v26.15.0' },
		{ version: 'v24.9.0' }
	];
	assert.equal(newestOfLine(index, '26.15.0'), '26.16.1');
	assert.equal(newestOfLine(index, '27.1.0'), '27.1.0');
	assert.equal(newestOfLine([], '26.15.0'), '26.15.0');
});

test('only the pins that are behind are named', () => {
	assert.deepEqual(
		behind(
			{ node: '26.15.0', restic: '0.20.0', rclone: '1.76.1' },
			{ node: '26.16.1', restic: '0.20.0', rclone: '1.75.0' }
		),
		['node: 26.15.0 is pinned, 26.16.1 is out']
	);
});
