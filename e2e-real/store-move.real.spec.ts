// A store app whose new version has its page at another service and port, with the real engine and a
// real Caddy (own ports, own admin socket, the config the panel makes): its visitors get the new
// page after the update, and the old one again when the new version is taken back.
// Everything it makes carries the `atc-real-test-` prefix and is removed at the end, also on failure.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { docker, needs, quietly, type State } from './lib.js';

const state = vi.hoisted((): State => ({ dataDir: '', appKey: '', db: null }));
/** Takes the config the panel sends to the web server. */
const caddy = vi.hoisted((): { load: (config: unknown) => Promise<void> } => ({
	load: () => Promise.resolve()
}));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	return {
		config: configOf((await importActual<typeof import('#lib/server/config.js')>()).config, state)
	};
});
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/agent/client.js', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/agent/client.js')>();
	const { checkoutAgent, withoutCaddy } = await import('./lib.js');
	const real = withoutCaddy(await checkoutAgent(), []);
	const call = async (op: string, params: { config?: unknown }, opts: never) => {
		if (op === 'caddy.config.load') await caddy.load(params.config);
		return real.call(op as never, params as never, opts);
	};
	return { ...actual, agent: { call } };
});
vi.mock('#lib/server/sites/container-sites.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/sites/container-sites.js')>()),
	followContainers: () => Promise.resolve()
}));

import { createDb, runMigrations } from '#lib/server/db/index.js';
import { deleteStack, getStack } from '#lib/server/docker/stacks.js';
import { follow } from '#lib/server/platform/jobs.js';
import { getSite } from '#lib/server/sites/site-rows.js';
import { installFacts } from '#lib/server/store/facts.js';
import { pageWait } from '#lib/server/store/page-answers.js';
import { saveOwnTemplate } from '#lib/server/store/sources.js';
import { getInstall, installTemplate } from '#lib/server/store/store.js';
import { updateInstall } from '#lib/server/store/update.js';
import { front } from '#lib/server/store/web-target.js';
import { templateSchema } from '#lib/store.js';

const ready =
	process.getuid?.() === 0 &&
	existsSync('/var/run/docker.sock') &&
	['/usr/bin/caddy', '/usr/local/bin/caddy'].some((f) => existsSync(f));
needs(ready, 'store-move.real: skipped, it needs root, Docker and Caddy');

const NAME = `atc-real-test-${randomBytes(3).toString('hex')}`;
const DOMAIN = `${NAME}.example.com`;
const HTTP = 18_180;
const lines: string[] = [];
const done = (job: Parameters<typeof follow>[0]) => follow(job, (l) => lines.push(l));

/** An app whose page says its version; `serves`: the port its program listens on. */
const template = (version: string, service: string, port: number, serves = port) =>
	templateSchema.parse({
		...{ id: 'mover', name: 'Mover', description: 'A page that moves.', category: 'other' },
		...{ version, fields: [], web: { service, port } },
		compose: `services:
  ${service}:
    image: busybox:1.36
    stop_grace_period: 1s
    restart: unless-stopped
    command: ["sh", "-c", "mkdir /www; echo ${version} > /www/index.html; exec httpd -f -p ${serves} -h /www"]
`
	});
const visit = (): Promise<{ status: number; body: string }> =>
	new Promise((resolve, reject) => {
		http
			.get({ host: '127.0.0.1', port: HTTP, headers: { host: DOMAIN } }, (res) => {
				let body = '';
				res.on('data', (c: Buffer) => (body += c.toString()));
				res.on('end', () => resolve({ status: res.statusCode ?? 0, body: body.trim() }));
			})
			.on('error', reject);
	});
const place = () => {
	const s = getSite(getInstall(NAME, state.db!)!.siteId!, state.db!)!;
	return `${s.container}:${s.containerPort}`;
};

