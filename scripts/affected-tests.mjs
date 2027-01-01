#!/usr/bin/env node
// Picks the tests a change can break, instead of running all of them (decision 2026-12-21).
//
//   node scripts/affected-tests.mjs            changes since HEAD, uncommitted ones included
//   node scripts/affected-tests.mjs --base v1.34.0   changes since a release (the local gate)
//   node scripts/affected-tests.mjs --files a.svelte,b.ts   as if only these changed
//   add --run to run them (--e2e-only skips the unit tests; --skip-full leaves a whole-panel run
//   to CI and runs the tests of the changed parts and of signing in); without it the plan is printed
//
// A changed file is followed up its importers (and to the API routes a file fetches) until page
// routes; the browser tests that open those pages are picked, and the sweep only for those routes.
// Shared parts (layouts, hooks, test setup, build config, the UI kit) pick every browser test.
// A helper of the tests picks the tests that use it, the stand-in agent the pages that ask the
// agent for the operations it changed.
// Unit tests: `vitest related` on the changed files. The full browser run happens once per
// release in GitHub CI, which catches what the selection misses: add a rule here when it does.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';

const ROOT = process.cwd();

/** Changes that may break any page: every browser test runs. */
export const FULL = [
	/^package(-lock)?\.json$/,
	/^(playwright|vite|vitest)\.config\.ts$/,
	/^tsconfig\.json$/,
	/^src\/(hooks(\.server|\.client)?\.ts|app\.html|app\.d\.ts)$/,
	/^src\/routes\/(\(app\)\/)?\+layout/,
	/^src\/routes\/layout\.css$/,
	/^src\/lib\/components\/ui\//,
	/^drizzle\//,
	// what starts and ends the test server; the other helpers are followed to the tests that use them
	/^e2e\/global-(setup|teardown)\.ts$/
];

/** Code the browser loads: components, pages, texts and what they import; not the server's code. */
export const isClient = (f) =>
	/^messages\/|^src\/.*\.svelte$|^src\/(lib|routes)\/.*\.ts$|^src\/app\.css$|^src\/routes\/layout\.css$/.test(
		f
	) &&
	!isServer(f) &&
	!/\.(spec|test)\.ts$/.test(f);
/** What a page may load and ask: the chosen pages in detail, and every page under one ceiling. */
const BUDGET_SPECS = ['e2e/budget.e2e.ts', 'e2e/budget-pages.e2e.ts'];

/** A helper of the browser tests: a file under e2e/ that is no test itself. */
export const isHelper = (f) => /^e2e\/[^/]+\.ts$/.test(f) && !f.endsWith('.e2e.ts');
/** The stand-in agent and its file system: every operation the panel asks of the agent in a test. */
const STAND_IN = /^e2e\/fake-(agent|fs)\.ts$/;

/**
 * The tests that use a changed helper, through other helpers too (`fixtures.ts` hands on what
 * `auth.ts` makes). `texts` is the source of every file under e2e/ by its name.
 */
export function helperSpecs(changed, texts) {
	const uses = (file, helper) =>
		new RegExp(`from '\\./${helper.replace(/^e2e\//, '').replace(/\.ts$/, '')}(\\.js)?'`).test(
			texts[file] ?? ''
		);
	const seen = new Set(changed.filter(isHelper));
	const todo = [...seen];
	const specs = new Set();
	while (todo.length) {
		const helper = todo.pop();
		for (const file of Object.keys(texts)) {
			if (!uses(file, helper)) continue;
			if (file.endsWith('.e2e.ts')) specs.add(file);
			else if (!seen.has(file)) {
				seen.add(file);
				todo.push(file);
			}
		}
	}
	return [...specs].sort();
}

/**
 * The agent operations a change to the stand-in agent touches: the names on the changed lines and
 * the `case` each changed line stands under. `changedLines` are line numbers of the new text.
 */
export function standInOps(text, changedLines) {
	const lines = text.split('\n');
	const ops = new Set();
	for (const n of changedLines) {
		for (const m of (lines[n - 1] ?? '').matchAll(/'([a-z][A-Za-z]*\.[A-Za-z.]+)'/g)) ops.add(m[1]);
		for (let i = n - 1; i >= 0; i--) {
			const m = /^\s*case '([^']+)':/.exec(lines[i] ?? '');
			if (m) {
				ops.add(m[1]);
				break;
			}
			if (/^(export )?(async )?function /.test(lines[i] ?? '')) break;
		}
	}
	return [...ops].sort();
}

