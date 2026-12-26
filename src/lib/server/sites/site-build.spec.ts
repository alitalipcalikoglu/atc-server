import { execFileSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import {
	buildHome,
	buildSteps,
	buildUser,
	removeBuilder,
	setSiteBuild,
	siteBuild,
	siteBuildSchema
} from './site-build.js';
import { runSiteDeploy, setSiteSource } from './site-deploy.js';
import { createSite, getSite, siteInput } from '#lib/server/sites/sites.js';

type Step = { name: string; cmd: string; args: string[]; cwd?: string };
type Users = { name: string; home: string }[];

/** `link`: the output folder of the build is a link to somewhere else. */
function fakeAgent(
	o: { fail?: string; link?: string; missing?: boolean; users?: Users; stray?: boolean } = {}
) {
	const calls: { op: string; params: Record<string, unknown> }[] = [];
	const users: Users = o.users ?? [];
	const agent: AgentLike = {
		call: ((op: string, params: Record<string, unknown>) => {
			calls.push({ op, params });
			if (op === 'users.list') return Promise.resolve({ users: [...users] });
			if (op === 'users.create') users.push(params as Users[number]);
			if (op === 'job.runSteps') {
				let ok = true;
				const steps = (params.steps as Step[]).map((s) => {
					if (!ok) return { name: s.name, code: null, ms: 0, status: 'skipped' };
					ok = s.name !== o.fail;
					return { name: s.name, code: ok ? 0 : 1, ms: 1, status: ok ? 'ok' : 'failed' };
				});
				return Promise.resolve({ ok, steps });
			}
			const output = (p: string) => p.endsWith('/dist');
			if (op === 'fs.stat')
				return o.missing && output(params.path as string)
					? Promise.reject(new Error('not found'))
					: Promise.resolve({ type: 'dir' });
			if (op === 'fs.realpath')
				return Promise.resolve({
					paths: (params.paths as string[]).map((p) => (o.link && output(p) ? o.link : p))
				});
			if (op === 'fs.strayLinks')
				return Promise.resolve({ links: o.stray ? [{ path: 'x', target: '/etc/passwd' }] : [] });
			return Promise.resolve({ ok: true });
		}) as AgentLike['call']
	};
	return { agent, calls };
}
const RELEASE = '/srv/sites/docs/releases/20261225-160000';
const setup = (build: Record<string, unknown> = {}) => {
	const db = createDb(':memory:');
	runMigrations(db);
	createSite(siteInput.parse({ name: 'Docs', domains: 'docs.test', kind: 'static' }), db);
	setSiteSource('docs', { kind: 'git', url: 'https://git.test/a/docs.git', branch: 'main' }, db);
	setSiteBuild(
		'docs',
		siteBuildSchema.parse({ commands: 'npm ci\nnpm run build', output: 'dist', ...build }),
		db
	);
	const run = (agent: AgentLike) =>
		runSiteDeploy(
			getSite('docs', db)!,
			{ kind: 'git', actor: 'admin' },
			{ agent, db, now: () => new Date('2026-12-25T16:00:00Z') }
		);
	return { db, run };
};
const runs = (calls: { op: string; params: Record<string, unknown> }[]) =>
	calls
		.filter((c) => c.op === 'job.runSteps')
		.map((c) => ({
			user: c.params.user as string,
			env: c.params.env as Record<string, string>,
			steps: c.params.steps as Step[]
		}));

describe('a static site built from its source', () => {
	it('runs the commands as an account of its own and gives the release back before it is published', async () => {
		const { run } = setup({ env: { API_KEY: 'k' } });
		const { agent, calls } = fakeAgent();
		expect((await run(agent)).status).toBe('ok');
		const all = runs(calls);
		const build = all.find((r) => r.steps.some((s) => s.name === 'build'))!;
		expect(build.user).toBe('site-docs');
		expect(build.env).toMatchObject({ API_KEY: 'k', NODE_ENV: 'production' });
		expect(build.steps.map((s) => [s.name, s.cwd])).toEqual([
			['install', RELEASE],
			['build', RELEASE]
		]);
		// nothing but the commands themselves runs with somebody else's code around
		for (const r of all)
			if (r !== build) expect(r.user).toBe(r.steps[0].name === 'stop' ? 'site-docs' : 'caddy');
		const order = calls.flatMap((c) =>
			c.op === 'fs.chown' && c.params.path === RELEASE
				? [`own ${c.params.user as string}${c.params.recursive ? '' : ' (folder)'}`]
				: c.op === 'fs.chmod' && c.params.path === RELEASE
					? [`mode ${(c.params.mode as number).toString(8)}`]
					: c.op === 'job.runSteps'
						? (c.params.steps as Step[]).map((s) => s.name)
						: c.op === 'fs.realpath' || c.op === 'fs.strayLinks'
							? [c.op]
							: []
		);
		expect(order.slice(order.indexOf('own site-docs'))).toEqual([
			'own site-docs',
			'install',
			'build',
			// review 2026-12-25: a process the build left could put a link in after the look
			'own caddy (folder)',
			'mode 700',
			'stop',
			'own caddy',
			'fs.realpath',
			'collect',
			'fs.strayLinks',
			'link',
			'swap',
			'prune'
		]);
		expect(calls.find((c) => c.op === 'users.create')?.params).toMatchObject({
			name: 'site-docs',
			home: '/srv/site-builds/docs',
			shell: '/usr/sbin/nologin'
		});
	});

	it.each([
		['the output folder is not there', { missing: true }],
		['the output folder is a link to elsewhere', { link: '/var/lib/caddy' }],
		['a command fails', { fail: 'install' }]
	])('publishes nothing when %s', async (_case, how) => {
		const { run } = setup();
		const { agent, calls } = fakeAgent(how);
		const out = await run(agent);
		expect(out.status).toBe('failed');
		const names = runs(calls).flatMap((r) => r.steps.map((s) => s.name));
		expect(names).not.toContain('collect');
		// nothing the commands started goes on, however the build ended
		expect(names).toContain('stop');
		expect(names).not.toContain('swap');
		expect(calls.filter((c) => c.op === 'fs.delete').flatMap((c) => c.params.paths)).toEqual([
			RELEASE,
			`${RELEASE}.site`,
			`${RELEASE}.build`
		]);
	});

	it('publishes nothing when a link in the output leads out of it', async () => {
		const { run } = setup();
		const { agent, calls } = fakeAgent({ stray: true });
		const out = await run(agent);
		expect(out.status).toBe('failed');
		expect(out.error).toContain('x → /etc/passwd');
		// looked at after the copy, when nobody but the web server's account can change it any more
		const steps = calls.flatMap((c) =>
			c.op === 'job.runSteps' ? (c.params.steps as Step[]).map((s) => s.name) : [c.op]
		);
		expect(steps.indexOf('fs.strayLinks')).toBeGreaterThan(steps.indexOf('collect'));
		expect(steps).not.toContain('swap');
	});

	it('builds in the project folder, and never with an account that is somebody else’s', async () => {
		const inFolder = setup({ rootDir: 'apps/web' });
		const a = fakeAgent();
		expect((await inFolder.run(a.agent)).status).toBe('ok');
		const collect = runs(a.calls)
			.flatMap((r) => r.steps)
			.find((s) => s.name === 'collect')!;
		expect(collect.args.slice(3)).toEqual([
			RELEASE,
			`${RELEASE}/apps/web/dist`,
			`${RELEASE}.site`,
			`${RELEASE}.build`
		]);
		const b = fakeAgent({ users: [{ name: 'site-docs', home: '/home/site-docs' }] });
		const out = await setup().run(b.agent);
		expect(out.error).toContain("somebody else's");
		expect(runs(b.calls).every((r) => r.user === 'caddy')).toBe(true);
	});

	it('leaves the output alone in the release, links as links', async () => {
		const { run } = setup();
		const { agent, calls } = fakeAgent();
		await run(agent);
		const step = runs(calls)
			.flatMap((r) => r.steps)
			.find((s) => s.name === 'collect')!;
		const root = mkdtempSync(join(tmpdir(), 'site-build-'));
		const release = join(root, 'r1');
		mkdirSync(join(release, 'dist', 'a'), { recursive: true });
		mkdirSync(join(release, 'node_modules'));
		writeFileSync(join(release, '.env'), 'SECRET=1');
		writeFileSync(join(release, 'dist', 'a', 'index.html'), 'hello');
		symlinkSync('/etc/hostname', join(release, 'dist', 'out'));
		const args = step.args.map((a) => a.replace(RELEASE, release));
		execFileSync(step.cmd, args);
		expect(readdirSync(root)).toEqual(['r1']);
		expect(readdirSync(release).sort()).toEqual(['a', 'out']);
		expect(readFileSync(join(release, 'a', 'index.html'), 'utf8')).toBe('hello');
		expect(existsSync(join(release, '.env'))).toBe(false);
		// still a link, for the look that refuses it
		expect(execFileSync('readlink', [join(release, 'out')], { encoding: 'utf8' }).trim()).toBe(
			'/etc/hostname'
		);
	});
});

describe('the settings of a site build', () => {
	it('reads the commands line by line and never publishes the whole project', () => {
		const read = (o: object) =>
			siteBuildSchema.safeParse({ commands: 'npm ci', output: 'dist', ...o });
		expect(read({ commands: '\n# first\nnpm ci\r\n  npm run build  \n' }).data?.commands).toEqual([
			'npm ci',
			'npm run build'
		]);
		for (const output of ['', '.', '..', '../x', '/etc', 'a/../..'])
			expect(read({ output }).success, output).toBe(false);
		expect(read({ commands: '# nothing\n' }).success).toBe(false);
		expect(
			buildSteps(['pnpm install', 'npx astro build', 'node x.mjs'], '/r').map((s) => s.name)
		).toEqual(['install', 'build', 'step 3']);
	});

	it('keeps them encrypted, and none when it is switched off', () => {
		const { db } = setup({ env: { TOKEN: 'secret-value' } });
		expect(getSite('docs', db)!.build).not.toContain('secret-value');
		expect(siteBuild(getSite('docs', db)!)?.env).toEqual({ TOKEN: 'secret-value' });
		setSiteBuild('docs', null, db);
		expect(siteBuild(getSite('docs', db)!)).toBeNull();
	});

	it('has an account name Linux takes for every site, and different ones', () => {
		const long = 'a'.repeat(40);
		for (const id of ['docs', 'a'.repeat(26), long])
			expect(buildUser(id)).toMatch(/^[a-z_][a-z0-9_-]{0,31}$/);
		expect(buildUser(`${long}1`)).not.toBe(buildUser(`${long}2`));
	});

	it('takes only its own account away with the site', async () => {
		const own = fakeAgent({ users: [{ name: 'site-docs', home: buildHome('docs') }] });
		await removeBuilder('docs', own.agent);
		expect(own.calls.map((c) => c.op)).toEqual(['users.list', 'users.delete', 'fs.delete']);
		const other = fakeAgent({ users: [{ name: 'site-docs', home: '/home/site-docs' }] });
		await removeBuilder('docs', other.agent);
		expect(other.calls.map((c) => c.op)).not.toContain('users.delete');
	});
});
