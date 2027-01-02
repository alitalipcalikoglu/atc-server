import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// review (whole-project analysis): every action writes to the audit log by calling for it itself,
// and nothing noticed one that did not. This reads the source: each form action and each writing
// endpoint must reach `audit(` through the functions it names, or be listed below with its reason.

// A name is the function it names in that file: its own definition, or the one of the module it is
// imported from. Matched by name alone, any function called `log` or `save` anywhere that wrote a
// line made every action calling another `log` or `save` count as covered.

type Unit = { file: string; names: Set<string>; audits: boolean };

/** `#lib/server/x.js` or `./x.js` as the source file it is, or null for a package. */
function moduleFile(from: string, spec: string): string | null {
	const path = spec.startsWith('#lib/')
		? join('src/lib', spec.slice(5))
		: spec.startsWith('$lib/')
			? join('src/lib', spec.slice(5))
			: spec.startsWith('.')
				? join(dirname(from), spec)
				: null;
	return path === null ? null : path.replace(/\.js$/, '.ts');
}

/** The ids (`file#action`) of the actions and writing endpoints that never reach `audit(`. */
export function uncovered(sources: Map<string, string>): { entries: number; missing: string[] } {
	const functions = new Map<string, Unit[]>();
	/** `file#local` → `file#name` of what an import or a re-export stands for. */
	const alias = new Map<string, string>();
	const entries: { id: string; unit: Unit }[] = [];

	function unitOf(file: string, node: ts.Node): Unit {
		const unit: Unit = { file, names: new Set(), audits: false };
		const visit = (n: ts.Node): void => {
			if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'audit')
				unit.audits = true;
			// what is called, and what is handed on by name (`save: saveRules`, `guard(save)`)
			if (ts.isCallExpression(n)) {
				for (const part of [n.expression, ...n.arguments])
					if (ts.isIdentifier(part)) unit.names.add(part.text);
			} else if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.initializer))
				unit.names.add(n.initializer.text);
			else if (ts.isShorthandPropertyAssignment(n)) unit.names.add(n.name.text);
			ts.forEachChild(n, visit);
		};
		visit(node);
		return unit;
	}

	for (const [file, text] of sources) {
		const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
		const keep = (name: string, node: ts.Node) => {
			const key = `${file}#${name}`;
			functions.set(key, [...(functions.get(key) ?? []), unitOf(file, node)]);
		};
		const route = file.startsWith('src/routes');
		for (const s of source.statements) {
			if (
				(ts.isImportDeclaration(s) || ts.isExportDeclaration(s)) &&
				s.moduleSpecifier &&
				ts.isStringLiteral(s.moduleSpecifier)
			) {
				const from = moduleFile(file, s.moduleSpecifier.text);
				const named = ts.isImportDeclaration(s) ? s.importClause?.namedBindings : s.exportClause;
				if (from && named && (ts.isNamedImports(named) || ts.isNamedExports(named)))
					for (const e of named.elements)
						alias.set(`${file}#${e.name.text}`, `${from}#${(e.propertyName ?? e.name).text}`);
				continue;
			}
			if (ts.isFunctionDeclaration(s) && s.name) keep(s.name.text, s);
			if (!ts.isVariableStatement(s)) continue;
			for (const d of s.declarationList.declarations) {
				if (!ts.isIdentifier(d.name) || !d.initializer) continue;
				const name = d.name.text;
				let value = d.initializer;
				while (ts.isSatisfiesExpression(value) || ts.isAsExpression(value))
					value = value.expression;
				if (route && /^(POST|PUT|PATCH|DELETE)$/.test(name))
					entries.push({ id: `${file}#${name}`, unit: unitOf(file, value) });
				else if (/^(actions|\w+Actions)$/.test(name) && ts.isObjectLiteralExpression(value)) {
					for (const p of value.properties)
						if (p.name && (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)))
							entries.push({ id: `${file}#${p.name.getText(source)}`, unit: unitOf(file, p) });
						else if (ts.isShorthandPropertyAssignment(p))
							entries.push({ id: `${file}#${p.name.text}`, unit: unitOf(file, p) });
				} else if (
					ts.isArrowFunction(value) ||
					ts.isFunctionExpression(value) ||
					ts.isCallExpression(value)
				)
					keep(name, value);
			}
		}
	}

	/** The definition a name stands for in a file, through imports and re-exports. */
	const resolve = (file: string, name: string): string => {
		let key = `${file}#${name}`;
		for (let hops = 0; hops < 8 && !functions.has(key); hops++) {
			const next = alias.get(key);
			if (!next) break;
			key = next;
		}
		return key;
	};
	const reaching = new Set<string>();
	const reaches = (u: Unit, self?: string) =>
		u.audits ||
		[...u.names].some((n) => {
			const key = resolve(u.file, n);
			return key !== self && reaching.has(key);
		});
	for (let grew = true; grew;) {
		grew = false;
		for (const [key, units] of functions) {
			if (reaching.has(key)) continue;
			if (units.some((u) => reaches(u, key))) {
				reaching.add(key);
				grew = true;
			}
		}
	}
	return {
		entries: entries.length,
		missing: entries.filter(({ unit }) => !reaches(unit)).map((e) => e.id)
	};
}

