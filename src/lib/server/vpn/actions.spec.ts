// The forms of the VPN: what each refuses before anything changes, above all what would shut the one
// who asks out (before: only the browser tests walked them).
import type { RequestEvent } from '@sveltejs/kit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({
	db: null as Db | null,
	applied: 0,
	fails: false,
	foreign: false,
	firewall: true,
	sshPorts: [22],
	peers: [] as { publicKey: string; latestHandshake: number }[]
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({ audit: () => undefined }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('#lib/server/config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 7).toString('base64')
	}
}));
vi.mock('#lib/server/security/security.js', () => ({
	firewallStatus: () => Promise.resolve({ active: state.firewall, sshPorts: state.sshPorts })
}));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: () => Promise.resolve({ installed: true, foreign: state.foreign, peers: state.peers })
	}
}));
vi.mock('./apply.js', () => ({
	removeVpn: () => Promise.resolve(),
	startVpnApply: (_db: Db, { undo }: { undo: () => void }) =>
		startJob('vpn.apply', () => {
			state.applied++;
			if (!state.fails) return Promise.resolve({});
			undo();
			return Promise.reject(new Error('the server refused'));
		})
}));

import * as actions from './actions.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { resetJobs, startAnyJob as startJob } from '#lib/server/platform/jobs.js';
import {
	addDevice,
	forgetVpn,
	getVpn,
	listDevices,
	listRules,
	saveRule,
	setupVpn
} from './store.js';

const post = (fields: Record<string, string>, from = '127.0.0.1') =>
	({
		locals: { user: { username: 'admin' } },
		url: new URL('http://x/server'),
		request: new Request('http://x/server', { method: 'POST', body: new URLSearchParams(fields) }),
		getClientAddress: () => from
	}) as unknown as RequestEvent;
const setup = { port: '51820', subnet: '10.88.0.0/24', endpoint: '8.8.8.8', dns: 'true' };
type Name = Exclude<keyof typeof actions, 'vpnActions' | 'VPN_INSTALL_JOB' | 'installVpn'>;
const send = (name: Name, fields: Record<string, string>, from?: string) =>
	Promise.resolve(actions[name](post(fields, from)));

let laptop: ReturnType<typeof listDevices>[number];
beforeEach(() => {
	Object.assign(state, {
		db: testDb(),
		applied: 0,
		fails: false,
		foreign: false,
		firewall: true,
		sshPorts: [22],
		peers: []
	});
	const vpn = setupVpn({ port: 51820, subnet: '10.88.0.0/24', endpoint: '8.8.8.8', dns: true });
	laptop = addDevice('Laptop', vpn)!.device;
});
afterEach(() => resetJobs());

