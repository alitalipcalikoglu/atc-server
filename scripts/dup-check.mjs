// The project's own lint: components, server and agent code, texts, documents and the project as a
// whole. The rules are in scripts/lint/ (list: rules.mjs), explained in docs/DEVELOPMENT.md; this
// file reads the tree and hands each file to them. An exception is written above the line:
// `dup-check: allow <rule>` with its reason.
// Zero dependencies. Usage: node scripts/dup-check.mjs [rootDir]
// Exit 1 and one line per finding: path:line: rule: message
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	checkFakeBranches,
	checkFakeImports,
	checkFolderPairs,
	checkLoads,
	checkGuardTable,
	checkLongFiles,
	checkPm2Turns,
	checkPackages,
	checkTestTwins,
	checkUnused,
	checkWholeAgent
} from './lint/project.mjs';
import { checkSource } from './lint/lines.mjs';
import { AGENT_CHECKS, RULES, SOURCE_CHECKS } from './lint/rules.mjs';
import { isExempt, norm } from './lint/text.mjs';
import { checkGlossary, checkGlossaryDoc, checkMenuDots, checkMessageKeys } from './lint/words.mjs';

function walk(rootDir, dir, files) {
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const e of entries) {
		const full = join(dir, e.name);
		if (e.isDirectory()) {
			if (!isExempt(relative(rootDir, full) + '/')) walk(rootDir, full, files);
		} else if (e.isFile() && /\.(svelte|ts|js)$/.test(e.name)) {
			files.push(full);
		}
	}
}

/** The checks that need the whole project at once. */
function checkProject(rootDir) {
	const manifest = join(rootDir, 'package.json');
	// a tree without one (the self-test fixtures) is no project
	if (!existsSync(manifest)) return [];
	const files = new Map();
	for (const dir of [
		'src',
		'agent',
		'server',
		'e2e',
		'e2e-real',
		'e2e-live',
		'scripts',
		'install'
	]) {
		const found = [];
		walkAll(join(rootDir, dir), found);
		for (const abs of found) files.set(norm(relative(rootDir, abs)), readFileSync(abs, 'utf8'));
	}
	const turkish = join(rootDir, 'messages/tr.json');
	const messages = existsSync(turkish) ? readFileSync(turkish, 'utf8') : '';
	return [
		...checkUnused(files, messages),
		...checkMenuDots(files, messages),
		...checkPackages(files, readFileSync(manifest, 'utf8')),
		...checkLoads(files),
		...checkFolderPairs(files),
		...checkTestTwins(files),
		...checkPm2Turns(files),
		...(existsSync(join(rootDir, 'docs/DEVELOPMENT.md'))
			? checkGuardTable(files, readFileSync(join(rootDir, 'docs/DEVELOPMENT.md'), 'utf8'))
			: []),
		...[...files].flatMap(([rel, text]) => checkWholeAgent(rel, text)),
		...checkFakeBranches(files),
		...[...files].flatMap(([rel, text]) => checkFakeImports(rel, text)),
		...checkLongFiles(new Map([...files, ...shellFiles(rootDir)]))
	];
}

function shellFiles(rootDir) {
	const inside = existsSync(join(rootDir, 'install')) ? readdirSync(join(rootDir, 'install')) : [];
	return ['install.sh', ...inside.filter((n) => n.endsWith('.sh')).map((n) => `install/${n}`)]
		.filter((rel) => existsSync(join(rootDir, rel)))
		.map((rel) => [rel, readFileSync(join(rootDir, rel), 'utf8')]);
}

function walkAll(dir, out) {
	if (!existsSync(dir)) return;
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (e.name === 'node_modules' || e.name === 'paraglide' || e.name.startsWith('.')) continue;
		if (e.isDirectory()) walkAll(join(dir, e.name), out);
		else if (/\.(ts|js|mjs|svelte|html)$/.test(e.name)) out.push(join(dir, e.name));
	}
}

export function run(rootDir) {
	const files = [];
	walk(rootDir, join(rootDir, 'src'), files);
	const out = [];
	for (const lang of ['tr', 'en']) {
		const rel = `messages/${lang}.json`;
		// a tree without messages (the self-test fixtures) has no keys to check
		if (existsSync(join(rootDir, rel)))
			out.push(...checkMessageKeys(rel, readFileSync(join(rootDir, rel), 'utf8')));
	}
	const glossary = join(rootDir, 'docs/GLOSSARY.md');
	const turkish = join(rootDir, 'messages/tr.json');
	if (existsSync(glossary) && existsSync(turkish))
		out.push(...checkGlossary(readFileSync(glossary, 'utf8'), readFileSync(turkish, 'utf8')));
	if (existsSync(glossary)) {
		const terms = readFileSync(glossary, 'utf8');
		const docs = readdirSync(join(rootDir, 'docs')).filter(
			(name) => name.endsWith('.md') && name !== 'GLOSSARY.md'
		);
		for (const rel of ['README.md', ...docs.sort().map((name) => `docs/${name}`)])
			if (existsSync(join(rootDir, rel)))
				out.push(...checkGlossaryDoc(terms, rel, readFileSync(join(rootDir, rel), 'utf8')));
	}
	const agentFiles = [];
	walk(rootDir, join(rootDir, 'agent/src'), agentFiles);
	for (const abs of agentFiles.sort()) {
		const rel = norm(relative(rootDir, abs));
		const text = readFileSync(abs, 'utf8');
		out.push(...AGENT_CHECKS.flatMap((check) => check(rel, text)));
	}
	for (const abs of files.sort()) {
		const rel = norm(relative(rootDir, abs));
		const text = readFileSync(abs, 'utf8');
		out.push(...SOURCE_CHECKS.flatMap((check) => check(rel, text)));
	}
	// the parts of the kit are not ours to shape, but what they say is
	const kit = [];
	walkAll(join(rootDir, 'src/lib/components/ui'), kit);
	for (const abs of kit.sort())
		out.push(...checkSource(norm(relative(rootDir, abs)), readFileSync(abs, 'utf8')));
	out.push(...checkProject(rootDir));
	const unknown = out.find((f) => !RULES.has(f.rule));
	if (unknown) throw new Error(`${unknown.rule} is not in RULES (scripts/lint/rules.mjs)`);
	return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const findings = run(process.argv[2] ?? process.cwd());
	for (const f of findings) console.log(`${f.path}:${f.line}: ${f.rule}: ${f.message}`);
	process.exitCode = findings.length ? 1 : 0;
}