const sources = new Map(
	readdirSync('src', { recursive: true, encoding: 'utf8' })
		.filter((f) => f.endsWith('.ts') && !/\.(spec|d)\.ts$|paraglide|-fake\.ts/.test(f))
		.map((f) => join('src', f))
		.map((f) => [f, readFileSync(f, 'utf8')] as const)
);

/** Actions that write nothing to the log, and why. */
const SILENT: Record<string, string> = {
	'src/lib/server/auth/account-actions.ts#totpBegin': 'shows a code; totpEnable saves it',
	'src/lib/server/host/services-view.ts#refreshUpdates':
		'asks the package lists again, installs nothing',
	'src/routes/(app)/apps/+page.server.ts#inspect': 'reads a repository',
	'src/routes/(app)/apps/+page.server.ts#resolve': 'looks a Node version up',
	'src/routes/(app)/databases/[id]/+page.server.ts#test': 'tries a connection',
	'src/routes/(app)/sites/+page.server.ts#proxyLook':
		'looks the addresses of the proxies up now instead of at the next half hour',
	'src/routes/(app)/store/+page.server.ts#templateImport': 'makes a draft; templateSave saves it',
	'src/routes/(app)/uptime/+page.server.ts#run': 'measures once now; no setting changes',
	'src/routes/api/git/device/[id]/+server.ts#DELETE':
		'gives up a sign-in at GitHub that was never finished; nothing was saved',
	'src/routes/api/refresh/+server.ts#POST': 'drops caches',
	'src/routes/api/v1/[...path]/+server.ts#POST': 'runs the actions of the pages, which write it',
	'src/routes/hooks/guard/[id]/+server.ts#POST': 'the word of another server, every minute',
	'src/routes/theme/+page.server.ts#default': 'a cookie of the browser'
};

describe('audit coverage', () => {
	it('every action and writing endpoint reaches the audit log, or says why not', () => {
		const found = uncovered(sources);
		expect(found.entries).toBeGreaterThan(100);
		expect(found.missing.sort()).toEqual(Object.keys(SILENT).sort());
	});

	// regression: the test of the test
	it('a function of the same name elsewhere does not cover an action', () => {
		const files = new Map([
			['src/lib/server/log.ts', 'export function log() { audit({}); }'],
			[
				'src/lib/server/notes.ts',
				"import { log as write } from '#lib/server/log.js';\nexport const save = () => write();"
			],
			[
				'src/routes/a/+page.server.ts',
				// its own `log` writes nothing; the one in log.ts is not the one it calls
				'function log() {}\nexport const actions = { quiet: () => log() };'
			],
			[
				'src/routes/b/+page.server.ts',
				"import { save } from '#lib/server/notes.js';\nexport const actions = { kept: () => save() };"
			]
		]);
		expect(uncovered(files).missing).toEqual(['src/routes/a/+page.server.ts#quiet']);
	});
});
