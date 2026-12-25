// What the 1 GB memory test counts as held, and which service it blames (audit 2026-12-23).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { anonOf, held, unitsGrown } from './lib/held-memory.mjs';

const MB = 1024 * 1024;
const stat = (lines) =>
	Object.entries(lines)
		.map(([k, v]) => `${k} ${v * MB}`)
		.join('\n');

const quiet = { anon: 300, file: 200, kernel: 80, shmem: 4, slab_reclaimable: 30, sock: 1 };

test('the cache of names and files in the kernel is not counted as held', () => {
	const before = held(stat(quiet));
	assert.equal(before, (300 + 4 + (80 - 30) + 1) * MB);
	// a backup walked a large tree: the kernel's share grew by what it can give back
	const after = held(stat({ ...quiet, kernel: 180, slab_reclaimable: 130, file: 500 }));
	assert.equal(after, before);
});

test('memory the kernel cannot give back is counted', () => {
	const more = held(stat({ ...quiet, kernel: 100 }));
	assert.equal(more - held(stat(quiet)), 20 * MB);
});

test('an older kernel names the parts: per-CPU memory and network buffers are among them', () => {
	const old = {
		anon: 300,
		shmem: 4,
		slab_unreclaimable: 20,
		kernel_stack: 3,
		pagetables: 6,
		percpu: 5,
		sock: 2,
		slab_reclaimable: 90
	};
	assert.equal(held(stat(old)), (300 + 4 + 20 + 3 + 6 + 5 + 2) * MB);
});

test('a service that grew past its limit is named, the others are not', () => {
	const limits = { 'atc-panel': 15, 'atc-agent': 15 };
	const first = { 'atc-panel': 70, 'atc-agent': 40, docker: 120 };
	assert.deepEqual(unitsGrown(first, { 'atc-panel': 78, 'atc-agent': 60, docker: 300 }, limits), [
		['atc-agent', 20, 15]
	]);
	assert.deepEqual(unitsGrown(first, { 'atc-panel': 85, 'atc-agent': 55, docker: 90 }, limits), []);
	// a service that was not measured (not running) is not judged
	assert.deepEqual(unitsGrown({ 'atc-panel': 70 }, { 'atc-panel': 71 }, limits), []);
});

test('the memory of its own a service holds is read from its cgroup', () => {
	assert.equal(anonOf(stat(quiet)), 300 * MB);
	assert.equal(anonOf(''), 0);
});
