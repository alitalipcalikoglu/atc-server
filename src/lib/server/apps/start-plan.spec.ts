import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	restartWish,
	inspectStep,
	parsePackageScripts,
	entryFromStart,
	parseEcosystem,
	parsePackageStart,
	planFromBuild,
	planFromRow,
	processNames,
	resolveStartPlan,
	StartPlanError
} from './start-plan.js';

describe('parseEcosystem', () => {
	it('normalises pm2 entries: names, args, cluster instances, env and memory', () => {
		const entries = parseEcosystem({
			apps: [
				{ script: 'build/index.js', args: '--port 3000', env: { A: 1, PORT: 3000, HOME: '/x' } },
				{
					name: 'Worker Queue',
					script: 'worker.js',
					instances: 'max',
					exec_mode: 'cluster',
					node_args: ['--max-old-space-size=512'],
					env_production: { B: true },
					max_memory_restart: '300M',
					cwd: 'packages/worker'
				},
				{ name: 'index', script: 'bin/run', interpreter: 'none' }
			]
		});
		expect(entries.map((e) => e.name)).toEqual(['index', 'Worker-Queue', 'index-2']);
		expect(entries[0]).toMatchObject({ args: ['--port', '3000'], env: { A: '1' }, instances: 1 });
		expect(entries[1]).toMatchObject({
			instances: 2,
			execMode: 'cluster',
			nodeArgs: ['--max-old-space-size=512'],
			env: { B: 'true' },
			maxMemory: '300M',
			cwd: 'packages/worker'
		});
		expect(entries[2]).toMatchObject({ interpreter: 'none', execMode: 'fork' });
	});
	it('takes absolute paths inside the release and scheduled one-shot entries', () => {
		const [web, backup, worker] = parseEcosystem(
			{
				apps: [
					{ name: 'web', script: '/r/1/build/index.js', cwd: '/r/1' },
					{
						name: 'bk',
						script: 'b.mjs',
						cwd: '/r/1',
						autorestart: false,
						cron_restart: '15 3 * * *'
					},
					{ name: 'w', script: '/r/1/jobs/w.js', cwd: '/r/1/jobs' }
				]
			},
			'/r/1'
		);
		expect(web).toMatchObject({
			script: 'build/index.js',
			cwd: null,
			autorestart: true,
			cron: null
		});
		expect(backup).toMatchObject({ autorestart: false, cron: '15 3 * * *' });
		expect(worker).toMatchObject({ script: 'w.js', cwd: 'jobs' });
		for (const bad of [{ script: '/etc/passwd' }, { script: 'a.js', cwd: '/r/2' }])
			expect(() => parseEcosystem([bad], '/r/1')).toThrow(StartPlanError);
	});
	it('accepts a bare array and rejects escapes and foreign interpreters', () => {
		expect(parseEcosystem([{ script: 'a.js' }])).toHaveLength(1);
		expect(() => parseEcosystem({ apps: [] })).toThrow(StartPlanError);
		expect(() => parseEcosystem([{ script: '/etc/passwd' }])).toThrow(StartPlanError);
		expect(() => parseEcosystem([{ script: '../x.js' }])).toThrow(StartPlanError);
		expect(() => parseEcosystem([{ script: 'app.py', interpreter: 'python3' }])).toThrow(
			StartPlanError
		);
	});
});

describe('package.json start', () => {
	it('runs `node file` directly and anything else through npm', () => {
		expect(
			parsePackageStart('{"scripts":{"start":"node --enable-source-maps build/index.js --x"}}')
		).toEqual(['node', '--enable-source-maps', 'build/index.js', '--x']);
		expect(parsePackageStart('{"scripts":{}}')).toBeNull();
		expect(() => parsePackageStart('{')).toThrow(StartPlanError);
		expect(
			entryFromStart(['node', '--enable-source-maps', 'build/index.js', '--x'], '/opt/n/bin/node')
		).toMatchObject({
			script: 'build/index.js',
			nodeArgs: ['--enable-source-maps'],
			args: ['--x']
		});
		// regression: the value of a flag was taken for the file to start
		expect(
			entryFromStart(['node', '-r', 'dotenv/config', '--import=./a.js', 'server.js'], '/n/bin/node')
		).toMatchObject({
			script: 'server.js',
			nodeArgs: ['-r', 'dotenv/config', '--import=./a.js'],
			args: []
		});
		// regression: only the first program ran, with "&&" and the rest as its arguments; and a
		// `prestart` (a migration) was left out without a word
		for (const scripts of [
			{ start: 'node migrate.js && node server.js' },
			{ start: 'node server.js --port $PORT' },
			{ prestart: 'node migrate.js', start: 'node server.js' }
		]) {
			const argv = parsePackageStart(JSON.stringify({ scripts }))!;
			expect(entryFromStart(argv, '/n/bin/node').args).toEqual(['start']);
			expect(entryFromStart(argv, '/n/bin/node').script).toMatch(/npm-cli\.js$/);
		}
		expect(entryFromStart(['tsx', 'src/server.ts'], '/opt/n/bin/node')).toMatchObject({
			script: '/opt/n/lib/node_modules/npm/bin/npm-cli.js',
			args: ['start']
		});
	});
});

