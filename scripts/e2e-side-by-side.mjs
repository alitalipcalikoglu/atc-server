#!/usr/bin/env node
// Runs parts of the browser tests side by side on one machine of CI. All tests of a run share one
// fake server, so they go one after another and leave most of a four-core machine idle. Each part
// here has a server, a database and a fake agent of its own, in a copy of this folder: nothing one
// does can be seen by another. The panel is built once, before the copies are made.
//
//   node scripts/e2e-side-by-side.mjs <total> "<part> <part>" [arguments of playwright test]
//
// Every line is printed under the name of its part; what a part leaves behind (traces) ends up in
// test-results/part-<n>. It fails when any part does. With E2E_COVERAGE set, the lines each server
// ran end up in coverage/part-<n>.json (.github/workflows/coverage.yml).
import { spawn, spawnSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

/** The parts named by `spec` ("3 4") of `total`; throws on anything that is none of them. */
export function partsOf(total, spec) {
	const parts = spec.trim().split(/\s+/).map(Number);
	const right = (n) => Number.isInteger(n) && n >= 1 && n <= total;
	if (!Number.isInteger(total) || !parts.every(right) || new Set(parts).size !== parts.length)
		throw new Error(`e2e-side-by-side: "${spec}" are not parts of ${total}`);
	return parts;
}

/** What a copy does without: the history, what earlier runs left, and the packages (a link). */
const LEFT_OUT = new Set(['.git', 'node_modules', 'test-results']);

function copyTo(dir) {
	for (const name of readdirSync('.'))
		if (!LEFT_OUT.has(name)) cpSync(name, join(dir, name), { recursive: true });
	symlinkSync(resolve('node_modules'), join(dir, 'node_modules'));
}

function run(part, total, cwd, port, args) {
	const child = spawn('npx', ['playwright', 'test', ...args], {
		cwd,
		stdio: ['ignore', 'pipe', 'pipe'],
		env: { ...process.env, E2E_SHARD: `${part}/${total}`, PW_PORT: String(port), PW_BUILT: '1' }
	});
	for (const out of [child.stdout, child.stderr])
		createInterface({ input: out }).on('line', (l) => console.log(`part ${part} | ${l}`));
	return new Promise((done) => {
		child.on('error', (e) => {
			console.log(`part ${part} | ${e.message}`);
			done(1);
		});
		child.on('close', (code) => done(code ?? 1));
	});
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const [total, spec, ...args] = process.argv.slice(2);
	const parts = partsOf(Number(total), spec ?? '');
	const built = spawnSync('npm', ['run', 'build'], { stdio: 'inherit' });
	if (built.status !== 0) process.exit(1);
	const root = mkdtempSync(join(tmpdir(), 'atc-e2e-'));
	const codes = await Promise.all(
		parts.map((part, i) => {
			const dir = join(root, String(part));
			mkdirSync(dir);
			copyTo(dir);
			return run(part, Number(total), dir, 4173 + i, args);
		})
	);
	for (const [i, part] of parts.entries()) {
		const left = join(root, String(part), 'test-results');
		// (the sockets of the fake agent cannot be copied)
		if (existsSync(join(left, 'artifacts')))
			cpSync(join(left, 'artifacts'), `test-results/part-${part}`, { recursive: true });
		if (process.env.E2E_COVERAGE) {
			const to = resolve(`coverage/part-${part}.json`);
			mkdirSync('coverage', { recursive: true });
			const read = ['scripts/e2e-coverage.mjs', 'read', 'coverage/raw', to];
			if (spawnSync('node', read, { cwd: join(root, String(part)), stdio: 'inherit' }).status !== 0)
				codes[i] ||= 1;
		}
		console.log(`part ${part}/${total}: ${codes[i] === 0 ? 'ok' : `FAILED (${codes[i]})`}`);
	}
	rmSync(root, { recursive: true, force: true });
	process.exit(codes.every((c) => c === 0) ? 0 : 1);
}
