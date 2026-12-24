import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// review (whole-project analysis): every action writes to the audit log by calling for it itself,
// and nothing noticed one that did not. This reads the source: each form action and each writing
// endpoint must reach `audit(` through the functions it names, or be listed below with its reason.

const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
	.filter((f) => f.endsWith('.ts') && !/\.(spec|d)\.ts$|paraglide|-fake\.ts/.test(f))
	.map((f) => join('src', f));

type Unit = { names: Set<string>; audits: boolean };
const functions = new Map<string, Unit[]>();
const entries: { id: string; unit: Unit }[] = [];

function unitOf(node: ts.Node): Unit {
	const unit: Unit = { names: new Set(), audits: false };
	const visit = (n: ts.Node): void => {
		if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'audit')
			unit.audits = true;
		// what is called, and what is handed on by name (`save: saveRules`, `guard(save)`); a local of
		// the same name as some function elsewhere does not count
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
const keep = (name: string, node: ts.Node) =>
	functions.set(name, [...(functions.get(name) ?? []), unitOf(node)]);

for (const file of files) {
	const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
	const route = file.startsWith('src/routes');
	for (const s of source.statements) {
		if (ts.isFunctionDeclaration(s) && s.name) keep(s.name.text, s);
		if (!ts.isVariableStatement(s)) continue;
		for (const d of s.declarationList.declarations) {
			if (!ts.isIdentifier(d.name) || !d.initializer) continue;
			const name = d.name.text;
			let value = d.initializer;
			while (ts.isSatisfiesExpression(value) || ts.isAsExpression(value)) value = value.expression;
			if (route && /^(POST|PUT|PATCH|DELETE)$/.test(name))
				entries.push({ id: `${file}#${name}`, unit: unitOf(value) });
			else if (/^(actions|\w+Actions)$/.test(name) && ts.isObjectLiteralExpression(value)) {
				for (const p of value.properties)
					if (p.name && (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)))
						entries.push({ id: `${file}#${p.name.getText(source)}`, unit: unitOf(p) });
					else if (ts.isShorthandPropertyAssignment(p))
						entries.push({ id: `${file}#${p.name.text}`, unit: unitOf(p) });
			} else if (
				ts.isArrowFunction(value) ||
				ts.isFunctionExpression(value) ||
				ts.isCallExpression(value)
			)
				keep(name, value);
		}
	}
}

const reaching = new Set<string>();
for (let grew = true; grew;) {
	grew = false;
	for (const [name, units] of functions) {
		if (reaching.has(name)) continue;
		if (units.some((u) => u.audits || [...u.names].some((n) => n !== name && reaching.has(n)))) {
			reaching.add(name);
			grew = true;
		}
	}
}

/** Actions that write nothing to the log, and why. */
const SILENT: Record<string, string> = {
	'src/lib/server/services-view.ts#refreshUpdates':
		'asks the package lists again, installs nothing',
	'src/routes/(app)/apps/+page.server.ts#inspect': 'reads a repository',
	'src/routes/(app)/apps/+page.server.ts#resolve': 'looks a Node version up',
	'src/routes/(app)/databases/[id]/+page.server.ts#test': 'tries a connection',
	'src/routes/(app)/settings/+page.server.ts#totpBegin': 'shows a code; totpEnable saves it',
	'src/routes/(app)/store/+page.server.ts#templateImport': 'makes a draft; templateSave saves it',
	'src/routes/api/git/device/[id]/+server.ts#DELETE':
		'gives up a sign-in at GitHub that was never finished; nothing was saved',
	'src/routes/api/refresh/+server.ts#POST': 'drops caches',
	'src/routes/api/v1/[...path]/+server.ts#POST': 'runs the actions of the pages, which write it',
	'src/routes/theme/+page.server.ts#default': 'a cookie of the browser'
};

describe('audit coverage', () => {
	it('every action and writing endpoint reaches the audit log, or says why not', () => {
		expect(entries.length).toBeGreaterThan(100);
		const missing = entries
			.filter(({ unit }) => !unit.audits && ![...unit.names].some((n) => reaching.has(n)))
			.map((e) => e.id);
		expect(missing.sort()).toEqual(Object.keys(SILENT).sort());
	});
});
