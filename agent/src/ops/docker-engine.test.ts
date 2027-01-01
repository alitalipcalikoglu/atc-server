// Docker ops against a stand-in engine on a unix socket: what is left behind when Docker refuses a
// step half way.
import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withSignal } from '../cancel.ts';

const socketPath = join(tempDir('atc-engine-'), 'docker.sock');
process.env.DOCKER_SOCKET = socketPath;

type Route = (req: IncomingMessage, body: string, res: ServerResponse) => boolean;
const calls: string[] = [];
let routes: Route[] = [];
const server = createServer((req, res) => {
	let body = '';
	req.on('data', (c: Buffer) => (body += c.toString()));
	req.on('end', () => {
		const path = (req.url ?? '').replace(/^\/v[\d.]+/, '');
		calls.push(`${req.method} ${path}${body ? ` ${body}` : ''}`);
		if (path === '/_ping') {
			res.writeHead(200, { 'api-version': '1.47' });
			res.end('OK');
			return;
		}
		for (const r of routes) if (r({ ...req, url: path } as IncomingMessage, body, res)) return;
		res.writeHead(404, { 'content-type': 'application/json' });
		res.end(JSON.stringify({ message: 'no such route' }));
	});
});
const reply = (res: ServerResponse, status: number, body: unknown) => {
	res.writeHead(status, { 'content-type': 'application/json' });
	res.end(JSON.stringify(body));
};
const ctx = { id: 't', emit: () => undefined, signal: new AbortController().signal };

