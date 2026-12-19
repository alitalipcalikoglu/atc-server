import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakeAgent = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('#lib/server/agent/client.js', () => ({ agent: fakeAgent }));

import type { AgentLike } from '#lib/server/agent/client.js';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import { applyVpn, startVpnApply } from './apply.js';
import {
	addDevice,
	getVpn,
	listDevices,
	listRules,
	removeDevice,
	removeRule,
	saveRule,
	setupVpn,
	undoDevice,
	undoRule,
	undoSettings,
	updateVpn
} from './store.js';
import { follow } from '#lib/server/jobs.js';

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

const setup = () =>
	setupVpn({ port: 51820, subnet: '10.88.0.0/24', endpoint: 'vpn.test', dns: false }, db);

// an access rule written to the database and then refused by the firewall stayed in the panel: the
// page showed one policy, the server held another
describe('a VPN change that cannot be applied', () => {
	it('puts back exactly what the change touched', () => {
		const vpn = setup();
		const laptop = addDevice('Laptop', vpn, db)!.device;
		const phone = addDevice('Telefon', vpn, db)!.device;
		saveRule('port', '8080/tcp', [laptop.id, phone.id], db);
		// a rule changed, then put back
		let undo = undoRule('port', '8080/tcp', db);
		saveRule('port', '8080/tcp', [laptop.id], db);
		undo();
		expect(listRules(db).map((r) => r.devices)).toEqual([JSON.stringify([laptop.id, phone.id])]);
		// a rule removed, then back
		undo = undoRule('port', '8080/tcp', db);
		removeRule('port', '8080/tcp', db);
		undo();
		expect(listRules(db)).toHaveLength(1);
		// a new rule taken away again
		undo = undoRule('ssh', '', db);
		saveRule('ssh', '', null, db);
		undo();
		expect(listRules(db).map((r) => r.kind)).toEqual(['port']);
		// a device removed comes back with the rules that named it
		undo = undoDevice(phone.id, db);
		removeDevice(phone.id, db);
		undo();
		expect(listDevices(db).map((d) => d.id)).toEqual([laptop.id, phone.id]);
		expect(listRules(db)[0].devices).toContain(phone.id);
		// settings: only the fields the change set; another change made meanwhile stays
		undo = undoSettings(['port'], db);
		updateVpn({ port: 51999 }, db);
		updateVpn({ endpoint: 'other.test' }, db);
		undo();
		expect(getVpn(db)).toMatchObject({ port: 51820, endpoint: 'other.test' });
	});

	// stopped or failed half way, the server kept half of the new state
	it('applies the previous state again after putting the change back', async () => {
		const vpn = setup();
		const laptop = addDevice('Laptop', vpn, db)!.device;
		const peers: number[] = [];
		fakeAgent.call.mockImplementation((_op: string, params: OpParams<'vpn.apply'>) => {
			peers.push(params.peers.length);
			return peers.length === 1
				? Promise.reject(new Error('ufw: rule refused'))
				: Promise.resolve({ ok: true, active: true });
		});
		const undo = undoDevice(laptop.id, db);
		removeDevice(laptop.id, db);
		const caddy: string[] = [];
		const job = startVpnApply(db, {
			then: () => (caddy.push('caddy'), Promise.resolve()),
			undo
		});
		await expect(follow(job, () => undefined)).rejects.toThrow('ufw: rule refused');
		// the new state (no device) was refused; the previous one (the laptop) went back on
		expect(peers).toEqual([0, 1]);
		expect(caddy).toEqual(['caddy']);
		expect(listDevices(db)).toHaveLength(1);
		expect(job.lines).toContain('the previous state is applied');
	});
});