describe('the forms of the VPN', () => {
	it.each([
		['vpnSetupAction', setup],
		['vpnSetupAction', { ...setup, subnet: '8.8.8.0/24' }],
		['vpnSetupAction', { ...setup, endpoint: '192.168.1.2' }],
		['vpnSettingsAction', { port: '0', endpoint: '8.8.8.8', dns: 'true' }],
		['vpnDeviceAddAction', { name: 'Laptop' }],
		['vpnDeviceAddAction', { name: 'a/b' }],
		['vpnDeviceRemoveAction', { id: '00000000-0000-4000-8000-000000000000' }],
		['vpnDeviceRenewAction', { id: 'not an id' }],
		['vpnRuleSaveAction', { kind: 'site', target: 'none', devices: 'all' }],
		['vpnRuleSaveAction', { kind: 'app', target: 'none', devices: 'all' }],
		['vpnRuleSaveAction', { kind: 'port', port: '70000', devices: 'all' }],
		['vpnRuleSaveAction', { kind: 'port', port: '9000', devices: 'unknown' }]
	] as [Name, Record<string, string>][])('%s refuses %o', async (name, fields) => {
		expect(await send(name, fields)).toMatchObject({ ok: false });
		expect([state.applied, listDevices().length, listRules().length]).toEqual([0, 1, 0]);
	});

	it('sets none up beside a wg0 the panel did not make', async () => {
		forgetVpn();
		state.foreign = true;
		expect(await send('vpnSetupAction', setup)).toMatchObject({ ok: false });
		expect([getVpn(), state.applied]).toEqual([undefined, 0]);
		state.foreign = false;
		expect(await send('vpnSetupAction', setup)).toMatchObject({ ok: true });
	});

	it('hands the file of a new device out once, and forgets the device when the server refuses it', async () => {
		const made = await send('vpnDeviceAddAction', { name: 'Telefon' });
		expect(made).toMatchObject({ ok: true, file: { name: 'Telefon' } });
		expect(listDevices()).toHaveLength(2);
		state.fails = true;
		expect(await send('vpnDeviceAddAction', { name: 'Tablet' })).toMatchObject({ ok: false });
		expect(listDevices().map((d) => d.name)).toEqual(['Laptop', 'Telefon']);
	});

	it('closes no port with the firewall off, it would only look closed', async () => {
		const rule = { kind: 'port', port: '9000', proto: 'tcp', devices: 'all' };
		state.firewall = false;
		expect(await send('vpnRuleSaveAction', rule)).toMatchObject({ ok: false });
		state.firewall = true;
		expect(await send('vpnRuleSaveAction', rule)).toMatchObject({ ok: true, target: '9000/tcp' });
	});

	// regression: a rule for port 22 or 443 went past the look that keeps the asker from shutting
	// themselves out, and 443 took every site off the internet
	it('sends the ports of SSH and of the panel to the kinds of rule that are theirs', async () => {
		const rule = (port: string, proto = 'tcp') =>
			send('vpnRuleSaveAction', { kind: 'port', port, proto, devices: 'all' }, laptop.address);
		for (const port of ['22', '80', '443'])
			expect(await rule(port), port).toMatchObject({
				ok: false,
				fieldErrors: { port: expect.stringContaining(port) as string }
			});
		expect(listRules()).toEqual([]);
		state.sshPorts = [2222];
		expect(await rule('2222')).toMatchObject({ ok: false });
		expect(await rule('22')).toMatchObject({ ok: true });
		expect(await rule('443', 'udp')).toMatchObject({ ok: true });
		// not known where SSH is: the usual place counts
		state.sshPorts = [];
		expect(await rule('22')).toMatchObject({ ok: false });
	});

	it('closes the panel only for one who comes over the VPN, SSH also while a device is connected', async () => {
		const panel = { kind: 'panel', devices: 'all' };
		const ssh = { kind: 'ssh', devices: 'all' };
		expect(await send('vpnRuleSaveAction', panel)).toMatchObject({ ok: false });
		expect(await send('vpnRuleSaveAction', ssh)).toMatchObject({ ok: false });
		expect(await send('vpnRuleSaveAction', panel, laptop.address)).toMatchObject({ ok: true });
		state.peers = [{ publicKey: laptop.publicKey, latestHandshake: Math.floor(Date.now() / 1000) }];
		expect(await send('vpnRuleSaveAction', ssh)).toMatchObject({ ok: true });
	});

	it('keeps the last device the panel lets in, and the VPN with it', async () => {
		saveRule('panel', '', null);
		const id = laptop.id;
		for (const [name, fields] of [
			['vpnDeviceRemoveAction', { id }],
			['vpnDeviceRenewAction', { id }],
			['vpnDeviceEnabledAction', { id, enabled: 'false' }],
			['vpnEnabledAction', { enabled: 'false' }],
			['vpnSettingsAction', { port: '51821', endpoint: '8.8.8.8', dns: 'true' }]
		] as [Name, Record<string, string>][])
			expect(await send(name, fields), name).toMatchObject({ ok: false });
		expect(state.applied).toBe(0);
		expect(await send('vpnRuleRemoveAction', { kind: 'panel' })).toMatchObject({ ok: true });
		expect(await send('vpnDeviceRemoveAction', { id })).toMatchObject({ ok: true });
	});

	it('puts the settings back when the server refuses them', async () => {
		state.fails = true;
		const fields = { port: '51821', endpoint: '1.1.1.1', dns: 'false' };
		expect(await send('vpnSettingsAction', fields)).toMatchObject({ ok: false });
		expect(getVpn()).toMatchObject({ port: 51820, endpoint: '8.8.8.8', dns: true });
	});
});
