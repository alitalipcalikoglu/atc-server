// The rules that need all files at once: who loads whom, what nothing uses, what is too long.
import { dirname, join } from 'node:path';
import { FAKE_BRANCHES } from '../fake-branches.mjs';
import { FOLDER_PAIRS } from '../folder-pairs.mjs';
import { LONG_FILES, LONG_LIMIT } from '../long-files.mjs';
import { norm, isExempt, isComment, allowed, withoutComments } from './text.mjs';

// partial-agent: a real test that runs the agent's operations loads all of them. One that named the
// files it needed lost an operation when a file was parted, and only the long run in CI said so.
const PARTIAL_AGENT = /^\s*(?:await )?import[ (]'[./]*\/agent\/src\/ops\/(?!all\.)[\w-]+\.[jt]s'/;

export function checkWholeAgent(path, text) {
	if (!norm(path).startsWith('e2e-real/')) return [];
	return text.split(/\r?\n/).flatMap((line, i) =>
		PARTIAL_AGENT.test(line)
			? [
					{
						path,
						line: i + 1,
						rule: 'partial-agent',
						message: "a few of the agent's operations; import ../agent/src/ops/all.js"
					}
				]
			: []
	);
}

// test-twin: a helper written out in two files of the browser tests belongs to e2e/fixtures.ts: sixteen
// files had their own `project` and `expectNoOverflow`.
const TEST_HELPER =
	/^(?:async )?(?:function (\w+)\([\s\S]*?\n}|const (\w+) = (?:async )?\([^\n]*=>[\s\S]*?;)$/gm;

export function checkTestTwins(files) {
	const seen = new Map();
	const out = [];
	for (const [path, text] of files) {
		if (!/^e2e\/[^/]+\.ts$/.test(path)) continue;
		const plain = text.replaceAll(/^export /gm, '');
		for (const m of plain.matchAll(TEST_HELPER)) {
			const name = m[1] ?? m[2];
			const body = m[0].replaceAll(/\s+/g, ' ');
			const first = seen.get(body);
			if (!first) seen.set(body, path);
			else if (first !== path)
				out.push({
					path,
					line: plain.slice(0, m.index).split('\n').length,
					rule: 'test-twin',
					message: `${name} is written out in ${first} too; share it through e2e/fixtures.ts`
				});
		}
	}
	return out;
}

// long-file: a file grows past the limit only with a reason beside it (scripts/long-files.mjs): five of
// them had passed a thousand lines without anybody deciding it.
export function checkLongFiles(files, reasons = LONG_FILES, limit = LONG_LIMIT) {
	const out = [];
	const add = (path, message) => out.push({ path, line: 1, rule: 'long-file', message });
	for (const [path, text] of files) {
		if (/\.(test|spec|e2e)\.(ts|mjs)$|^e2e|\.html$/.test(path)) continue;
		const lines = text.split('\n').length - 1;
		if (lines > limit && !reasons[path])
			add(path, `${lines} lines; part it by topic, or say in scripts/long-files.mjs why it is one`);
		// past twice that a sentence is not enough: the entry names how long it may get
		const most = Array.isArray(reasons[path]) ? reasons[path][0] : limit * 1.6;
		if (reasons[path] && lines > most)
			add(path, `${lines} lines, ${most} allowed; part it by topic`);
		if (lines <= limit && reasons[path])
			add(path, 'no longer long; take its line out of scripts/long-files.mjs');
	}
	for (const path of Object.keys(reasons))
		if (!files.has(path)) add(path, 'not there; take its line out of scripts/long-files.mjs');
	return out;
}

// guard-table: every guard is in the table of docs/DEVELOPMENT.md with its file, and none that is gone:
// there were six mechanisms, and nothing said which guards what.
export function checkGuardTable(files, doc) {
	const out = [];
	const rows = doc.split('\n').filter((l) => l.startsWith('| '));
	const add = (path, message) => out.push({ path, line: 1, rule: 'guard-table', message });
	const at = 'src/lib/server/';
	for (const [path, text] of files) {
		if (!path.startsWith(at) || !/\.ts$/.test(path) || /\.spec\.ts$|-testing\.ts$/.test(path))
			continue;
		if (!/[=?] (oneAtATime|keyedTurns)\(\)/.test(text)) continue;
		if (!rows.some((l) => l.includes(`\`${path.slice(at.length)}\``)))
			add(path, 'a guard that is not in the table of docs/DEVELOPMENT.md');
	}
	for (const [, name, file] of rows
		.join('\n')
		.matchAll(/`(\w+)`[^|`]*(?:`\w+`[^|`]*)*\(`([\w/.-]+)`\)/g))
		if (!files.get(at + file)?.includes(name))
			add('docs/DEVELOPMENT.md', `${name} is not in ${file} any more`);
	return out;
}

// process-turn: a process is started, stopped or removed through `changeProcess`, which asks for the turn
// of its app: four releases in a row had one more place that did not.
const TURN_OPS = /^\t'(pm2\.\w+)': 'turn'/gm;
export function checkPm2Turns(files) {
	const table = files.get('src/lib/server/apps/app-turn.ts');
	if (table === undefined) return [];
	const ops = [...table.matchAll(TURN_OPS)].map((m) => m[1].replace('.', '\\.'));
	if (ops.length === 0)
		return [
			{
				path: 'src/lib/server/apps/app-turn.ts',
				line: 1,
				rule: 'process-turn',
				message: 'no operation of PM2_OPS needs a turn: the rule lost its list'
			}
		];
	const direct = new RegExp(`\\bcall\\(\\s*'(?:${ops.join('|')})'`, 'g');
	return [...files].flatMap(([path, text]) =>
		!/^src\/.*\.(ts|svelte)$/.test(path) || /\.(spec|test)\.ts$|-testing\.ts$/.test(path)
			? []
			: [...text.matchAll(direct)].map((m) => ({
					path,
					line: text.slice(0, m.index).split('\n').length,
					rule: 'process-turn',
					message: 'a process is changed without the turn of its app; use changeProcess'
				}))
	);
}

// fake-branch: the panel's code does not ask whether a browser test runs it: a branch for the tests is
// code no test runs. 60 files had 150 of them. What has to stay is counted
// in scripts/fake-branches.mjs, and the count only goes down.
export function checkFakeBranches(files, allowed = FAKE_BRANCHES) {
	const out = [];
	const add = (path, message) => out.push({ path, line: 1, rule: 'fake-branch', message });
	for (const [path, text] of files) {
		if (!/^src\/.*\.(ts|svelte)$/.test(path) || /\.spec\.ts$|server\/fake\.ts$/.test(path))
			continue;
		const code = text.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '');
		const n = [...code.matchAll(/\bfake\(\)/g)].length;
		const may = allowed[path]?.[0] ?? 0;
		if (n > may)
			add(
				path,
				`${n} branches for the browser tests, ${may} allowed; call the agent and let a stand-in answer (agent/stand-ins.ts)`
			);
		if (n < may) add(path, `${n} branches are left; lower the figure in scripts/fake-branches.mjs`);
	}
	for (const path of Object.keys(allowed))
		if (!files.has(path)) add(path, 'not there; take its line out of scripts/fake-branches.mjs');
	return out;
}

