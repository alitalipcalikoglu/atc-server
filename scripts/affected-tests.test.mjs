import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
	BOOT_SPECS,
	changedKeys,
	changedLines,
	FULL,
	helperSpecs,
	isClient,
	standInOps,
	importers,
	plan,
	reach,
	resolveImport,
	routeOf,
	sectionOf,
	specSections,
	sweepGrep,
	withoutVersion
} from './affected-tests.mjs';

describe('affected tests', () => {
	it('has no rule for a file that is not there', () => {
		const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n');
		assert.deepEqual(
			FULL.filter((rule) => !files.some((f) => rule.test(f))),
			[]
		);
	});

	// regression: a change of the check of the origin, of the installer or of a unit chose no test
	it('runs the tests of scripts/ for the server, the installer and their units', () => {
		for (const f of [
			'server/origin.mjs',
			'install/cluster-runner.mjs',
			'install/atc-panel.service',
			'install.sh',
			'scripts/doctor.mjs'
		]) {
			const p = plan('HEAD', [f]);
			assert.equal(p.scripts, true, f);
			assert.deepEqual(p.elsewhere, [], f);
		}
		assert.equal(plan('HEAD', ['docs/docker.md']).scripts, false);
	});

	it('says what it cannot test here', () => {
		const files = ['caddy/main.go', 'e2e-real/depot.real.spec.ts'];
		const p = plan('HEAD', files);
		assert.deepEqual(p.elsewhere, files);
		assert.deepEqual(p.unit, []);
	});

	it('names the route of a file under src/routes, groups dropped', () => {
		assert.equal(routeOf('src/routes/(app)/docker/StacksTab.svelte'), '/docker');
		assert.equal(routeOf('src/routes/(app)/apps/[id]/+page.svelte'), '/apps/[id]');
		assert.equal(routeOf('src/routes/(app)/+page.svelte'), '/');
		assert.equal(routeOf('src/routes/api/jobs/+server.ts'), '/api/jobs');
		assert.equal(routeOf('src/lib/server/docker/docker.ts'), null);
		assert.equal(sectionOf('/apps/[id]'), 'apps');
		assert.equal(sectionOf('/api/files/view'), 'api/files');
		assert.equal(sectionOf('/'), '');
	});

	it('resolves the project aliases and relative imports, not packages', () => {
		const have = new Set([
			'src/lib/format.ts',
			'src/lib/live.svelte.ts',
			'src/routes/(app)/a/B.svelte'
		]);
		const exists = (f) => have.has(f);
		assert.equal(resolveImport('src/x.ts', '#lib/format.js', exists), 'src/lib/format.ts');
		assert.equal(
			resolveImport('src/x.ts', '#lib/live.svelte.js', exists),
			'src/lib/live.svelte.ts'
		);
		assert.equal(
			resolveImport('src/routes/(app)/a/+page.svelte', './B.svelte', exists),
			'src/routes/(app)/a/B.svelte'
		);
		assert.equal(resolveImport('src/x.ts', 'svelte', exists), null);
		assert.equal(resolveImport('src/x.ts', '$app/navigation', exists), null);
	});

	it('reads the sections a browser test opens', () => {
		const text =
			"page.goto('/docker?tab=images'); goto(`/apps/${id}`); request.put('/api/files/upload'); goto('/')";
		assert.deepEqual([...specSections(text)].sort(), ['api/files', 'apps', 'docker']);
	});

	it('lists the message keys whose text changed', () => {
		assert.deepEqual(changedKeys('{"a":"x","b":"y"}', '{"a":"x","b":"z","c":"n"}'), ['b', 'c']);
	});

	const graph = (edges) => {
		const files = Object.keys(edges);
		const text = (f) => edges[f].map((t) => `import x from '${t}';`).join('\n');
		return importers(files, text);
	};

	it('follows a component up to the pages that use it', () => {
		const by = graph({
			'src/routes/(app)/docker/StacksTab.svelte': [],
			'src/routes/(app)/docker/+page.svelte': ['./StacksTab.svelte']
		});
		const r = reach(['src/routes/(app)/docker/StacksTab.svelte'], by);
		assert.equal(r.full, false);
		assert.deepEqual([...r.sections], ['docker']);
	});

	it('runs everything when the shell itself changes', () => {
		assert.equal(reach(['src/routes/(app)/+layout.svelte'], new Map()).full, true);
		assert.equal(reach(['e2e/global-setup.ts'], new Map()).full, true);
		assert.equal(reach(['src/lib/components/ui/button/button.svelte'], new Map()).full, true);
	});

	it('stands the boot tests for server code the hooks or the shell reach', () => {
		const by = new Map([
			['src/lib/server/platform/scheduler.ts', new Set(['src/hooks.server.ts'])],
			['src/lib/server/platform/jobs.ts', new Set(['src/routes/(app)/+layout.svelte'])]
		]);
		for (const f of ['src/lib/server/platform/scheduler.ts', 'src/lib/server/platform/jobs.ts']) {
			const r = reach([f], by);
			assert.equal(r.full, false, f);
			assert.deepEqual([...r.sections].sort(), BOOT_SPECS.map((s) => `spec:${s}`).sort());
		}
	});

	it('takes a window to its own tests, and to the pages that embed it', () => {
		const by = new Map([
			[
				'src/lib/components/files/FileManager.svelte',
				new Set(['src/lib/tool-windows.svelte.ts', 'src/routes/(app)/apps/[id]/FilesTab.svelte'])
			],
			['src/lib/tool-windows.svelte.ts', new Set(['src/routes/(app)/+layout.svelte'])]
		]);
		const r = reach(['src/lib/components/files/FileManager.svelte'], by);
		assert.equal(r.full, false);
		assert.ok(r.sections.has('spec:files'));
		assert.ok(r.sections.has('apps'));
	});
});