let base = '';
let server: ChildProcess | undefined;
describe.skipIf(!ready)('an app whose page moves with a new version', () => {
	beforeAll(async () => {
		base = mkdtempSync(join(tmpdir(), `${NAME}-`));
		const db = createDb(`${base}/panel.db`);
		runMigrations(db);
		Object.assign(state, { dataDir: base, appKey: randomBytes(32).toString('base64'), db });
		Object.assign(front, { http: HTTP });
		Object.assign(pageWait, { ms: 8000, everyMs: 500 });
		const socket = join(base, 'admin.sock');
		const admin = { listen: `unix/${socket}` };
		writeFileSync(join(base, 'empty.json'), JSON.stringify({ admin }));
		server = spawn('caddy', ['run', '--config', join(base, 'empty.json')], {
			env: { ...process.env, HOME: base, XDG_DATA_HOME: base, XDG_CONFIG_HOME: base },
			stdio: 'ignore'
		});
		for (let i = 0; i < 100 && !existsSync(socket); i++) await sleep(100);
		caddy.load = (config) => {
			// the panel's own config: only where it listens, stores and logs is of this test
			const own = structuredClone(config) as {
				apps: { http: { servers: { atc: { listen: string[] } }; http_port?: number } };
			} & Record<string, unknown>;
			own.apps.http.servers.atc.listen = [`127.0.0.1:${HTTP}`];
			own.apps.http.http_port = HTTP;
			Object.assign(own, { admin, storage: { module: 'file_system', root: join(base, 'data') } });
			delete own.logging;
			return new Promise((resolve, reject) => {
				const req = http.request(
					{
						...{ socketPath: socket, method: 'POST', path: '/load' },
						headers: { 'content-type': 'application/json', host: 'localhost' }
					},
					(res) => {
						let said = '';
						res.on('data', (c: Buffer) => (said += c.toString()));
						res.on('end', () => (res.statusCode === 200 ? resolve() : reject(new Error(said))));
					}
				);
				req.on('error', reject);
				req.end(JSON.stringify(own));
			});
		};
		saveOwnTemplate(template('1.0.0', 'web', 8080), '', db);
	});
	afterAll(async () => {
		// first: Caddy shares its port, and one left behind answered some visitors of the next run
		server?.kill();
		await done(deleteStack(getStack(NAME), true)).catch(() => undefined);
		quietly(() => docker('rm', '-f', ...docker('ps', '-aq', '-f', `name=${NAME}`).split('\n')));
		quietly(() => docker('network', 'rm', `${NAME}_default`));
		rmSync(base, { recursive: true, force: true });
	});

	it('is installed and answers its visitors', async () => {
		const r = await installTemplate(
			{ ref: 'custom/mover', stack: NAME, domain: DOMAIN, https: false, answers: {} },
			'en',
			state.db!
		);
		await done(r.job);
		expect(place()).toBe(`${NAME}/web:8080`);
		expect(await visit(), lines.join('\n')).toEqual({ status: 200, body: '1.0.0' });
	});

	it('takes its site along to the other service and port', async () => {
		saveOwnTemplate(template('2.0.0', 'front', 9090), 'mover', state.db!);
		await done(updateInstall(getInstall(NAME, state.db!)!, false, state.db!));
		expect(place()).toBe(`${NAME}/front:9090`);
		expect(await visit(), lines.join('\n')).toEqual({ status: 200, body: '2.0.0' });
		expect(await installFacts(getInstall(NAME, state.db!)!, state.db!)).toMatchObject({
			...{ running: 1, meant: 1 },
			page: { at: 'front:9090', ok: true },
			sites: [{ ok: true, status: 200 }]
		});
	});

	it('goes back with its site when nothing answers at the new place', async () => {
		// its file names a port its program does not listen on
		saveOwnTemplate(template('3.0.0', 'gate', 7070, 7171), 'mover', state.db!);
		await expect(
			done(updateInstall(getInstall(NAME, state.db!)!, false, state.db!))
		).rejects.toThrow('2.0.0');
		expect(getInstall(NAME, state.db!)).toMatchObject({ version: '2.0.0', pendingUpdate: null });
		expect(place()).toBe(`${NAME}/front:9090`);
		expect(await visit(), lines.join('\n')).toEqual({ status: 200, body: '2.0.0' });
	});
});