let getOp: typeof import('./registry.ts').getOp;
beforeAll(async () => {
	await new Promise<void>((r) => server.listen(socketPath, r));
	await import('./docker.ts');
	({ getOp } = await import('./registry.ts'));
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** A network Docker has until it is deleted: asked for after that, it is not found. */
function network(n: { Name: string }): Route[] {
	let there = true;
	const path = `/networks/${n.Name}`;
	return [
		(req, _b, res) => {
			if (req.method !== 'GET' || req.url !== path) return false;
			if (there) reply(res, 200, n);
			else reply(res, 404, { message: `network ${n.Name} not found` });
			return true;
		},
		(req, _b, res) => {
			if (req.method !== 'DELETE' || req.url !== path) return false;
			there = false;
			reply(res, 204, {});
			return true;
		},
		// no container uses it
		(req, _b, res) =>
			req.url?.startsWith('/containers/json') ? (reply(res, 200, []), true) : false
	];
}
const bodyOf = (call: string): Record<string, unknown> =>
	JSON.parse(call.slice(call.indexOf(' {') + 1)) as Record<string, unknown>;

describe('docker ops that fail half way', () => {
	// regression: the network was removed before the new one was made; a refused create lost it
	it('puts a network back as it was when its new form is refused', async () => {
		calls.length = 0;
		const old = {
			Id: 'n1',
			Name: 'backend',
			Driver: 'bridge',
			Scope: 'local',
			Internal: false,
			Options: { 'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1' },
			Labels: { 'atc.managed': 'true' },
			IPAM: { Driver: 'default', Config: [{ Subnet: '172.30.0.0/16', Gateway: '172.30.0.1' }] },
			Containers: {}
		};
		let creates = 0;
		routes = [
			...network(old),
			(req, _b, res) => {
				if (req.method !== 'POST' || req.url !== '/networks/create') return false;
				creates++;
				if (creates === 1)
					reply(res, 500, { message: 'pool overlaps with other one on this address space' });
				else reply(res, 201, { Id: 'n2' });
				return true;
			}
		];
		const op = getOp('docker.network.update')!;
		await expect(op.handler({ name: 'backend', internal: true }, ctx)).rejects.toThrow(
			'pool overlaps'
		);
		const again = calls.filter((c) => c.startsWith('POST /networks/create'))[1]!;
		const body = JSON.parse(again.slice('POST /networks/create '.length)) as Record<
			string,
			unknown
		>;
		expect(body).toMatchObject({
			Name: 'backend',
			Internal: false,
			IPAM: { Config: [{ Subnet: '172.30.0.0/16', Gateway: '172.30.0.1' }] },
			Labels: { 'atc.managed': 'true' }
		});
	});

	// regression: a container whose start was refused stayed behind, stopped, under its name, and
	// the same create could not be tried again
	it('leaves no container behind when its start is refused', async () => {
		calls.length = 0;
		routes = [
			(req, _b, res) =>
				req.method === 'POST' && req.url?.startsWith('/containers/create')
					? (reply(res, 201, { Id: 'c'.repeat(64) }), true)
					: false,
			(req, _b, res) =>
				req.method === 'POST' && req.url?.endsWith('/start')
					? (reply(res, 500, { message: 'port is already allocated' }), true)
					: false,
			(req, _b, res) =>
				req.method === 'DELETE' && req.url?.startsWith('/containers/')
					? (reply(res, 204, {}), true)
					: false,
			(req, _b, res) =>
				req.url?.startsWith('/networks/atc')
					? (reply(res, 200, { Id: 'a', Name: 'atc' }), true)
					: false
		];
		const op = getOp('docker.container.create')!;
		const params = op.params.parse({
			name: 'web',
			image: 'nginx:1.27',
			network: 'other',
			start: true
		});
		await expect(op.handler(params as never, ctx)).rejects.toThrow('port is already allocated');
		expect(calls).toContain(`DELETE /containers/${'c'.repeat(64)}?force=true`);
	});
});

describe('docker ops that are cancelled half way', () => {
	const tuned = {
		Id: 'n1',
		Name: 'backend',
		Driver: 'bridge',
		Scope: 'local',
		Internal: false,
		EnableIPv6: true,
		Options: { 'com.docker.network.driver.mtu': '1400' },
		Labels: { team: 'shop' },
		IPAM: {
			Driver: 'default',
			Config: [{ Subnet: '172.30.0.0/16', Gateway: '172.30.0.1' }, { Subnet: 'fd00:30::/64' }]
		},
		Containers: {}
	};

	// regression: a new name made the network again without its subnet, IPv6 and MTU
	it('a network keeps its subnet, IPv6 and options when its name changes', async () => {
		calls.length = 0;
		routes = [
			...network(tuned),
			(req, _b, res) =>
				req.method === 'POST' && req.url === '/networks/create'
					? (reply(res, 201, { Id: 'n2' }), true)
					: false
		];
		await getOp('docker.network.update')!.handler(
			{ name: 'backend', newName: 'core', internal: true },
			ctx
		);
		expect(bodyOf(calls.find((c) => c.startsWith('POST /networks/create'))!)).toEqual({
			Name: 'core',
			Driver: 'bridge',
			Internal: true,
			EnableIPv6: true,
			CheckDuplicate: true,
			Options: {
				'com.docker.network.driver.mtu': '1400',
				'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1'
			},
			Labels: { team: 'shop', 'atc.managed': 'true' },
			IPAM: tuned.IPAM
		});
	});

	// regression: cancelled after the old network was deleted, nothing was sent any more
	it('a network deleted for a change that was cancelled comes back as it was', async () => {
		calls.length = 0;
		const ac = new AbortController();
		const [get, del, unused] = network(tuned) as [Route, Route, Route];
		routes = [
			get,
			unused,
			(req, b, res) => {
				const hit = del(req, b, res);
				// the panel gave up right after the old network went
				if (hit) ac.abort();
				return hit;
			},
			(req, _b, res) =>
				req.method === 'POST' && req.url === '/networks/create'
					? (reply(res, 201, { Id: 'n2' }), true)
					: false
		];
		await expect(
			withSignal(ac.signal, () =>
				getOp('docker.network.update')!.handler(
					{ name: 'backend', newName: 'core', internal: false },
					ctx
				)
			)
		).rejects.toMatchObject({ code: 'cancelled' });
		const made = calls.filter((c) => c.startsWith('POST /networks/create'));
		expect(made).toHaveLength(1);
		expect(bodyOf(made[0]!)).toMatchObject({
			Name: 'backend',
			EnableIPv6: true,
			Options: { 'com.docker.network.driver.mtu': '1400' },
			IPAM: tuned.IPAM
		});
	});

	const create = (): unknown =>
		getOp('docker.container.create')!.params.parse({
			name: 'web',
			image: 'nginx:1.27',
			network: 'other',
			start: true
		});
	it('a container whose start was cancelled is removed', async () => {
		calls.length = 0;
		const ac = new AbortController();
		routes = [
			(req, _b, res) =>
				req.method === 'POST' && req.url?.startsWith('/containers/create')
					? (reply(res, 201, { Id: 'c'.repeat(64) }), true)
					: false,
			(req) => {
				// never answered: the panel gives up while Docker starts it
				if (req.method !== 'POST' || !req.url?.endsWith('/start')) return false;
				ac.abort();
				return true;
			},
			(req, _b, res) =>
				req.method === 'DELETE' && req.url?.startsWith('/containers/')
					? (reply(res, 204, {}), true)
					: false
		];
		await expect(
			withSignal(ac.signal, () => getOp('docker.container.create')!.handler(create() as never, ctx))
		).rejects.toMatchObject({ code: 'cancelled' });
		expect(calls).toContain(`DELETE /containers/${'c'.repeat(64)}?force=true`);
	});

	it('a container made while the create was cancelled is removed, one that was there before is not', async () => {
		for (const [created, removed] of [
			[new Date().toISOString(), true],
			['2020-01-01T00:00:00Z', false]
		] as const) {
			calls.length = 0;
			const ac = new AbortController();
			routes = [
				(req) => {
					if (req.method !== 'POST' || !req.url?.startsWith('/containers/create')) return false;
					ac.abort();
					return true;
				},
				(req, _b, res) =>
					req.method === 'GET' && req.url === '/containers/web/json'
						? (reply(res, 200, {
								Id: 'w'.repeat(64),
								Created: created,
								State: { Status: 'created' }
							}),
							true)
						: false,
				(req, _b, res) =>
					req.method === 'DELETE' && req.url?.startsWith('/containers/')
						? (reply(res, 204, {}), true)
						: false
			];
			await expect(
				withSignal(ac.signal, () =>
					getOp('docker.container.create')!.handler(create() as never, ctx)
				)
			).rejects.toMatchObject({ code: 'cancelled' });
			expect(calls.some((c) => c.startsWith('DELETE /containers/'))).toBe(removed);
		}
	});
});

// regression: the cleanup looked for PostgreSQL's mark at the root of the volume only; from
// PostgreSQL 18 on the data is one level down, and MariaDB's was not looked for at all
describe('the cleanup of volumes nobody uses', () => {
	it('leaves the unnamed volumes that hold a database and says how many', async () => {
		const root = tempDir('atc-volumes-');
		const volume = (name: string, files: string[]) => {
			for (const f of files) {
				mkdirSync(join(root, name, f, '..'), { recursive: true });
				writeFileSync(join(root, name, f), '');
			}
			mkdirSync(join(root, name), { recursive: true });
			return { Name: name, Mountpoint: join(root, name), UsageData: { Size: 100, RefCount: 0 } };
		};
		const volumes = [
			volume('a'.repeat(64), ['18/docker/PG_VERSION', '18/docker/base/1']),
			volume('b'.repeat(64), ['PG_VERSION', 'base/1']),
			volume('c'.repeat(64), ['mysql/db.opt', 'ibdata1']),
			volume('d'.repeat(64), ['index.html']),
			volume('named', ['PG_VERSION', 'base/1']),
			// regression: the data of a stack that is stopped is in use by nobody just now
			volume('shop_data', ['index.html'])
		];
		calls.length = 0;
		routes = [
			(req, _b, res) =>
				req.method === 'GET' && (req.url === '/volumes' || req.url?.startsWith('/system/df'))
					? (reply(res, 200, { Volumes: volumes }), true)
					: false,
			(req, _b, res) =>
				req.method === 'DELETE' && req.url?.startsWith('/volumes/')
					? (reply(res, 204, {}), true)
					: false
		];
		const result = await getOp('docker.prune')!.handler(
			{
				what: 'volumes',
				names: volumes.map((v) => v.Name).filter((n) => n !== 'shop_data')
			} as never,
			ctx
		);
		expect(result).toMatchObject({ kept: 3, deleted: 2, reclaimedBytes: 200 });
		expect(calls.filter((c) => c.startsWith('DELETE')).sort()).toEqual([
			`DELETE /volumes/${'d'.repeat(64)}`,
			'DELETE /volumes/named'
		]);
		// nothing named, nothing removed
		calls.length = 0;
		await getOp('docker.prune')!.handler({ what: 'volumes' } as never, ctx);
		expect(calls.filter((c) => c.startsWith('DELETE') || c.startsWith('POST'))).toEqual([]);
	});
});

// regression: a Docker that did not answer was reported as "no such container", and old
// containers it still had were struck off the list
describe('an engine that does not answer', () => {
	it('is not taken for one that does not know the container', async () => {
		const { rawRequest } = await import('./docker-engine.ts');
		await expect(
			rawRequest('GET', '/x', { socketPath: join(tmpdir(), 'no-such-docker.sock') })
		).rejects.toMatchObject({ code: 'unavailable' });
	});
});
