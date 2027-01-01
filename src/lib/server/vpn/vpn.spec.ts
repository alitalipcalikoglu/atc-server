import { createPrivateKey, createPublicKey, diffieHellman } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { type Db } from '#lib/server/db/index.js';
import { generateCaddyConfig } from '#lib/server/caddy/config.js';
import { wgKey } from '#lib/shared/vpn.js';
import { deviceFileName } from '#lib/vpn.js';
import { allowedAddresses, strandedBy, vpnGuards, vpnNames } from './access.js';
import { wgKeyPair } from './keys.js';
import {
	addDevice,
	getRule,
	getVpn,
	listDevices,
	listRules,
	removeDevice,
	removeRule,
	ruleDevices,
	saveRule,
	setupVpn,
	updateVpn
} from './store.js';
import { testDb } from '#lib/server/db/db-testing.js';

// raw X25519 keys back into Node key objects, to prove the pair belongs together
const der = (raw: string, kind: 'private' | 'public') => {
	const prefix =
		kind === 'private' ? '302e020100300506032b656e04220420' : '302a300506032b656e032100';
	const buf = Buffer.concat([Buffer.from(prefix, 'hex'), Buffer.from(raw, 'base64')]);
	return kind === 'private'
		? createPrivateKey({ key: buf, format: 'der', type: 'pkcs8' })
		: createPublicKey({ key: buf, format: 'der', type: 'spki' });
};

let db: Db;
beforeEach(() => {
	db = testDb();
});

describe('vpn keys', () => {
	it('makes WireGuard key pairs that agree with each other', () => {
		const a = wgKeyPair();
		const b = wgKeyPair();
		expect(wgKey.safeParse(a.privateKey).success).toBe(true);
		expect(wgKey.safeParse(a.publicKey).success).toBe(true);
		const ab = diffieHellman({
			privateKey: der(a.privateKey, 'private'),
			publicKey: der(b.publicKey, 'public')
		});
		const ba = diffieHellman({
			privateKey: der(b.privateKey, 'private'),
			publicKey: der(a.publicKey, 'public')
		});
		expect(ab.equals(ba)).toBe(true);
	});
});

describe('vpn devices and rules', () => {
	it('hands out addresses after the server and drops a removed device from its rules', () => {
		const vpn = setupVpn(
			{ port: 51820, subnet: '10.88.0.0/24', endpoint: 'vpn.test', dns: true },
			db
		);
		const one = addDevice('Laptop', vpn, db)!;
		const two = addDevice('Phone', vpn, db)!;
		expect([one.device.address, two.device.address]).toEqual(['10.88.0.2', '10.88.0.3']);
		// the private key is handed out, never stored
		expect(JSON.stringify(listDevices(db))).not.toContain(one.privateKey);
		saveRule('site', 's1', [one.device.id, two.device.id], db);
		removeDevice(one.device.id, db);
		expect(ruleDevices(getRule('site', 's1', db)!)).toEqual([two.device.id]);
		expect(addDevice('Tablet', vpn, db)!.device.address).toBe('10.88.0.2');
	});

	it('lets nobody in while the VPN is off, and only the chosen enabled devices while on', () => {
		const vpn = setupVpn(
			{ port: 51820, subnet: '10.88.0.0/24', endpoint: 'vpn.test', dns: false },
			db
		);
		const one = addDevice('Laptop', vpn, db)!.device;
		const two = addDevice('Phone', vpn, db)!.device;
		const devices = listDevices(db);
		expect(allowedAddresses({ devices: null }, devices, vpn)).toEqual([one.address, two.address]);
		expect(allowedAddresses({ devices: JSON.stringify([two.id]) }, devices, vpn)).toEqual([
			two.address
		]);
		expect(allowedAddresses({ devices: null }, devices, updateVpn({ enabled: false }, db))).toEqual(
			[]
		);
	});
});

