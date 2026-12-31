import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { containerRef, webPorts } from '#lib/docker.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';
import {
	LoadTracker,
	containerAddress,
	linkedSites,
	pageMoves,
	probeSite,
	readAnswer,
	refreshAddresses,
	siteTargets
} from './container-sites.js';

const docker = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('#lib/server/docker/docker.js', async (actual) => ({
	...(await actual<typeof import('#lib/server/docker/docker.js')>()),
	listContainers: () => Promise.resolve(docker.list)
}));
import { buildCaddyConfig } from '#lib/server/caddy/load.js';
import { createSite, getSite, siteInput } from '#lib/server/sites/sites.js';
import { testDb } from '#lib/server/db/db-testing.js';

const container = (name: string, o: Partial<DockerContainer> = {}): DockerContainer => ({
	id: name,
	name,
	image: 'x',
	state: 'running',
	status: '',
	created: '',
	labels: {},
	ports: [{ ip: null, host: null, container: 80, proto: 'tcp' }],
	managed: false,
	composeProject: null,
	addresses: ['172.20.0.2'],
	hostNetwork: false,
	imageUpdate: false,
	...o
});
const service = (project: string, name: string, o: Partial<DockerContainer> = {}) =>
	container(`${project}-${name}-1`, {
		composeProject: project,
		labels: { 'com.docker.compose.project': project, 'com.docker.compose.service': name },
		...o
	});
const tcp = (...ports: number[]) =>
	ports.map((p) => ({ ip: null, host: null, container: p, proto: 'tcp' }));

describe('what a site remembers of its container', () => {
	it('is the service in a stack and the name otherwise', () => {
		expect(containerRef(container('web'))).toBe('web');
		expect(containerRef(service('shop', 'web'))).toBe('shop/web');
		const once = service('shop', 'web');
		once.labels['com.docker.compose.oneoff'] = 'True';
		expect(containerRef(once)).toBe('shop-web-1');
	});
	it('offers web ports, the likeliest first, and no databases', () => {
		expect(webPorts(tcp(9000, 443, 80))).toEqual([80, 9000, 443]);
		expect(webPorts(tcp(5432))).toBeNull();
		expect(webPorts([])).toEqual([]);
		const targets = siteTargets([
			service('shop', 'db', { ports: tcp(3306, 33060) }),
			service('shop', 'web'),
			container('atc-db-pg', { managed: true, labels: { 'atc.database': 'pg' } }),
			container('bare', { ports: [] })
		]);
		expect(targets.map((t) => t.ref)).toEqual(['bare', 'shop/web']);
	});
});

describe('the address of a container', () => {
	it('prefers a port published on the server, then the address inside Docker', () => {
		const open = container('web', {
			ports: [{ ip: '127.0.0.1', host: 8090, container: 80, proto: 'tcp' }]
		});
		expect(containerAddress('web', 80, [open])).toBe('127.0.0.1:8090');
		expect(containerAddress('web', 9000, [open])).toBe('172.20.0.2:9000');
		// published on one outside address only: not reachable on the loopback
		open.ports[0].ip = '10.0.0.5';
		expect(containerAddress('web', 80, [open])).toBe('172.20.0.2:80');
		expect(
			containerAddress('web', 80, [container('web', { hostNetwork: true, addresses: [] })])
		).toBe('127.0.0.1:80');
	});
	// regression: the copy first by name was taken, though it stood still or failed its health check
	it('is the one of a healthy copy while there is one', () => {
		const copy = (n: number, status: string, state = 'running') =>
			container(`shop-web-${n}`, {
				...{ status, state, composeProject: 'shop', addresses: [`172.20.0.${n}`] },
				labels: { 'com.docker.compose.project': 'shop', 'com.docker.compose.service': 'web' }
			});
		const paused = copy(1, 'Up 2 hours (Paused)', 'paused');
		const ill = copy(2, 'Up 2 hours (unhealthy)');
		const young = copy(3, 'Up 2 seconds (health: starting)');
		const well = copy(4, 'Up 2 hours (healthy)');
		const at = (...all: DockerContainer[]) => containerAddress('shop/web', 80, all);
		expect(at(paused, ill, young, well)).toBe('172.20.0.4:80');
		expect(at(paused, ill, young)).toBe('172.20.0.3:80');
		expect(at(paused, ill)).toBe('172.20.0.2:80');
	});
	it('is unknown while it is stopped or gone', () => {
		expect(containerAddress('web', 80, [container('web', { state: 'exited' })])).toBeNull();
		expect(containerAddress('web', 80, [])).toBeNull();
	});
});