// regression: the settings page offered instances, cluster mode and a memory limit, and an app
// started from package.json, a framework's build or an ecosystem file ignored them
describe('process settings of the app', () => {
	const settings = { instances: 3, execMode: 'cluster' as const, maxMemory: '256M' };
	it('apply to a start script run by node, and the memory limit to one run by npm', () => {
		expect(entryFromStart(['node', 'app.js'], '/n/bin/node', settings)).toMatchObject(settings);
		expect(entryFromStart(['next', 'start'], '/n/bin/node', settings)).toMatchObject({
			instances: 1,
			execMode: 'fork',
			maxMemory: '256M'
		});
	});
	it('fill in what a file of one process leaves open; its own values win', () => {
		expect(parseEcosystem([{ script: 'a.js' }], '/r', settings)[0]).toMatchObject(settings);
		expect(
			parseEcosystem(
				[{ script: 'a.js', instances: 1, max_memory_restart: '1G' }],
				'/r',
				settings
			)[0]
		).toMatchObject({ instances: 1, execMode: 'fork', maxMemory: '1G' });
	});
	it('do not multiply the processes of a file that has several, nor limit a timed job', () => {
		const [web, job] = parseEcosystem(
			[{ script: 'a.js' }, { script: 'b.js', cron_restart: '0 3 * * *', autorestart: false }],
			'/r',
			settings
		);
		expect(web).toMatchObject({ instances: 1, execMode: 'fork', maxMemory: '256M' });
		expect(job).toMatchObject({ instances: 1, maxMemory: null });
	});
});

describe('resolveStartPlan', () => {
	const row = { script: '', args: '[]', instances: 1, execMode: 'fork' as const, maxMemory: null };
	it('prefers the row script, then the ecosystem file, then package.json', async () => {
		expect(planFromRow({ ...row, script: 'server.js' })).toMatchObject({ kind: 'script' });
		const files: Record<string, string> = {
			'/r/ecosystem.config.cjs': 'x',
			'/r/package.json': '{"scripts":{"start":"node app.js"}}'
		};
		const agent = {
			exists: (p: string) => Promise.resolve(p in files),
			read: (p: string) => Promise.resolve(files[p]),
			inspect: () =>
				Promise.resolve('[{"name":"web","script":"s.js"},{"name":"w","script":"w.js"}]')
		};
		const eco = await resolveStartPlan(row, '/r', '/n/bin/node', agent, '/i/static-server.mjs');
		expect(eco.kind).toBe('ecosystem');
		expect(processNames('app-x', eco)).toEqual(['app-x:web', 'app-x:w']);
		delete files['/r/ecosystem.config.cjs'];
		const pkg = await resolveStartPlan(row, '/r', '/n/bin/node', agent, '/i/static-server.mjs');
		expect(pkg).toMatchObject({ kind: 'package', entries: [{ script: 'app.js' }] });
		expect(processNames('app-x', pkg)).toEqual(['app-x']);
		delete files['/r/package.json'];
		await expect(
			resolveStartPlan(row, '/r', '/n/bin/node', agent, '/i/static-server.mjs')
		).rejects.toThrow(/nothing to start/);
	});
	it('reports an ecosystem file that does not evaluate to JSON', async () => {
		const agent = {
			exists: () => Promise.resolve(true),
			read: () => Promise.resolve(''),
			inspect: () => Promise.resolve('ran inspect')
		};
		await expect(
			resolveStartPlan(row, '/r', '/n/bin/node', agent, '/i/static-server.mjs')
		).rejects.toThrow(/could not be evaluated/);
	});
});

