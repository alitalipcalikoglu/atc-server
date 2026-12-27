#!/usr/bin/env node
// ESLint in parts. The whole project at once needs 4 GB of memory, more than a small development
// server has; the lint of a change was then first seen in CI, a run later (2026-12-24).
//
//   node scripts/lint-parts.mjs               files changed since the last release, uncommitted ones too
//   node scripts/lint-parts.mjs --base <ref>  files changed since <ref>
//   node scripts/lint-parts.mjs --all         every file, part by part (slow)
//   node scripts/lint-parts.mjs --whole       every file, three groups side by side (`npm run lint`, CI)
//
// Each part is its own ESLint process, so the memory of one is given back before the next starts.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

/** Files of one process: about 2 GB at its peak with the type information of the project. */
export const PART = 60;
const LINTED = /\.(ts|js|mjs|cjs|svelte)$/;

/** The files of a list that ESLint takes, in parts. */
export function parts(files, size = PART) {
	const linted = [...new Set(files)].filter((f) => LINTED.test(f)).sort();
	return Array.from({ length: Math.ceil(linted.length / size) }, (_, i) =>
		linted.slice(i * size, (i + 1) * size)
	);
}

/** What `--whole` runs side by side: two folders of about the same work, and all that is in neither. */
export const FOLDERS = ['src/routes', 'src/lib'];
export const GROUPS = [
	...FOLDERS.map((folder) => [folder]),
	['.', ...FOLDERS.flatMap((folder) => ['--ignore-pattern', `${folder}/**`])]
];

const eslint = (...args) => [
	'--max-old-space-size=3072',
	'node_modules/eslint/bin/eslint.js',
	...args
];

async function whole() {
	const codes = await Promise.all(
		GROUPS.map(
			(group) =>
				new Promise((done) =>
					spawn(process.execPath, eslint(...group), { stdio: 'inherit' })
						.on('error', () => done(1))
						.on('close', (code, signal) => {
							// ended from outside, for want of memory most likely: it says nothing itself
							if (signal) console.error(`lint of ${group[0]}: ended by ${signal}`);
							done(code ?? 1);
						})
				)
		)
	);
	return codes.every((code) => code === 0);
}

const git = (...args) =>
	execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
		.split('\n')
		.filter(Boolean);

function changedSince(base) {
	return [
		...git('diff', '--name-only', base, '--'),
		...git('ls-files', '--others', '--exclude-standard')
	].filter((f) => existsSync(f));
}

if (import.meta.url === `file://${process.argv[1]}`) {
	if (process.argv.includes('--whole')) process.exit((await whole()) ? 0 : 1);
	const args = process.argv.slice(2);
	const at = args.indexOf('--base');
	let base = at >= 0 ? args[at + 1] : null;
	if (!base && !args.includes('--all')) {
		try {
			base = git('describe', '--tags', '--abbrev=0', 'HEAD')[0];
		} catch {
			base = 'HEAD';
		}
	}
	const todo = parts(args.includes('--all') ? git('ls-files') : changedSince(base));
	let failed = 0;
	for (const [i, files] of todo.entries()) {
		const r = spawnSync(process.execPath, eslint('--no-warn-ignored', ...files), {
			stdio: 'inherit'
		});
		if (r.status !== 0) failed++;
		console.log(`lint part ${i + 1}/${todo.length}: ${r.status === 0 ? 'ok' : 'FAILED'}`);
	}
	if (todo.length === 0) console.log('lint: no changed file to look at');
	process.exitCode = failed ? 1 : 0;
}