describe('container sites', () => {
	const input = siteInput.parse({
		name: 'Shop',
		domains: 'shop.test',
		kind: 'container',
		container: 'shop/web',
		containerPort: '80'
	});
	function setup() {
		const db = testDb();
		createSite(input, db);
		const route = () =>
			JSON.stringify(buildCaddyConfig(db, { domain: 'panel.test', port: 3900, tls: false }));
		return { db, route };
	}

	it('needs a container and a port', () => {
		const bad = siteInput.safeParse({ name: 'x', domains: 'a.test', kind: 'container' });
		expect(bad.error?.issues.map((i) => i.path[0])).toEqual(['container', 'containerPort']);
		expect(siteInput.safeParse({ ...input, domains: 'a.test', containerPort: '0' }).success).toBe(
			false
		);
	});
	it('follow the container when it is recreated, stopped and started again', () => {
		const { db, route } = setup();
		expect(route()).toContain('503');
		expect(refreshAddresses([service('shop', 'web')], db)).toBe(true);
		expect(route()).toContain('172.20.0.2:80');
		expect(refreshAddresses([service('shop', 'web')], db)).toBe(false);
		// recreated: another address, and the old one now belongs to a database
		const others = [service('shop', 'db', { ports: tcp(3306) })];
		expect(
			refreshAddresses([...others, service('shop', 'web', { addresses: ['172.20.0.7'] })], db)
		).toBe(true);
		expect(route()).toContain('172.20.0.7:80');
		expect(refreshAddresses(others, db)).toBe(true);
		expect(getSite('shop', db)?.upstream).toBeNull();
		expect(route()).toContain('503');
		expect(route()).toContain('shop.test');
		expect(route()).not.toContain('172.20.0.');
	});
	// regression: while a new version moved its page, the site answered 503 until it had settled
	it('lead to the new place of a page as soon as the containers of before are gone', async () => {
		const { db } = setup();
		const at = () => getSite('shop', db)?.upstream;
		const before = service('shop', 'web', { id: 'one' });
		docker.list = [before];
		await pageMoves(['shop'], { ref: 'shop/web', port: 8080 }, db);
		const anew = service('shop', 'web', { id: 'two', addresses: ['172.20.0.9'] });
		refreshAddresses([before], db);
		expect(at()).toBe('172.20.0.2:80');
		refreshAddresses([anew], db);
		expect(at()).toBe('172.20.0.9:8080');
		// given up: the rows count again
		await pageMoves(['shop'], null, db);
		refreshAddresses([anew], db);
		expect(at()).toBe('172.20.0.9:80');
		// to another service
		docker.list = [anew];
		await pageMoves(['shop'], { ref: 'shop/app', port: 3000 }, db);
		refreshAddresses([service('shop', 'app', { addresses: ['172.20.0.5'] })], db);
		expect(at()).toBe('172.20.0.5:3000');
		await pageMoves(['shop'], null, db);
	});
	it('are shown on their container, like a proxy to its published port', () => {
		const { db } = setup();
		const proxy = siteInput.parse({
			name: 'Old',
			domains: 'old.test',
			kind: 'proxy',
			upstream: '127.0.0.1:8090'
		});
		const rows = [getSite('shop', db)!, createSite(proxy, db)];
		const web = service('shop', 'web', {
			ports: [{ ip: '127.0.0.1', host: 8090, container: 80, proto: 'tcp' }]
		});
		expect(linkedSites(web, rows).map((s) => s.url)).toEqual([
			'https://shop.test',
			'https://old.test'
		]);
		expect(linkedSites(service('other', 'web'), rows)).toEqual([]);
	});
});

