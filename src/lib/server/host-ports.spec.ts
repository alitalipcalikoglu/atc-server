import { createServer } from 'node:net';
import { expect, it } from 'vitest';
import { allocatePort } from './apps.js';
import { busyPorts } from './host-ports.js';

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