/** Line numbers of the new text that a diff with no context lines names. */
export function changedLines(diff) {
	const out = [];
	for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
		const start = Number(m[1]);
		const count = m[2] === undefined ? 1 : Number(m[2]);
		// a hunk that only removes lines names the line before the gap
		for (let i = 0; i < Math.max(count, 1); i++) out.push(start + i);
	}
	return out;
}

/** The server's hooks and the layout loads: reached from a module they load, only these tests stand for the boot. */
const HOOKS = /^src\/(hooks(\.server)?\.ts|routes\/(\(app\)\/)?\+layout\.server\.ts)$/;
export const BOOT_SPECS = ['auth', 'panel'];
export const HOME_SPECS = ['panel', 'layout', 'header-standard'];

/** Parts opened over every page through a dynamic import: the tests of the window, not all. */
export const WINDOWS = {
	'src/lib/components/files/': ['files', 'menu', 'apps'],
	'src/lib/components/terminal/': ['terminal', 'menu'],
	'src/lib/components/search/': ['menu'],
	'src/lib/tool-windows.svelte.ts': ['files', 'terminal', 'menu'],
	'src/lib/components/app/ToolWindows.svelte': ['files', 'terminal', 'menu']
};

const isWindow = (f) => Object.keys(WINDOWS).some((prefix) => f.startsWith(prefix));

const SRC_EXT = /\.(ts|js|svelte)$/;

function walk(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name === 'paraglide' || name.startsWith('.')) continue;
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walk(p, out);
		else if (SRC_EXT.test(name)) out.push(relative(ROOT, p));
	}
	return out;
}

/** The file an import specifier names, or null for packages and SvelteKit modules. */
export function resolveImport(from, spec, exists = existsSync) {
	let base;
	if (spec.startsWith('#lib/') || spec.startsWith('$lib/')) base = join('src/lib', spec.slice(5));
	else if (spec.startsWith('.')) base = normalize(join(dirname(from), spec));
	else return null;
	const stem = base.replace(/\.js$/, '');
	for (const c of [base, `${stem}.ts`, `${stem}.svelte.ts`, `${stem}.js`, `${base}/index.ts`])
		if (exists(c) && SRC_EXT.test(c)) return c;
	return null;
}