describe('the first answer of a new site', () => {
	it('tells a redirect to another address from one within the site', () => {
		const read = (to?: string, status = 301) => readAnswer(status, to, ['shop.test']);
		expect(read('http://localhost:8090/')).toEqual({
			kind: 'redirect',
			to: 'http://localhost:8090'
		});
		expect(read('/login')).toEqual({ kind: 'ok' });
		expect(read('https://shop.test/')).toEqual({ kind: 'ok' });
		expect(read('https://www.shop.test/x')).toEqual({ kind: 'ok' });
		expect(read(undefined, 200)).toEqual({ kind: 'ok' });
	});
	it('asks under the domain of the site', async () => {
		const server = http.createServer((req, res) => {
			res.writeHead(302, { location: `http://${req.headers.host}:8090/` }).end();
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		const address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
		expect(await probeSite(address, ['shop.test'], true)).toEqual({
			kind: 'redirect',
			to: 'http://shop.test:8090'
		});
		await new Promise((r) => server.close(r));
		expect(await probeSite(address, ['shop.test'], true)).toEqual({ kind: 'silent' });
	});
});

// regression: a load that began before a change marked it as loaded once it ended
describe('which container address changes Caddy has', () => {
	it('stays behind for a change whose own load failed, though an older load ended later', async () => {
		const t = new LoadTracker();
		t.changed();
		let finish = () => {};
		const first = t.catchUp(() => new Promise<void>((done) => (finish = done)));
		t.changed();
		await expect(t.catchUp(() => Promise.reject(new Error('caddy refused')))).rejects.toThrow();
		finish();
		await first;
		expect(t.behind).toBe(true);
		await t.catchUp(() => Promise.resolve());
		expect(t.behind).toBe(false);
	});
});

// regression: the list of containers was asked for every five seconds for as long as the panel
// ran; Docker's own events say when one changed
describe('following the containers of sites', () => {
	const stream = () => {
		let end: () => void = () => undefined;
		const done = new Promise<void>((r) => (end = r));
		return { done, close: vi.fn(() => end()), end };
	};
	const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

	// regression: a container that started again and again put the look off without end, and the new
	// address of every other one with it
	it('looks after a few seconds although the events do not end', async () => {
		const { watchContainers } = await import('./container-sites.js');
		let tell: () => void = () => undefined;
		const sync = vi.fn(() => Promise.resolve());
		const follow = (onEvent: () => void) => ((tell = onEvent), stream());
		// (its own clock: on a busy machine the pauses grew and it looked twice)
		vi.useFakeTimers();
		const w = watchContainers({ wanted: () => true, sync, follow, settleMs: 60, settleMaxMs: 150 });
		w.look();
		for (let i = 0; i < 25; i++) {
			tell();
			await vi.advanceTimersByTimeAsync(10);
		}
		expect(sync).toHaveBeenCalledOnce();
		w.stop();
		vi.useRealTimers();
	});

	it('reads the list once after the events of one change, and follows only while a site needs it', async () => {
		const { watchContainers } = await import('./container-sites.js');
		let wanted = false;
		let tell: () => void = () => undefined;
		const s = stream();
		const follow = vi.fn((onEvent: () => void) => {
			tell = onEvent;
			return s;
		});
		const sync = vi.fn(() => Promise.resolve());
		const w = watchContainers({ wanted: () => wanted, sync, follow, settleMs: 20 });
		w.look();
		expect(follow).not.toHaveBeenCalled();
		wanted = true;
		w.look();
		w.look();
		expect(follow).toHaveBeenCalledTimes(1);
		expect(w.following).toBe(true);
		// die, stop, start of one restart
		tell();
		tell();
		tell();
		await wait(60);
		expect(sync).toHaveBeenCalledTimes(1);
		// the last site of a container is gone
		wanted = false;
		w.look();
		expect(s.close).toHaveBeenCalledTimes(1);
		expect(w.following).toBe(false);
		w.stop();
	});

	it('follows again after the stream ended, with a growing wait', async () => {
		const { watchContainers } = await import('./container-sites.js');
		const streams: ReturnType<typeof stream>[] = [];
		const follow = vi.fn(() => {
			const s = stream();
			streams.push(s);
			return s;
		});
		const w = watchContainers({
			wanted: () => true,
			sync: () => Promise.resolve(),
			follow,
			retryMs: [20, 40]
		});
		w.look();
		streams[0]?.end();
		await wait(5);
		// between two streams a look opens no second one
		w.look();
		expect(follow).toHaveBeenCalledTimes(1);
		await wait(40);
		expect(follow).toHaveBeenCalledTimes(2);
		w.stop();
		streams[1]?.end();
		await wait(60);
		expect(follow).toHaveBeenCalledTimes(2);
	});
});
