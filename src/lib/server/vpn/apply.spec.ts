import { gate, settledNow } from '#lib/server/platform/turns-testing.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakeAgent = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: fakeAgent,
	agentOf: (deps: { agent?: unknown }) => deps.agent ?? fakeAgent
}));

import type { AgentLike } from '#lib/server/agent/client.js';
import { type Db } from '#lib/server/db/index.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import {
	applyVpn,
	removeVpn,
	applyVpnChecked,
	applyVpnSaid,
	guardedContainers,
	guardStandby,
	repairGuards,
	startVpnApply,
	vpnOnlyPorts
} from './apply.js';
import { app, auditLog, site } from '#lib/server/db/schema.js';
import { createApp } from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { releasePort, setAsideFor } from '#lib/server/host/host-ports.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import {
	addDevice,
	forgetVpn,
	changeDevice,
	changeRule,
	changeSettings,
	setDeviceEnabled,
	getVpn,
	listDevices,
	listRules,
	guardsMayStand,
	noteGuards,
	removeDevice,
	removeRule,
	saveRule,
	setupVpn,
	updateVpn
} from './store.js';
import { follow } from '#lib/server/platform/jobs.js';
import { testDb } from '#lib/server/db/db-testing.js';

let db: Db;
beforeEach(() => {
	db = testDb();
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
		let undo = changeRule(
			'port',
			'8080/tcp',
			() => saveRule('port', '8080/tcp', [laptop.id], db),
			db
		);
		undo();
		expect(listRules(db).map((r) => r.devices)).toEqual([JSON.stringify([laptop.id, phone.id])]);
		// a rule removed, then back
		undo = changeRule('port', '8080/tcp', () => removeRule('port', '8080/tcp', db), db);
		undo();
		expect(listRules(db)).toHaveLength(1);
		// a new rule taken away again
		undo = changeRule('ssh', '', () => saveRule('ssh', '', null, db), db);
		undo();
		expect(listRules(db).map((r) => r.kind)).toEqual(['port']);
		// a device removed comes back with the rules that named it
		undo = changeDevice(
			() => phone.id,
			() => removeDevice(phone.id, db),
			db
		);
		undo();
		expect(listDevices(db).map((d) => d.id)).toEqual([laptop.id, phone.id]);
		expect(listRules(db)[0].devices).toContain(phone.id);
		// settings: only the fields the change set; another change made meanwhile stays
		undo = changeSettings(['port'], () => updateVpn({ port: 51999 }, db), db);
		updateVpn({ endpoint: 'other.test' }, db);
		undo();
		expect(getVpn(db)).toMatchObject({ port: 51820, endpoint: 'other.test' });
	});

	// two admins changed the same rule: the first one's failed apply put its old value back over the
	// second one's newer change
	it('never undoes a newer change made to the same rule, device or setting meanwhile', () => {
		const vpn = setup();
		const laptop = addDevice('Laptop', vpn, db)!.device;
		const phone = addDevice('Telefon', vpn, db)!.device;
		saveRule('port', '8080/tcp', null, db);
		const first = changeRule(
			'port',
			'8080/tcp',
			() => saveRule('port', '8080/tcp', [laptop.id], db),
			db
		);
		const second = changeRule(
			'port',
			'8080/tcp',
			() => saveRule('port', '8080/tcp', [phone.id], db),
			db
		);
		first();
		expect(listRules(db)[0].devices).toBe(JSON.stringify([phone.id]));
		// the newer one's own undo still works
		second();
		expect(listRules(db)[0].devices).toBe(JSON.stringify([laptop.id]));
		const off = changeDevice(
			() => phone.id,
			() => setDeviceEnabled(phone.id, false, db),
			db
		);
		setDeviceEnabled(phone.id, true, db);
		off();
		expect(listDevices(db).find((d) => d.id === phone.id)?.enabled).toBe(true);
		const port = changeSettings(['port'], () => updateVpn({ port: 51999 }, db), db);
		updateVpn({ port: 51777 }, db);
		port();
		expect(getVpn(db)?.port).toBe(51777);
		// a device added and then removed by someone else is not added back
		let made = '';
		const add = changeDevice(
			() => made,
			() => (made = addDevice('Tablet', vpn, db)!.device.id),
			db
		);
		removeDevice(made, db);
		add();
		expect(listDevices(db).map((d) => d.name)).not.toContain('Tablet');
	});

	// regression: the rules of an apply under way landed after the removal had cleared them
	it('removes the VPN only once an apply under way is over, and an apply after it finds none', async () => {
		setup();
		const steps: string[] = [];
		const door = gate();
		fakeAgent.call.mockImplementation(async (op: string) => {
			steps.push(op);
			if (op === 'vpn.apply') await door.shut;
			steps.push(`${op} done`);
			return { active: true, configured: false, ok: true };
		});
		const under = applyVpn(db, fakeAgent);
		const gone = removeVpn(db, fakeAgent);
		const after = applyVpn(db, fakeAgent);
		await settledNow();
		expect(steps).toEqual(['vpn.apply']);
		door.open();
		await Promise.all([under, gone]);
		expect(await after).toBe(false);
		expect(steps.filter((s) => !s.endsWith('done'))).toEqual([
			'vpn.apply',
			'vpn.remove',
			'vpn.status'
		]);
	});

	// regression: with the last rule the apply went too: its port and name stayed closed
	it('knows that guards may stand until an apply without any rule', async () => {
		const vpn = setup();
		noteGuards(false);
		fakeAgent.call.mockResolvedValue({ active: true });
		saveRule('port', '8080/tcp', null, db);
		await applyVpn(db, fakeAgent);
		removeRule('port', '8080/tcp', db);
		expect(guardsMayStand()).toBe(true);
		fakeAgent.call.mockRejectedValueOnce(new Error('ufw'));
		await expect(applyVpn(db, fakeAgent)).rejects.toThrow('ufw');
		expect(guardsMayStand()).toBe(true);
		await applyVpn(db, fakeAgent);
		expect(guardsMayStand()).toBe(false);
		expect(vpn).toBeDefined();
	});

	// a first setup cut short: the panel forgot it, the server kept a half-made wg0 and its rules
	it('clears what a first setup cut short left on the server', async () => {
		setup();
		const ops: string[] = [];
		let configured = true;
		fakeAgent.call.mockImplementation((op: string) => {
			ops.push(op);
			if (op === 'vpn.apply') return Promise.reject(new Error('wg-quick: failed'));
			if (op === 'vpn.status') return Promise.resolve({ configured });
			if (op === 'vpn.remove') return ((configured = false), Promise.resolve({ ok: true }));
			return Promise.reject(new Error(op));
		});
		const job = startVpnApply(db, { undo: () => forgetVpn(db) });
		await expect(follow(job, () => undefined)).rejects.toThrow('wg-quick: failed');
		expect(ops).toEqual(['vpn.apply', 'vpn.status', 'vpn.remove']);
		// nothing left: the next apply (the one at start) leaves the server alone
		ops.length = 0;
		await applyVpn(db, fakeAgent);
		expect(ops).toEqual(['vpn.status']);
	});

	// regression: an apply that ended well was taken for rules that stand
	it('asks the server whether the guards stand after an apply', async () => {
		setup();
		let status: object = { unguarded: [], guardsKnown: true };
		let active = true;
		fakeAgent.call.mockImplementation((op: string) =>
			Promise.resolve(op === 'vpn.apply' ? { ok: true, active } : status)
		);
		await expect(applyVpnChecked(db, fakeAgent)).resolves.toBeUndefined();
		status = { unguarded: [{ port: 8080, proto: 'tcp' }], guardsKnown: true };
		await expect(applyVpnChecked(db, fakeAgent)).rejects.toThrow('8080/tcp');
		status = { unguarded: [], guardsKnown: false };
		await expect(applyVpnChecked(db, fakeAgent)).rejects.toThrow();
		// regression: with the firewall off the rules stand in files and hold nothing back
		status = { unguarded: [{ port: 8080, proto: 'tcp' }], firewallOff: true, guardsKnown: true };
		await expect(applyVpnChecked(db, fakeAgent)).rejects.toThrow(/duvar|firewall/i);
		status = { unguarded: [], shut: [{ port: 22, proto: 'tcp' }], guardsKnown: true };
		await expect(applyVpnChecked(db, fakeAgent)).rejects.toThrow('22/tcp');
		status = { unguarded: [], shut: [], firewallOff: false, guardsKnown: true };
		active = false;
		await expect(applyVpnChecked(db, fakeAgent)).rejects.toThrow('WireGuard');
	});

	// regression: rules emptied from outside the panel stayed gone until the VPN was saved again
	it('sets the guards again when somebody took them away, and leaves a firewall that is off', async () => {
		setup();
		let status: object = { unguarded: [{ port: 8080, proto: 'tcp' }], guardsKnown: true };
		let applies = 0;
		fakeAgent.call.mockImplementation((op: string) => {
			if (op === 'vpn.status') return Promise.resolve(status);
			applies++;
			status = { unguarded: [], guardsKnown: true };
			return Promise.resolve({ ok: true, active: true });
		});
		expect(await repairGuards(db, fakeAgent)).toBe(false);
		saveRule('port', '8080/tcp', null, db);
		expect(await repairGuards(db, fakeAgent)).toBe(true);
		expect(await repairGuards(db, fakeAgent)).toBe(false);
		status = { unguarded: [{ port: 8080, proto: 'tcp' }], firewallOff: true, guardsKnown: true };
		expect(await repairGuards(db, fakeAgent)).toBe(false);
		expect(applies).toBe(1);
		// regression: a device that was let in and found the port shut waited for somebody to look
		db.delete(auditLog).run();
		status = { unguarded: [], shut: [{ port: 8080, proto: 'tcp' }], guardsKnown: true };
		expect(await repairGuards(db, fakeAgent)).toBe(true);
		expect(applies).toBe(2);
		expect(db.select().from(auditLog).all()).toMatchObject([
			{ actor: 'system', action: 'vpn.guards.repair', detail: '{"ports":["8080/tcp"]}' }
		]);
	});

	it('names the ports only the VPN may reach', async () => {
		setup();
		expect(await vpnOnlyPorts(db)).toEqual([]);
		saveRule('port', '8080/tcp', null, db);
		saveRule('port', '9000/udp', null, db);
		expect(await vpnOnlyPorts(db)).toEqual(['8080/tcp', '9000/udp']);
	});

	// regression: a change of the VPN ended well whatever the server had in force after it
	it('ends a change with a warning when the guards do not stand or cannot be read', async () => {
		setup();
		let status: object | Error = { unguarded: [], guardsKnown: true };
		fakeAgent.call.mockImplementation((op: string) =>
			op === 'vpn.apply'
				? Promise.resolve({ ok: true, active: true })
				: status instanceof Error
					? Promise.reject(status)
					: Promise.resolve(status)
		);
		const change = async () => {
			const job = startVpnApply(db);
			await follow(job, () => undefined);
			return { ...(job.result as { warning?: string }), lines: job.lines.join('\n') };
		};
		expect((await change()).warning).toBeUndefined();
		status = {
			unguarded: [{ port: 8080, proto: 'tcp' }],
			shut: [{ port: 22, proto: 'tcp' }],
			guardsKnown: false
		};
		const said = await change();
		for (const part of ['8080/tcp', '22/tcp', 'okunamadı']) {
			expect(said.warning).toContain(part);
			expect(said.lines).toContain(part);
		}
		status = new Error('agent timeout');
		expect((await change()).warning).toContain('okunamadı');
		expect(await applyVpnSaid(db, fakeAgent)).toContain('okunamadı');
	});

	it('says after a change that failed what its way back left', async () => {
		const vpn = setup();
		const laptop = addDevice('Laptop', vpn, db)!.device;
		let applies = 0;
		let back: () => Promise<unknown> = () => Promise.resolve({ ok: true, active: true });
		fakeAgent.call.mockImplementation((op: string) =>
			op === 'vpn.status'
				? Promise.resolve({ unguarded: [{ port: 8080, proto: 'tcp' }] })
				: ++applies % 2
					? Promise.reject(new Error('ufw: rule refused'))
					: back()
		);
		const fail = () =>
			follow(startVpnApply(db, { undo: () => undefined }), () => undefined).then(
				() => '',
				(e: Error) => e.message
			);
		expect(await fail()).toMatch(/ufw: rule refused.*geri alındı.*8080\/tcp/);
		back = () => Promise.reject(new Error('wg-quick: failed'));
		expect(await fail()).toMatch(/ufw: rule refused.*uygulanamadı.*wg-quick: failed/);
		expect(listDevices(db).map((d) => d.id)).toEqual([laptop.id]);
	});

	// stopped or failed half way, the server kept half of the new state
	it('applies the previous state again after putting the change back', async () => {
		const vpn = setup();
		const laptop = addDevice('Laptop', vpn, db)!.device;
		const peers: number[] = [];
		fakeAgent.call.mockImplementation((op: string, params: OpParams<'vpn.apply'>) => {
			if (op === 'vpn.status') return Promise.resolve({ unguarded: [], guardsKnown: true });
			peers.push(params.peers.length);
			return peers.length === 1
				? Promise.reject(new Error('ufw: rule refused'))
				: Promise.resolve({ ok: true, active: true });
		});
		const undo = changeDevice(
			() => laptop.id,
			() => removeDevice(laptop.id, db),
			db
		);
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

describe('the container ports a VPN rule guards', () => {
	const addContainerSite = (container: string) =>
		db
			.insert(site)
			.values({
				id: `s-${container}`,
				name: container,
				domains: JSON.stringify([`${container.replace('/', '-')}.test`]),
				kind: 'container',
				container,
				containerPort: 80,
				createdAt: '2026-12-20T00:00:00.000Z',
				updatedAt: '2026-12-20T00:00:00.000Z'
			})
			.run();
	const containers = [
		// a compose service: the site keeps `<project>/<service>`, not the container's name
		{
			id: 'c1',
			name: 'shop-web-1',
			state: 'running',
			labels: { 'com.docker.compose.project': 'shop', 'com.docker.compose.service': 'web' },
			ports: [{ ip: '0.0.0.0', host: 8080, container: 80, proto: 'tcp' }]
		},
		// stopped: no live ports; the ones it is set up with open when it starts
		{ id: 'c2', name: 'wiki', state: 'exited', labels: {}, ports: [] }
	];

	// regression: a compose service's site never matched (by container name), and a stopped
	// container's ports were not guarded, so either opened to everyone on start
	it('finds a compose service by its reference and a stopped container by its set-up ports', async () => {
		addContainerSite('shop/web');
		addContainerSite('wiki');
		fakeAgent.call.mockImplementation((op: string) => {
			if (op === 'docker.containers') return Promise.resolve({ containers });
			if (op === 'docker.container.inspect')
				return Promise.resolve({
					ports: [{ ip: null, host: 8090, container: 80, proto: 'tcp' }]
				});
			return Promise.reject(new Error(`unexpected ${op}`));
		});
		expect(await guardedContainers(listSites(db))).toEqual([
			{ name: 'shop/web', ports: [containers[0].ports[0]] },
			{ name: 'wiki', ports: [{ ip: null, host: 8090, container: 80, proto: 'tcp' }] }
		]);
	});

	// regression: Docker not answering gave an empty list, and the apply took the guards off
	it('applies nothing when Docker does not give its containers', async () => {
		const vpn = setup();
		addContainerSite('wiki');
		saveRule('site', 's-wiki', null, db);
		const ops: string[] = [];
		fakeAgent.call.mockImplementation((op: string) => {
			ops.push(op);
			return op === 'docker.containers'
				? Promise.reject(new Error('docker: daemon not running'))
				: Promise.resolve({ ok: true, active: true });
		});
		expect(getVpn(db)).toBeTruthy();
		await expect(applyVpn(db, fakeAgent as AgentLike)).rejects.toThrow('daemon not running');
		expect(ops).not.toContain('vpn.apply');
		expect(vpn.enabled).toBe(true);
	});

	// regression: an SSH port nobody could read was taken for 22, so SSH on another port stayed open
	// to everyone while the page said "VPN only"
	it('applies nothing when the SSH ports are unknown, and guards every one when they are', async () => {
		setup();
		saveRule('ssh', '', null, db);
		let answer: () => Promise<unknown> = () => Promise.reject(new Error('agent away'));
		const applied: OpParams<'vpn.apply'>[] = [];
		fakeAgent.call.mockImplementation((op: string, p: OpParams<'vpn.apply'>) => {
			if (op === 'firewall.status') return answer();
			if (op === 'vpn.apply') applied.push(p);
			return Promise.resolve({ ok: true, active: true });
		});
		await expect(applyVpn(db, fakeAgent as AgentLike)).rejects.toThrow('agent away');
		answer = () => Promise.resolve({ rules: [], sshPorts: [] });
		await expect(applyVpn(db, fakeAgent as AgentLike)).rejects.toThrow('SSH portları okunamadı');
		expect(applied).toEqual([]);
		answer = () => Promise.resolve({ rules: [], sshPorts: [22, 2222] });
		await applyVpn(db, fakeAgent);
		expect(applied[0].guards.map((g) => g.port)).toEqual([22, 2222]);
	});
});

describe('the port a new release is tried on', () => {
	// regression: the app was open to VPN devices only, its new release to everyone for a minute
	it('is closed like the app itself before anything listens there, and opened after', async () => {
		const sent: OpParams<'vpn.apply'>['guards'][] = [];
		const a = {
			call: (op: string, p: OpParams<'vpn.apply'>) => {
				if (op === 'vpn.apply') sent.push(p.guards);
				return Promise.resolve({ active: true, guardsKnown: true, unguarded: [], shut: [] });
			}
		} as unknown as AgentLike;
		createApp(appInput.parse({ name: 'Shop', source: { kind: 'archive' }, script: 'i.js' }), db);
		setupVpn({ port: 51820, subnet: '10.88.0.0/24', endpoint: 'vpn.test', dns: false }, db);
		setAsideFor('shop', 4077, db);
		// open to everyone: nothing to close, and nobody is asked
		expect(await guardStandby('shop', db, a)).toBeNull();
		expect(sent).toEqual([]);
		saveRule('app', 'shop', null, db);
		const own = db.select().from(app).get()!.port;
		expect(await guardStandby('shop', db, a)).toBeNull();
		releasePort('shop', db);
		expect(await guardStandby('shop', db, a)).toBeNull();
		expect(sent.map((g) => g.map((x) => x.port))).toEqual([[own, 4077], [own]]);
		const away = { call: () => Promise.reject(new Error('the firewall is off')) };
		expect(await guardStandby('shop', db, away as unknown as AgentLike)).toContain('firewall');
		// regression: a rule for the port itself, or for a site that passes on to it, was not seen
		removeRule('app', 'shop', db);
		setAsideFor('shop', 4077, db);
		sent.length = 0;
		saveRule('port', `${own}/tcp`, [], db);
		expect(await guardStandby('shop', db, a)).toBeNull();
		expect(sent.map((g) => g.map((x) => [x.port, x.devices]))).toEqual([
			[
				[own, []],
				[4077, []]
			]
		]);
		releasePort('shop', db);
	});
});
