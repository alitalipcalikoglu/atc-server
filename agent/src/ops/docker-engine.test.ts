// Docker ops against a stand-in engine on a unix socket: what is left behind when Docker refuses a
// step half way.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const socketPath = join(mkdtempSync(join(tmpdir(), 'atc-engine-')), 'docker.sock');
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
			(req, _b, res) =>
				req.method === 'GET' && req.url === '/networks/backend'
					? (reply(res, 200, old), true)
					: false,
			(req, _b, res) =>
				req.method === 'DELETE' && req.url === '/networks/backend'
					? (reply(res, 204, {}), true)
					: false,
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
