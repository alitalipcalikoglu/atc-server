import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { containerRef, webPorts } from '#lib/docker.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';
import { createDb, runMigrations } from './db/index.js';
import {
	LoadTracker,
	containerAddress,
	linkedSites,
	probeSite,
	readAnswer,
	refreshAddresses,
	siteTargets
} from './container-sites.js';
import { buildCaddyConfig, createSite, getSite, siteInput } from './sites.js';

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
		const db = createDb(':memory:');
		runMigrations(db);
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

// concurrency report, race G: a load that began before a change marked it as loaded once it ended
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
