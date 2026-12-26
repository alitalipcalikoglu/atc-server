import { createServer } from 'node:net';
import { beforeAll, expect, it, vi } from 'vitest';
import { allocatePort } from '#lib/server/apps/apps.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { appPorts, busyPorts, releasePort, reservePort } from './host-ports.js';

const held: { db: unknown } = vi.hoisted(() => ({ db: null }));
vi.mock('#lib/server/db/index.js', async (orig) => ({
	...(await orig<object>()),
	getDb: () => held.db
}));
beforeAll(() => {
	const db = createDb(':memory:');
	runMigrations(db);
	held.db = db;
});

it('gives stand-ins started at once a port each, which nobody else gets until it is released', async () => {
	// regression: a port was the deploy's only once something listened there
	const ids = ['a', 'b', 'c', 'd'];
	const ports = await Promise.all(ids.map((id) => reservePort(id)));
	expect(new Set(ports).size).toBe(4);
	expect(appPorts()).toEqual(ports);
	for (const id of ids) releasePort(id);
	expect(appPorts()).toEqual([]);
});

it('skips a port something else listens on, so a new app does not get it', async () => {
	// regression: only the panel's own apps counted; an app got the port of a service started by hand
	const first = allocatePort([]);
	const servers = [first, first + 1].map((port) => createServer().listen(port, '127.0.0.1'));
	await Promise.all(
		servers.map((s) => new Promise((r) => s.once('listening', r).once('error', r)))
	);
	try {
		const busy = await busyPorts([]);
		expect(busy).toEqual(expect.arrayContaining([first, first + 1]));
		expect(busy).not.toContain(allocatePort(busy));
	} finally {
		for (const s of servers) s.close();
	}
});