describe('package files', () => {
	it('sees a release bump as no change', () => {
		const pkg = (v, dep) => JSON.stringify({ name: 'x', version: v, dependencies: { a: dep } });
		assert.equal(
			withoutVersion('package.json', pkg('1.0.0', '1')),
			withoutVersion('package.json', pkg('1.0.1', '1'))
		);
		assert.notEqual(
			withoutVersion('package.json', pkg('1.0.0', '1')),
			withoutVersion('package.json', pkg('1.0.0', '2'))
		);
		const lock = (v) =>
			JSON.stringify({
				version: v,
				packages: { '': { version: v }, 'node_modules/a': { version: '1' } }
			});
		assert.equal(
			withoutVersion('package-lock.json', lock('1.0.0')),
			withoutVersion('package-lock.json', lock('1.0.1'))
		);
	});
});

// regression: anchored at the line start the filter found no test (Playwright matches the whole title)
describe('sweepGrep', () => {
	const grep = new RegExp(sweepGrep(['/', '/apps'], ['no page moves its content while it loads']));
	const title = (t) => `[desktop] sweep.e2e.ts ${t}`;
	it('finds the routes and tests in a whole title', () => {
		assert.ok(grep.test(title('/ is accessible and fits the screen on every tab')));
		assert.ok(grep.test(title('/apps is accessible and fits the screen on every tab')));
		assert.ok(grep.test(title('no page moves its content while it loads')));
	});
	it('leaves the other routes out', () => {
		assert.ok(!grep.test(title('/apps/[id] is accessible and fits the screen on every tab')));
		assert.ok(!grep.test(title('/server is accessible and fits the screen on every tab')));
	});

	// regression: any helper of the browser tests counted as a whole-panel change, which
	// the local gate leaves to CI: a change to how tests sign in was first tried there
	it('follows a changed helper to the tests that use it, through other helpers too', () => {
		const texts = {
			'e2e/auth.ts': '',
			'e2e/fixtures.ts': "import { signIn } from './auth.js';",
			'e2e/fake-fs.ts': '',
			'e2e/fake-agent.ts': "import { handleFs } from './fake-fs';",
			'e2e/global-setup.ts': "import { startFakeAgent } from './fake-agent.js';",
			'e2e/a.e2e.ts': "import { test } from './fixtures.js';",
			'e2e/b.e2e.ts': "import { fakeUsers } from './fake-agent.js';",
			'e2e/c.e2e.ts': "import { expect } from '@playwright/test';"
		};
		assert.deepEqual(helperSpecs(['e2e/auth.ts'], texts), ['e2e/a.e2e.ts']);
		assert.deepEqual(helperSpecs(['e2e/fake-fs.ts'], texts), ['e2e/b.e2e.ts']);
		assert.deepEqual(helperSpecs(['e2e/a.e2e.ts', 'src/x.ts'], texts), []);
		assert.ok(FULL.some((re) => re.test('e2e/global-setup.ts')));
		assert.ok(!FULL.some((re) => re.test('e2e/auth.ts')));
		assert.ok(!FULL.some((re) => re.test('e2e/durations.json')));
	});

	it('names the agent operations a change to the stand-in agent touches', () => {
		const text = [
			'function handle(frame) {',
			'	switch (frame.op) {',
			"		case 'panel.config.set':",
			'			return ok({',
			'				ok: true',
			'			});',
			"		case 'users.list':",
			'			return ok({ users: [] });',
			'	}',
			'}',
			'export function other() {',
			'	return 1;',
			'}'
		].join('\n');
		assert.deepEqual(standInOps(text, [5]), ['panel.config.set']);
		assert.deepEqual(standInOps(text, [7, 8]), ['users.list']);
		assert.deepEqual(standInOps(text, [12]), []);
		assert.deepEqual(changedLines('@@ -3,0 +4,2 @@ x\n+a\n+b\n@@ -9 +11 @@\n-a\n+b\n'), [4, 5, 11]);
	});

	// regression: two pages passed their budget of JavaScript and only CI measured it
	it('knows the code the browser loads from the code of the server', () => {
		for (const f of [
			'src/routes/(app)/sites/ProxyTab.svelte',
			'src/lib/components/ui/button/button.svelte',
			'src/lib/shared/notify.ts',
			'src/lib/format.ts',
			'messages/tr.json'
		])
			assert.equal(isClient(f), true, f);
		for (const f of [
			'src/lib/server/sites/sites.ts',
			'src/routes/(app)/sites/+page.server.ts',
			'src/routes/api/health/+server.ts',
			'src/hooks.server.ts',
			'src/lib/format.spec.ts',
			'agent/src/ops/fs.ts',
			'scripts/setup.mjs',
			'e2e/auth.ts'
		])
			assert.equal(isClient(f), false, f);
	});
});
