import { createSocket, type Socket } from 'node:dgram';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ port: 0, lookup: vi.fn() }));
// the real resolver, asking the test's own name server
vi.mock('node:dns/promises', async (actual) => {
	const dns = await actual<typeof import('node:dns/promises')>();
	class Resolver extends dns.Resolver {
		constructor(o?: ConstructorParameters<typeof dns.Resolver>[0]) {
			super(o);
			this.setServers([`127.0.0.1:${server.port}`]);
		}
	}
	return { ...dns, Resolver, lookup: server.lookup };
});

import {
	forgetResolverState,
	MAX_SYSTEM_LOOKUPS,
	NameError,
	nameLoad,
	parseHosts,
	resolverWorks,
	resolveName
} from './names.js';

/** What the name server does with a name: an address, "no such name", or nothing at all. */
let zone: (name: string) => string;
let asked: string[] = [];
let udp: Socket;

/** A DNS answer for the question in `q`: one A record, or NXDOMAIN; AAAA questions get no record. */
function answer(q: Buffer, name: string, address: string): Buffer {
	const end = 12 + name.length + 2 + 4;
	const head = Buffer.from(q.subarray(0, end));
	const isA = q.readUInt16BE(end - 4) === 1;
	head.writeUInt16BE(address === 'none' ? 0x8183 : 0x8180, 2);
	head.writeUInt16BE(isA && address !== 'none' ? 1 : 0, 6);
	head.writeUInt16BE(0, 8);
	head.writeUInt16BE(0, 10);
	if (!isA || address === 'none') return head;
	const record = Buffer.from([
		0xc0,
		12,
		0,
		1,
		0,
		1,
		0,
		0,
		0,
		60,
		0,
		4,
		...address.split('.').map(Number)
	]);
	return Buffer.concat([head, record]);
}
const nameIn = (q: Buffer): string => {
	const parts: string[] = [];
	for (let i = 12; q[i] > 0; i += q[i] + 1) parts.push(q.toString('latin1', i + 1, i + 1 + q[i]));
	return parts.join('.');
};

beforeAll(async () => {
	udp = createSocket('udp4');
	udp.on('message', (q, from) => {
		const name = nameIn(q);
		asked.push(name);
		const what = zone(name);
		if (what !== 'silent') udp.send(answer(q, name, what), from.port, from.address);
	});
	await new Promise<void>((done) => udp.bind(0, '127.0.0.1', done));
	server.port = udp.address().port;
});
afterAll(() => udp.close());
beforeEach(() => {
	asked = [];
	zone = () => '93.184.215.14';
	server.lookup.mockReset();
	forgetResolverState();
});
const reason = (p: Promise<unknown>) =>
	p.then(
		() => null,
		(e: unknown) => e as NameError
	);

describe('resolving a name', () => {
	it('gives the addresses, or says the name does not exist', async () => {
		await expect(resolveName('Site.Example.', { ms: 2000 })).resolves.toEqual(['93.184.215.14']);
		zone = () => 'none';
		const e = await reason(resolveName('gone.example', { ms: 2000 }));
		expect(e).toBeInstanceOf(NameError);
		expect(e?.unanswered).toBe(false);
	});

	// a name server that never answered held an uptime check or a notification far past its timeout
	it('gives up within the time, and says nobody answered', async () => {
		zone = () => 'silent';
		const started = Date.now();
		const e = await reason(resolveName('slow.example', { ms: 60 }));
		expect(Date.now() - started).toBeLessThan(1000);
		expect(e?.unanswered).toBe(true);
		expect(e?.message).toMatch(/took longer than 60 ms/);
	});

	// each timed-out lookup kept running behind its caller's back, and every later name waited for it
	it('frees its place in the line at once: 300 dead names do not hold up the next one', async () => {
		zone = (name) => (name.startsWith('dead') ? 'silent' : '93.184.215.14');
		const dead = Array.from({ length: 300 }, (_, i) =>
			reason(resolveName(`dead${i}.example`, { ms: 100, lane: 'checks' }))
		);
		expect((await Promise.all(dead)).every((e) => e?.unanswered)).toBe(true);
		await vi.waitFor(() => expect(nameLoad().checks).toEqual({ running: 0, waiting: 0 }), 10_000);
		const started = Date.now();
		await resolveName('fine.example', { ms: 5000, lane: 'checks' });
		// far from both ends: an answer takes a few milliseconds, a line that is still held the whole
		// time of the call. A bound near the first failed on a busy test machine
		expect(Date.now() - started).toBeLessThan(2500);
	});

	// a notification about dead names waited behind the checks of those names
	it('keeps a notification out of the line of the checks', async () => {
		zone = (name) => (name.startsWith('dead') ? 'silent' : '93.184.215.14');
		const dead = Array.from({ length: 100 }, (_, i) =>
			reason(resolveName(`dead${i}.example`, { ms: 3000, lane: 'checks' }))
		);
		const started = Date.now();
		await expect(resolveName('push.example', { ms: 5000, lane: 'panel' })).resolves.toHaveLength(1);
		// behind the checks it would take their three seconds; half of that leaves a busy machine room
		expect(Date.now() - started).toBeLessThan(1500);
		await Promise.all(dead);
	});

	it('asks once for callers that want the same name, and stops when told to', async () => {
		await Promise.all([1, 2, 3].map(() => resolveName('one.example', { ms: 2000 })));
		// the earlier test's unanswered names may still be asked for (retries): count this name only
		expect(asked.filter((n) => n === 'one.example')).toHaveLength(2); // A and AAAA
		zone = () => 'silent';
		const stop = new AbortController();
		const waiting = reason(resolveName('stop.example', { ms: 5000, signal: stop.signal }));
		setTimeout(() => stop.abort(), 30);
		expect((await waiting)?.message).toMatch(/given up/);
		await vi.waitFor(() => expect(nameLoad().panel).toEqual({ running: 0, waiting: 0 }));
	});

	it('leaves names without a dot to the system, a few at a time', async () => {
		const answers: (() => void)[] = [];
		server.lookup.mockImplementation(
			() => new Promise((ok) => answers.push(() => ok([{ address: '192.168.1.9', family: 4 }])))
		);
		const all = ['nas', 'printer', 'tv'].map((n) => resolveName(n, { ms: 2000 }));
		await vi.waitFor(() => expect(answers).toHaveLength(MAX_SYSTEM_LOOKUPS));
		expect(nameLoad().system).toEqual({ running: MAX_SYSTEM_LOOKUPS, waiting: 1 });
		while (answers.length) {
			answers.shift()?.();
			await new Promise((r) => setTimeout(r, 0));
		}
		expect((await Promise.all(all)).flat()).toEqual(Array(3).fill('192.168.1.9'));
		expect(asked).toEqual([]);
	});

	it('reads the hosts file first', async () => {
		expect(
			parseHosts('127.0.0.1 localhost a.test # b.test\n\n::1 localhost\n').get('localhost')
		).toEqual(['127.0.0.1', '::1']);
		await expect(resolveName('localhost', { ms: 2000 })).resolves.toContain('127.0.0.1');
		expect(server.lookup).not.toHaveBeenCalled();
	});
});

describe('whether this server can resolve names at all', () => {
	it('any answer is enough, silence is not', async () => {
		zone = () => 'none';
		await expect(resolverWorks()).resolves.toBe(true);
		forgetResolverState();
		zone = () => 'silent';
		await expect(resolverWorks()).resolves.toBe(false);
	});
});
