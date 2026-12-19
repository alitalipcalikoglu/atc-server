import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import { applyVpn } from './apply.js';
import { addDevice, setupVpn } from './store.js';

let db: Db;
beforeEach(() => {
	db = createDb(':memory:');
	runMigrations(db);
});

// two applies at once (a device added while the settings were saved): the older one, built from the
// devices before the change, could land last and drop the new device from wg0
describe('vpn apply', () => {
	it('applies one at a time, each with the state of its turn', async () => {
		const vpn = setupVpn(
			{ port: 51820, subnet: '10.88.0.0/24', endpoint: 'vpn.test', dns: false },
			db
		);
		addDevice('Laptop', vpn, db);
		let running = 0;
		let overlap = false;
		const landed: number[] = [];
		const delays = [40, 5];
		const a: AgentLike = {
			async call(op, params) {
				running++;
				if (running > 1) overlap = true;
				await new Promise((r) => setTimeout(r, delays.shift() ?? 5));
				running--;
				landed.push((params as OpParams<'vpn.apply'>).peers.length);
				return { ok: true, active: true } as never;
			}
		};
		const first = applyVpn(db, a);
		addDevice('Telefon', vpn, db);
		const second = applyVpn(db, a);
		await Promise.all([first, second]);
		expect(overlap).toBe(false);
		// what is on the server in the end has both devices
		expect(landed.at(-1)).toBe(2);
	});
});