describe('vpn access', () => {
	const rule = (kind: 'site' | 'app' | 'ssh' | 'port' | 'panel', target: string) => ({
		id: `${kind}-${target}`,
		kind,
		target,
		devices: null,
		createdAt: ''
	});

	const dev = (id: string, address: string, enabled = true) => ({
		id,
		name: id,
		address,
		enabled,
		publicKey: '',
		pskEnc: '',
		createdAt: '',
		lastHandshakeAt: null,
		rxTotal: 0,
		txTotal: 0,
		rxSeen: 0,
		txSeen: 0
	});
	const on = { enabled: true };

	// regression: the last device could go while the panel and SSH were open to it alone
	it('names the ways in that a change would leave to nobody', () => {
		const vpn = setupVpn(
			{ port: 51820, subnet: '10.88.0.0/24', endpoint: 'vpn.test', dns: true },
			db
		);
		const one = addDevice('Laptop', vpn, db)!.device;
		const two = addDevice('Phone', vpn, db)!.device;
		const by = (change: Parameters<typeof strandedBy>[0], sshPorts = [22]) =>
			strandedBy(change, {
				rules: listRules(db),
				devices: listDevices(db),
				vpn: getVpn(db),
				sshPorts
			});
		expect(by({ all: true })).toEqual([]);
		saveRule('panel', '', null, db);
		saveRule('ssh', '', [one.id], db);
		expect(by({ all: true })).toEqual(['panel', 'ssh']);
		expect(by({ device: one.id })).toEqual(['ssh']);
		expect(by({ device: two.id })).toEqual([]);
		// regression: a rule for the port alone closed SSH and the panel as well, and was not counted
		removeRule('panel', '', db);
		removeRule('ssh', '', db);
		saveRule('port', '2222/tcp', [one.id], db);
		expect(by({ device: one.id })).toEqual([]);
		expect(by({ device: one.id }, [2222])).toEqual(['ssh']);
		saveRule('port', '443/tcp', null, db);
		expect(by({ all: true }, [2222])).toEqual(['panel', 'ssh']);
		saveRule('port', '443/udp', null, db);
		removeRule('port', '443/tcp', db);
		expect(by({ all: true })).toEqual([]);
		saveRule('ssh', '', [one.id], db);
		updateVpn({ enabled: false }, db);
		// nobody is let in already: the change takes nothing away
		expect(by({ device: one.id })).toEqual([]);
	});

	it('closes the ports behind VPN-only sites and apps to all but wg0', () => {
		const guards = vpnGuards({
			rules: [rule('app', 'a1'), rule('site', 'c'), rule('ssh', ''), rule('port', '9000/udp')],
			devices: [dev('d1', '10.88.0.2')],
			vpn: on,
			sites: [
				{ id: 's-app', kind: 'app', appId: 'a1', upstream: null, container: null },
				{ id: 'c', kind: 'container', appId: null, upstream: null, container: 'web' },
				{ id: 'pub', kind: 'proxy', appId: null, upstream: '127.0.0.1:7000', container: null }
			],
			apps: [{ id: 'a1', port: 3001 }],
			containers: [
				{
					name: 'web',
					ports: [
						{ host: 8080, proto: 'tcp' },
						{ host: null, proto: 'tcp' }
					]
				}
			],
			sshPorts: [2222]
		});
		expect(guards).toEqual([
			{ port: 3001, proto: 'tcp', via: 'host', devices: null },
			{ port: 2222, proto: 'tcp', via: 'host', devices: null },
			{ port: 9000, proto: 'udp', via: 'host', devices: null },
			{ port: 8080, proto: 'tcp', via: 'docker', devices: null }
		]);
	});

	// regression: a port, SSH, app or container rule for chosen devices let every device in
	it('lets in only the devices the rules guarding a port choose', () => {
		const only = (r: ReturnType<typeof rule>, ids: string[]) => ({
			...r,
			devices: JSON.stringify(ids)
		});
		const devices = [dev('d1', '10.88.0.2'), dev('d2', '10.88.0.3'), dev('d3', '10.88.0.4', false)];
		const guards = vpnGuards({
			rules: [
				only(rule('ssh', ''), ['d1', 'd3']),
				only(rule('port', '2222/tcp'), ['d2']),
				only(rule('site', 'c'), ['d2']),
				only(rule('port', '9000/udp'), [])
			],
			devices,
			vpn: on,
			sites: [{ id: 'c', kind: 'container', appId: null, upstream: null, container: 'web' }],
			apps: [],
			containers: [{ name: 'web', ports: [{ host: 8080, proto: 'tcp' }] }],
			sshPorts: [2222]
		});
		expect(guards).toEqual([
			// two rules on one port: the devices of both, a switched-off device not
			{ port: 2222, proto: 'tcp', via: 'host', devices: ['10.88.0.2', '10.88.0.3'] },
			{ port: 9000, proto: 'udp', via: 'host', devices: [] },
			{ port: 8080, proto: 'tcp', via: 'docker', devices: ['10.88.0.3'] }
		]);
		// the VPN off: nobody is let in, the ports stay closed
		const off = vpnGuards({
			rules: [rule('ssh', '')],
			devices,
			vpn: { enabled: false },
			sites: [],
			apps: [],
			containers: [],
			sshPorts: [22, 2022]
		});
		// every port sshd listens on is closed, not only one
		expect(off).toEqual([
			{ port: 22, proto: 'tcp', via: 'host', devices: [] },
			{ port: 2022, proto: 'tcp', via: 'host', devices: [] }
		]);
	});

	it('names VPN-only sites for the private DNS, a site of a VPN-only app included', () => {
		const names = vpnNames(
			[
				{ id: 's1', kind: 'app', appId: 'a1', domains: ['app.example.com'], enabled: true },
				{ id: 's2', kind: 'static', appId: null, domains: ['*.intra.example.com'], enabled: true },
				{ id: 's3', kind: 'static', appId: null, domains: ['public.example.com'], enabled: true }
			],
			[rule('app', 'a1'), rule('site', 's2'), rule('panel', '')],
			'panel.example.com'
		);
		expect(names).toEqual(['*.intra.example.com', 'app.example.com', 'panel.example.com']);
	});

	// the user's request: a VPN-only site answers 403 to everyone but the chosen VPN addresses
	it('gives Caddy a 403 route for everyone but the allowed VPN addresses', () => {
		const cfg = generateCaddyConfig(
			{ domain: 'panel.example.com', port: 3900, tls: true, vpn: [] },
			[
				{
					id: 'intra',
					domains: ['intra.example.com'],
					kind: 'static',
					root: '/srv',
					tls: 'auto',
					spa: false,
					enabled: true,
					vpn: ['10.88.0.2'],
					ownCert: true
				},
				{
					id: 'pub',
					domains: ['pub.example.com'],
					kind: 'static',
					root: '/srv',
					tls: 'auto',
					spa: false,
					enabled: true
				}
			]
		);
		const text = JSON.stringify(cfg);
		expect(text).toContain('"remote_ip":{"ranges":["10.88.0.2/32"]}');
		const server = (
			cfg as {
				apps: {
					http: {
						servers: {
							atc: {
								routes: { '@id': string; handle: unknown[] }[];
								automatic_https: { skip_certificates: string[] };
							};
						};
					};
				};
			}
		).apps.http.servers.atc;
		const pub = server.routes.find((r) => r['@id'] === 'site-pub')!;
		expect(JSON.stringify(pub)).not.toContain('remote_ip');
		// an empty list lets nobody in: the panel answers 403 to all until a device is chosen
		const panel = server.routes.find((r) => r['@id'] === 'panel')!;
		expect(JSON.stringify(panel)).toContain('"status_code":403');
		expect(server.automatic_https.skip_certificates).toEqual(['intra.example.com']);
	});
});

describe('deviceFileName', () => {
	it('keeps the base letters of marked ones and stays a valid tunnel name', () => {
		// regression: "Dizüstü" became "Diz-st.conf"
		expect(deviceFileName('Dizüstü')).toBe('Dizustu.conf');
		expect(deviceFileName('Işıl telefonu')).toBe('Isil-telefonu.conf');
		expect(deviceFileName('çok uzun bir cihaz adı')).toBe('cok-uzun-bir-ci.conf');
		expect(deviceFileName('***')).toBe('atc-vpn.conf');
	});
});