describe('planFromBuild', () => {
	const plan = (...files: string[]) =>
		planFromBuild('/r', '/i/static-server.mjs', (p) =>
			Promise.resolve(files.some((f) => `/r/${f}` === p))
		);
	it('runs the server a framework built', async () => {
		expect((await plan('build/index.js', 'build/handler.js'))?.entries[0].script).toBe(
			'build/index.js'
		);
		expect(
			(await plan('.output/server/index.mjs', '.output/nitro.json', '.output/public/index.html'))
				?.entries[0].script
		).toBe('.output/server/index.mjs');
	});
	it('serves the files of a static build', async () => {
		expect(await plan('dist/index.html')).toMatchObject({
			kind: 'build',
			file: 'dist/index.html',
			entries: [{ script: '/i/static-server.mjs', args: ['dist'] }]
		});
	});
	it('does not take any build/index.js for a server, nor an unbuilt project', async () => {
		expect(await plan('build/index.js')).toBeNull();
		expect(await plan('index.html', 'public/index.html')).toBeNull();
	});
	it('lets a start script win over the build', async () => {
		const files: Record<string, string> = {
			'/r/package.json': '{"scripts":{"start":"node app.js"}}',
			'/r/dist/index.html': ''
		};
		const row = {
			script: '',
			args: '[]',
			instances: 1,
			execMode: 'fork' as const,
			maxMemory: null
		};
		const agent = {
			exists: (p: string) => Promise.resolve(p in files),
			read: (p: string) => Promise.resolve(files[p]),
			inspect: () => Promise.resolve(null)
		};
		const resolved = await resolveStartPlan(row, '/r', '/n/bin/node', agent, '/i/s.mjs');
		expect(resolved.kind).toBe('package');
	});
});

describe('parsePackageScripts', () => {
	it('lists string scripts in file order and skips the rest', () => {
		expect(
			parsePackageScripts(
				JSON.stringify({ scripts: { build: 'vite build', test: 'vitest run', bad: 3, '': 'x' } })
			)
		).toEqual([
			{ name: 'build', command: 'vite build' },
			{ name: 'test', command: 'vitest run' }
		]);
		expect(parsePackageScripts('{}')).toEqual([]);
		expect(() => parsePackageScripts('nope')).toThrow(StartPlanError);
	});
});

describe('a persistent ecosystem file', () => {
	// regression: an ecosystem file made persistent is a link into shared/; evaluated
	// through the link its __dirname was shared/, its paths left the release and the start failed
	// with "apps[0]: relative path"
	it('is evaluated where its link sits, so its paths stay in the release', () => {
		const root = mkdtempSync(join(tmpdir(), 'atc-eco-'));
		try {
			const release = join(root, 'releases', 'r1');
			mkdirSync(release, { recursive: true });
			mkdirSync(join(root, 'shared'));
			writeFileSync(
				join(root, 'shared', 'ecosystem.config.cjs'),
				"const p=require('path');module.exports={apps:[{name:'web',cwd:__dirname,script:p.join(__dirname,'build/index.js')}]};"
			);
			symlinkSync('../../shared/ecosystem.config.cjs', join(release, 'ecosystem.config.cjs'));
			const step = inspectStep(join(release, 'ecosystem.config.cjs'));
			const out = execFileSync(process.execPath, step.args, { cwd: release, encoding: 'utf8' });
			const entries = parseEcosystem(JSON.parse(out), release);
			expect(entries[0]).toMatchObject({ name: 'web', script: 'build/index.js' });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

// regression: the restart keys of an ecosystem file were passed over without a word, and no
// app had a wait between a crash and the next start
describe('restart wishes of an ecosystem file', () => {
	it('keeps values within the bounds and says what it moved or could not read', () => {
		expect(restartWish({})).toEqual({ restart: {}, notes: [] });
		expect(
			restartWish({ exp_backoff_restart_delay: 200, max_restarts: 10, min_uptime: '5s' })
		).toEqual({ restart: { backoffMs: 200, maxRestarts: 10, minUptimeMs: 5000 }, notes: [] });
		// a repository cannot ask for no wait at all
		const none = restartWish({ restart_delay: 0, min_uptime: 'soon' });
		expect(none.restart).toEqual({ delayMs: 100 });
		expect(none.notes).toEqual([
			'restart_delay: 0 is outside 100-60000, 100 is used',
			'min_uptime: "soon" is not a number, not applied'
		]);
	});
});