// fake-import: a stand-in of the browser tests is loaded where it is used (`await import`). Named at
// the top of a module, 24 KB of a made-up Docker were read into every panel at its start.
const FAKE_IMPORT =
	/^import (?!type\b)(?:[^;'"]*? from )?['"][^'"]*\/(?:[\w-]+-fake|fake-[\w-]+|(?:dns|vpn)\/fake)\.js['"]/gm;
export function checkFakeImports(path, text) {
	const p = norm(path);
	if (!/^src\/.*\.(ts|svelte)$/.test(p) || /\.spec\.ts$|-testing\.ts$|fake[\w-]*\.ts$/.test(p))
		return [];
	const lines = text.split(/\r?\n/);
	return [...text.matchAll(FAKE_IMPORT)]
		.map((m) => text.slice(0, m.index).split('\n').length)
		.filter((line) => !allowed(lines, line - 1, 'fake-import'))
		.map((line) => ({
			path,
			line,
			rule: 'fake-import',
			message:
				'a stand-in of the browser tests, loaded in production too; import() it where it is used'
		}));
}

const ROUTE_FILE = /(^|\/)(\+[\w.-]+|hooks[\w.]*|index)\.(ts|js|svelte)$/;

export const TEST_FILE = /\.(spec|test|perf)\.ts$/;

/**
 * unused: an export, a component or a message key that nothing names, tests included. `files` maps
 * each file of the project to its text; a name counts as used wherever it stands, so what is
 * reported is dead for certain. Allowed with `dup-check: allow unused` above it.
 */
export function checkUnused(files, messages = '') {
	const holders = new Map();
	for (const [path, text] of files)
		for (const w of new Set(text.match(/[A-Za-z_$][\w$]*/g))) {
			const known = holders.get(w);
			if (known) known.push(path);
			else holders.set(w, [path]);
		}
	const out = [];
	const report = (path, line, what) =>
		out.push({ path, line, rule: 'unused', message: `${what} is used nowhere; remove it` });
	for (const [path, text] of files) {
		if (!/^(src|agent\/src)\//.test(path) || isExempt(path) || TEST_FILE.test(path)) continue;
		if (ROUTE_FILE.test(path)) continue;
		if (path.endsWith('.svelte')) {
			const name = path.split('/').at(-1);
			if (![...files].some(([p, t]) => p !== path && t.includes(name))) report(path, 1, name);
			continue;
		}
		const lines = text.split('\n');
		const code = withoutComments(text);
		lines.forEach((line, i) => {
			const name =
				/^export (?:async )?(?:function\*?|const|let|class) ([\w$]+)/.exec(line)?.[1] ?? null;
			if (name === null || holders.get(name).some((p) => p !== path)) return;
			if (code.split(/[^\w$]+/).filter((w) => w === name).length > 1) return;
			if (!allowed(lines, i, 'unused')) report(path, i + 1, name);
		});
	}
	messages.split('\n').forEach((line, i) => {
		const key = /^\t"([^"$]+)":/.exec(line)?.[1];
		if (key && !holders.has(key)) report('messages/tr.json', i + 1, `message ${key}`);
	});
	return out;
}

/** undeclared-package: what the source imports stands in package.json, not only in a dependency's. */
export function checkPackages(files, packageJson) {
	const pkg = JSON.parse(packageJson);
	const known = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }));
	const out = [];
	for (const [path, text] of files) {
		if (!/^(src|agent\/src|server)\//.test(path) || path.includes('/paraglide/')) continue;
		const lines = text.split('\n');
		for (const m of text.matchAll(/(?:^import [^'"]*|\bfrom |\bimport\()['"]([^'"]+)['"]/gm)) {
			if (/^[.#$/]|^node:|[:${]/.test(m[1])) continue;
			const name = m[1]
				.split('/')
				.slice(0, m[1].startsWith('@') ? 2 : 1)
				.join('/');
			if (known.has(name)) continue;
			const line = text.slice(0, m.index).split('\n').length;
			if (isComment(lines[line - 1].trim())) continue;
			out.push({
				path,
				line,
				rule: 'undeclared-package',
				message: `${name} is imported but not declared in package.json`
			});
		}
	}
	return out;
}

/** What a file of the panel or the agent loads of the others (types are gone when it runs). */
function loadsOf(path, text, files) {
	const out = [];
	const code = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
	for (const x of code.matchAll(
		/^(?:import|export)\s+(?!type\b)([^'";=()]*?)\bfrom\s*'([^']+)'/gm
	)) {
		const named = /^\s*\{([^}]*)\}\s*$/.exec(x[1]);
		const names = named?.[1]
			.split(',')
			.map((n) => n.trim())
			.filter(Boolean);
		if (names?.length && names.every((n) => n.startsWith('type '))) continue;
		const from = x[2];
		const target = from.startsWith('#lib/')
			? `src/lib/${from.slice(5)}`
			: from.startsWith('.')
				? norm(join(dirname(path), from))
				: null;
		const file = target && [target, target.replace(/\.js$/, '.ts')].find((t) => files.has(t));
		if (file) out.push({ file, line: code.slice(0, x.index).split('\n').length });
	}
	return out;
}

// folder-pair: two topic folders that load each other can only be changed together. There were 42 such
// pairs before anybody counted; a new one is a decision, and the figure only goes down.
export function checkFolderPairs(files, allowed = FOLDER_PAIRS) {
	const folder = (p) => /^src\/lib\/server\/([^/]+)\//.exec(p)?.[1];
	const ways = new Set();
	for (const [path, text] of files) {
		const from = folder(path);
		if (!from || !path.endsWith('.ts') || TEST_FILE.test(path) || /-(fake|testing)\.ts$/.test(path))
			continue;
		for (const l of loadsOf(path, text, files)) {
			const to = folder(l.file);
			if (to && to !== from) ways.add(`${from} ${to}`);
		}
	}
	const pairs = [...ways]
		.map((w) => w.split(' '))
		.filter(([a, b]) => a < b && ways.has(`${b} ${a}`))
		.map(([a, b]) => `${a} ${b}`);
	const out = [];
	const add = (message) =>
		out.push({ path: 'scripts/folder-pairs.mjs', line: 1, rule: 'folder-pair', message });
	for (const p of pairs)
		if (!allowed.includes(p))
			add(`${p.replace(' ', ' and ')} load each other now; let one of them take a hook or a value`);
	for (const p of allowed) if (!pairs.includes(p)) add(`${p} is no pair any more; take it out`);
	return out;
}

/**
 * import-cycle: modules that load each other, over however many others, cannot be tested, moved or
 * read alone, and a constant one of them makes of another while it loads is undefined (before: two knots of 13 and 16 modules). What both need goes to a file of its own; who has to
 * hear of a change is told through a hook. Named once for each knot.
 *
 * agent-imports: the agent takes from the panel only what is in `src/lib/shared`.
 *
 * server-imports: `src/lib/*.ts` is read by the server and by the pages, so what the server loads of
 * it, over however many files, holds no state of a page (`*.svelte.ts`) and no component: such state
 * is one for all requests there. What a page asks of the panel goes to a
 * file only pages load. `datetime-prefs` is the server's setting, filled there on purpose.
 *
 * folder-direction: `db`, `agent` and `platform` are under every topic, so they load none of them:
 * what all use does not hang on one. They may raise an alert and ask who
 * is signed in. The made-up answers of the browser tests are listed beside the client by name.
 */
const LOWER = /^src\/lib\/server\/(?:db|agent|platform)\//;
const LOWER_MAY =
	/^src\/lib\/server\/(?:(?:db|agent|platform|auth)\/|notify\/(?:events|text)\.ts$|[^/]+$)/;
export function checkLoads(files) {
	const out = [];
	const own = [...files.keys()].filter(
		(p) =>
			/^(src\/(lib|routes)|agent\/src)\/.*\.ts$/.test(p) && !/\.(spec|test|perf|d)\.ts$/.test(p)
	);
	const loads = new Map(own.map((p) => [p, loadsOf(p, files.get(p), files)]));
	for (const [path, list] of loads)
		if (path.startsWith('agent/'))
			for (const l of list)
				if (l.file.startsWith('src/') && !l.file.startsWith('src/lib/shared/'))
					out.push({
						path,
						line: l.line,
						rule: 'agent-imports',
						message: `the agent loads ${l.file}: only src/lib/shared is for both`
					});
	for (const [path, list] of loads)
		if (LOWER.test(path))
			for (const l of list)
				if (l.file.startsWith('src/lib/server/') && !LOWER_MAY.test(l.file))
					out.push({
						path,
						line: l.line,
						rule: 'folder-direction',
						message: `loads ${l.file}: db, agent and platform load no topic folder`
					});
	const ofPages = (p) => /\.svelte(\.ts)?$/.test(p) && p !== 'src/lib/datetime-prefs.svelte.ts';
	for (const path of own) {
		if (!/^src\/lib\/server\/|\/\+(page|layout)\.server\.ts$|\/\+server\.ts$/.test(path)) continue;
		const seen = new Set();
		const reach = (p, first, way) => {
			for (const l of loads.get(p) ?? []) {
				const line = first ?? l.line;
				// what another server file loads is said there
				if (l.file.startsWith('src/lib/server/') || seen.has(l.file)) continue;
				seen.add(l.file);
				if (ofPages(l.file))
					out.push({
						path,
						line,
						rule: 'server-imports',
						message: `the server loads state of a page: ${[...way, l.file].join(' > ')}`
					});
				else reach(l.file, line, [...way, l.file]);
			}
		};
		reach(path, null, []);
	}
	const state = new Map();
	const way = [];
	const visit = (p) => {
		state.set(p, 'open');
		way.push(p);
		for (const l of loads.get(p) ?? []) {
			const at = state.get(l.file);
			if (at === 'open')
				out.push({
					path: p,
					line: l.line,
					rule: 'import-cycle',
					message: [...way.slice(way.indexOf(l.file)), l.file].join(' > ')
				});
			else if (!at && loads.has(l.file)) visit(l.file);
		}
		way.pop();
		state.set(p, 'done');
	};
	for (const p of own) if (!state.has(p)) visit(p);
	return out;
}