const IMPORT_RE =
	/(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const API_RE = /['"`](\/api\/[a-z0-9/_-]+)/g;

/** The route of a file under src/routes: groups dropped, e.g. `/apps/[id]`; null elsewhere. */
export function routeOf(file) {
	const m = /^src\/routes\/(.*?)\/?(\+[a-z.]+\.(ts|svelte)|[A-Za-z][\w-]*\.(svelte|ts))$/.exec(
		file
	);
	if (!m) return null;
	const parts = m[1].split('/').filter((p) => p && !/^\(.*\)$/.test(p));
	return `/${parts.join('/')}`;
}

/** The part of the panel a route belongs to: its first segment, `api/<name>` for the API. */
export const sectionOf = (route) => {
	const [a = '', b = ''] = route.slice(1).split('/');
	return a === 'api' ? `api/${b}` : a;
};

/** Who imports each file (and who calls each API route), for every source file. */
export function importers(files, read = (f) => readFileSync(f, 'utf8')) {
	const by = new Map();
	const add = (target, from) => {
		if (!by.has(target)) by.set(target, new Set());
		by.get(target).add(from);
	};
	const apiRoutes = files.filter((f) => /^src\/routes\/api\/.*\+server\.ts$/.test(f));
	for (const f of files) {
		const text = read(f);
		for (const m of text.matchAll(IMPORT_RE)) {
			const target = resolveImport(f, m[1] ?? m[2]);
			if (target) add(target, f);
		}
		// a page that fetches an API route depends on it as on an import
		for (const m of text.matchAll(API_RE))
			for (const r of apiRoutes) if (m[1].startsWith(routeOf(r)) && r !== f) add(r, f);
	}
	return by;
}

/** Server-side code: what it changes reaches pages as data, never as markup. */
export const isServer = (f) =>
	/^(agent\/|src\/lib\/server\/|src\/hooks\.server\.ts$)|\+(server|page\.server|layout\.server)\.ts$/.test(
		f
	);

/** Sections whose pages a file reaches through its importers; `full` when a shared layout does. */
export function reach(changed, by) {
	const seen = new Set();
	const sections = new Set();
	let full = false;
	// each step remembers whether it began in server code
	const todo = changed.map((f) => [f, isServer(f)]);
	while (todo.length) {
		const [f, server] = todo.pop();
		const key = `${server}:${f}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const direct = changed.includes(f);
		// the hooks and the layout loads run for every page: reached from a module they load, the
		// boot and sign-in tests stand for them; so does the shell when only its data changed
		if (!direct && (HOOKS.test(f) || (server && FULL.some((re) => re.test(f))))) {
			for (const s of BOOT_SPECS) sections.add(`spec:${s}`);
			continue;
		}
		if (FULL.some((re) => re.test(f))) {
			full = true;
			continue;
		}
		const route = routeOf(f);
		if (route !== null && !/\/\+layout/.test(f)) sections.add(sectionOf(route));
		const win = Object.entries(WINDOWS).find(([prefix]) => f.startsWith(prefix));
		if (win) for (const s of win[1]) sections.add(`spec:${s}`);
		for (const up of by.get(f) ?? []) {
			// a window reaches every page only through the layout's dynamic import: its own tests
			// stand for that path; the pages that embed it statically are followed as usual
			if (win && (FULL.some((re) => re.test(up)) || isWindow(up))) continue;
			todo.push([up, server]);
		}
	}
	return { full, sections };
}

/** The sections a browser test opens: the paths it writes, e.g. '/docker?tab=images' → docker. */
export function specSections(text) {
	const out = new Set();
	for (const m of text.matchAll(/['"`]\/(api\/[a-z0-9-]+|[a-z][a-z0-9-]*)?(?=[/?'"`$]|$)/g))
		if (m[1]) out.add(m[1]);
	return out;
}

/** Message keys whose text differs between two versions of a messages file. */
export function changedKeys(before, after) {
	const a = JSON.parse(before || '{}');
	const b = JSON.parse(after || '{}');
	return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);
}

function git(args) {
	return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function changedFiles(base) {
	const tracked = git(['diff', '--name-only', base]).split('\n');
	const untracked = git(['ls-files', '--others', '--exclude-standard']).split('\n');
	return [...new Set([...tracked, ...untracked])].filter(Boolean);
}

/** What a release bump changes in the package files: the version, nothing that runs. */
export function withoutVersion(file, text) {
	if (!text) return '';
	const j = JSON.parse(text);
	delete j.version;
	if (file === 'package-lock.json' && j.packages?.['']) delete j.packages[''].version;
	return JSON.stringify(j);
}

/** A package file whose only change is the version (a release bump): no reason to run everything. */
function onlyVersion(base, f) {
	if (!/^package(-lock)?\.json$/.test(f) || !existsSync(f)) return false;
	let before;
	try {
		before = git(['show', `${base}:${f}`]);
	} catch {
		return false;
	}
	return withoutVersion(f, before) === withoutVersion(f, readFileSync(f, 'utf8'));
}

/**
 * What the tests in scripts/ are about: the scripts, the server around the panel, the installer and
 * its units. A change of these chose no test at all, and the local gate was green over it.
 */
export const BY_SCRIPTS = /^(scripts|server|install)\/|^install\.sh$|^\.github\//;
/** Nothing here runs these: they need a server, Docker or Go. CI does. */
export const ELSEWHERE = /^(e2e-real|e2e-live|caddy)\//;

export function plan(base, only) {
	const changed = only ?? changedFiles(base);
	const files = [...walk('src'), ...walk('agent/src')];
	const sources = changed.filter(
		(f) => SRC_EXT.test(f) && existsSync(f) && !/^e2e(-\w+)?\//.test(f)
	);
	// the stand-in agent changed: the code that asks the agent for the operations it changed
	const ops = changed
		.filter((f) => STAND_IN.test(f) && existsSync(f))
		.flatMap((f) => {
			let diff = '';
			try {
				diff = git(['diff', '-U0', base, '--', f]);
			} catch {
				/* a new file */
			}
			return standInOps(readFileSync(f, 'utf8'), changedLines(diff));
		});
	if (ops.length) {
		const re = new RegExp(`['"\`](${[...new Set(ops)].map(escape).join('|')})['"\`]`);
		for (const f of files)
			if (!/\.(spec|test)\.ts$/.test(f) && re.test(readFileSync(f, 'utf8'))) sources.push(f);
	}
	// a message changed: the files that show it changed
	const keys = changed
		.filter((f) => /^messages\/[a-z]+\.json$/.test(f))
		.flatMap((f) => {
			let before = '';
			try {
				before = git(['show', `${base}:${f}`]);
			} catch {
				/* a new file */
			}
			return changedKeys(before, existsSync(f) ? readFileSync(f, 'utf8') : '');
		});
	if (keys.length) {
		const re = new RegExp(`\\bm\\.(${[...new Set(keys)].join('|')})\\b`);
		for (const f of files) if (re.test(readFileSync(f, 'utf8'))) sources.push(f);
	}
	const { full: fromGraph, sections } = reach(
		[...sources, ...changed.filter((f) => FULL.some((re) => re.test(f)) && !onlyVersion(base, f))],
		importers(files)
	);
	const specs = readdirSync('e2e').filter((f) => f.endsWith('.e2e.ts'));
	const picked = new Set(changed.filter((f) => /^e2e\/.*\.e2e\.ts$/.test(f) && existsSync(f)));
	// a helper changed: the tests that use it. One that nearly every test uses (signing in, the
	// fixtures) is a whole-panel change, with the tests of signing in standing for it here
	const usingHelper = helperSpecs(
		changed.filter((f) => existsSync(f)),
		Object.fromEntries(
			readdirSync('e2e')
				.filter((f) => f.endsWith('.ts'))
				.map((f) => [`e2e/${f}`, readFileSync(join('e2e', f), 'utf8')])
		)
	).filter((f) => !SWEEP.test(f));
	const everyTest = usingHelper.length > specs.length / 2;
	if (everyTest) for (const s of BOOT_SPECS) picked.add(`e2e/${s}.e2e.ts`);
	else for (const f of usingHelper) picked.add(f);
	const pageSections = [...sections].filter((s) => !s.startsWith('spec:'));
	for (const spec of specs) {
		const name = spec.replace(/\.e2e\.ts$/, '');
		if (SWEEP.test(spec)) continue;
		if (sections.has(`spec:${name}`)) picked.add(`e2e/${spec}`);
		const opens = specSections(readFileSync(join('e2e', spec), 'utf8'));
		// most tests start at '/'; the home page itself is the business of these
		if (HOME_SPECS.includes(name)) opens.add('');
		if (pageSections.some((s) => opens.has(s))) picked.add(`e2e/${spec}`);
	}
	// the sweep, for the routes of the changed sections only; its whole-panel tests when markup or
	// texts changed (layout shift, the English panel) or a sign-in page did
	const sweepRoutes = Object.keys(sweepPages()).filter((r) => pageSections.includes(sectionOf(r)));
	const signIn = readdirSync('src/routes/(auth)');
	const sweepAll = [];
	if (sweepRoutes.length || changed.some((f) => /^src\/routes\/.*\+page\.svelte$/.test(f)))
		sweepAll.push('every page of the panel is in the sweep');
	if (sweepRoutes.length && changed.some((f) => f.endsWith('.svelte')))
		sweepAll.push('no page moves its content while it loads');
	if (sweepRoutes.length && changed.some((f) => /\.svelte$|^messages\//.test(f)))
		sweepAll.push('the English panel has no Turkish text');
	if (pageSections.some((s) => signIn.includes(s)))
		sweepAll.push('the sign-in pages are accessible');
	// code the browser loads changed: what a page may load is measured (a minute; two pages stood at
	// their limit and 1.62.4 found out in CI)
	if (changed.some(isClient)) for (const s of BUDGET_SPECS) picked.add(s);
	const full = fromGraph || everyTest;
	// a whole-panel change: every browser test is CI's. Here run the tests that were changed
	// themselves, the ones of signing in, the budget, and the tests of the parts whose own pages
	// changed; not every part the change reaches through shared code, which is nearly all of them
	const own = new Set(
		changed
			.map((f) => (/\/\+layout/.test(f) ? null : routeOf(f)))
			.filter((r) => r !== null)
			.map(sectionOf)
	);
	const local = new Set(changed.filter((f) => /^e2e\/.*\.e2e\.ts$/.test(f) && existsSync(f)));
	for (const s of BOOT_SPECS) local.add(`e2e/${s}.e2e.ts`);
	for (const s of BUDGET_SPECS) if (picked.has(s)) local.add(s);
	if (!everyTest) for (const f of usingHelper) local.add(f);
	for (const spec of specs) {
		if (SWEEP.test(spec)) continue;
		const opens = specSections(readFileSync(join('e2e', spec), 'utf8'));
		if ([...own].some((s) => opens.has(s))) local.add(`e2e/${spec}`);
	}
	return {
		base,
		changed,
		full,
		e2e: full ? 'all' : [...picked].sort(),
		sweep: full ? 'all' : sweepRoutes,
		sweepAll: full ? [] : sweepAll,
		// what a whole-panel change still runs here, while CI runs everything: the tests of the
		// parts that changed themselves and of signing in (decision 2026-12-24)
		local: {
			e2e: [...local].sort(),
			sweep: sweepRoutes.filter((r) => own.has(sectionOf(r))),
			sweepAll: []
		},
		unit: [...new Set(sources)],
		scripts: changed.some((f) => BY_SCRIPTS.test(f)),
		elsewhere: changed.filter((f) => ELSEWHERE.test(f))
	};
}

/** The routes of the sweep (e2e/pages.ts: `'/route': 'address'`). */
/** The sweep of every page, in three files: its tests are picked by page, not by file. */
const SWEEP = /(^|\/)sweep(-\w+)?\.e2e\.ts$/;
function sweepPages() {
	const text = readFileSync('e2e/pages.ts', 'utf8');
	const out = {};
	for (const m of text.matchAll(/^\s*'(\/[^']*)':/gm)) out[m[1]] = true;
	return out;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * The `--grep` for the sweep tests to run. Playwright matches it against the whole title, file name
 * and project included, so a title is found after a space, never at the start of the line.
 */
export function sweepGrep(routes, tests) {
	const names = [...routes.map((r) => `${escape(r)} is accessible`), ...tests.map(escape)];
	return `(?:^|\\s)(?:${names.join('|')})`;
}

function run(cmd, args, env = {}) {
	console.log(`\n$ ${cmd} ${args.join(' ')}`);
	const r = spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } });
	return r.status === 0;
}

function main() {
	const argv = process.argv.slice(2);
	const base = argv.includes('--base') ? argv[argv.indexOf('--base') + 1] : 'HEAD';
	const only = argv.includes('--files') ? argv[argv.indexOf('--files') + 1].split(',') : undefined;
	const p = plan(base, only);
	if (argv.includes('--json') || !argv.includes('--run')) {
		console.log(JSON.stringify({ ...p, changed: p.changed.length }, null, 2));
		if (!argv.includes('--run')) return;
	}
	let ok = true;
	if (!argv.includes('--e2e-only')) {
		if (p.unit.length) ok = run('npx', ['vitest', 'related', '--run', ...p.unit]) && ok;
		if (p.scripts)
			ok =
				run('node', [
					'--test',
					...readdirSync('scripts')
						.filter((f) => f.endsWith('.test.mjs'))
						.map((f) => `scripts/${f}`)
				]) && ok;
	}
	// the release gate: a whole-panel change is left to CI, which runs every browser test anyway
	const skipFull = p.e2e === 'all' && argv.includes('--skip-full');
	if (skipFull)
		console.log('\na whole-panel change: every browser test is left to CI, these run here');
	if (p.e2e === 'all' && !skipFull) ok = run('npx', ['playwright', 'test']) && ok;
	else {
		const { e2e, sweep, sweepAll } = skipFull ? p.local : p;
		if (e2e.length) ok = run('npx', ['playwright', 'test', ...e2e]) && ok;
		if (sweep.length || sweepAll.length) {
			const grep = sweepGrep(sweep, sweepAll);
			ok = run('npx', ['playwright', 'test', 'e2e/sweep', '--grep', grep]) && ok;
		}
		if (!e2e.length && !sweep.length && !sweepAll.length)
			console.log('\nno browser test is affected');
	}
	if (p.elsewhere.length) console.log(`\nonly CI tests these: ${p.elsewhere.join(', ')}`);
	process.exit(ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
