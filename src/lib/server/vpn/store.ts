// What the panel keeps of the VPN: its setting (server key encrypted), the devices (public key and
// encrypted pre-shared key; a device's private key is never kept) and the "only through the VPN"
// rules.
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { vpnDevice, vpnRule } from '#lib/server/db/schema.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getSetting, setSetting, deleteSetting, type SettingValue } from '#lib/server/settings.js';
import { hostAddress, nextFreeAddress, VPN_MAX_DEVICES } from '#lib/shared/vpn.js';
import { wgKeyPair, wgPresharedKey } from './keys.js';

export type VpnSettings = SettingValue<'vpn'>;
export type VpnDeviceRow = typeof vpnDevice.$inferSelect;
export type VpnRuleRow = typeof vpnRule.$inferSelect;
export type VpnRuleKind = VpnRuleRow['kind'];

export const getVpn = (db: DbOrTx = getDb()): VpnSettings | undefined => getSetting('vpn', db);
export const vpnPrivateKey = (s: VpnSettings): string => decryptSecret(s.privateKeyEnc);
export const serverAddress = (s: Pick<VpnSettings, 'subnet'>): string => hostAddress(s.subnet, 1);

export function setupVpn(
	input: { port: number; subnet: string; endpoint: string; dns: boolean },
	db: Db = getDb()
): VpnSettings {
	const keys = wgKeyPair();
	const value: VpnSettings = {
		enabled: true,
		...input,
		privateKeyEnc: encryptSecret(keys.privateKey),
		publicKey: keys.publicKey
	};
	setSetting('vpn', value, db);
	return value;
}

export function updateVpn(
	patch: Partial<Pick<VpnSettings, 'enabled' | 'port' | 'endpoint' | 'dns'>>,
	db: Db = getDb()
): VpnSettings {
	const current = getVpn(db);
	if (!current) throw new Error('the VPN is not set up');
	const next = { ...current, ...patch };
	setSetting('vpn', next, db);
	return next;
}

/** Forgets the VPN entirely: its keys, devices and rules. */
export function forgetVpn(db: Db = getDb()): void {
	db.delete(vpnRule).run();
	db.delete(vpnDevice).run();
	deleteSetting('vpn', db);
}

export const listDevices = (db: DbOrTx = getDb()): VpnDeviceRow[] =>
	db.select().from(vpnDevice).orderBy(vpnDevice.createdAt).all();
export const getDevice = (id: string, db: Db = getDb()): VpnDeviceRow | undefined =>
	db.select().from(vpnDevice).where(eq(vpnDevice.id, id)).get();
export const devicePsk = (d: VpnDeviceRow): string => decryptSecret(d.pskEnc);

/** A new device; its private key is returned once (for the file and QR code) and not kept. */
export function addDevice(
	name: string,
	s: VpnSettings,
	db: Db = getDb()
): { device: VpnDeviceRow; privateKey: string; psk: string } | null {
	const used = listDevices(db).map((d) => d.address);
	if (used.length >= VPN_MAX_DEVICES) return null;
	const address = nextFreeAddress(s.subnet, used);
	if (!address) return null;
	const keys = wgKeyPair();
	const psk = wgPresharedKey();
	const device = {
		id: randomUUID(),
		name,
		publicKey: keys.publicKey,
		pskEnc: encryptSecret(psk),
		address,
		enabled: true,
		createdAt: new Date().toISOString()
	};
	const row = db.insert(vpnDevice).values(device).returning().get();
	return { device: row, privateKey: keys.privateKey, psk };
}

/** New keys for a device (a lost phone, a leaked file): the old file stops working. */
export function renewDevice(
	id: string,
	db: Db = getDb()
): { device: VpnDeviceRow; privateKey: string; psk: string } | null {
	const d = getDevice(id, db);
	if (!d) return null;
	const keys = wgKeyPair();
	const psk = wgPresharedKey();
	const device = { ...d, publicKey: keys.publicKey, pskEnc: encryptSecret(psk) };
	db.update(vpnDevice)
		.set({ publicKey: device.publicKey, pskEnc: device.pskEnc })
		.where(eq(vpnDevice.id, id))
		.run();
	return { device, privateKey: keys.privateKey, psk };
}

export const setDeviceEnabled = (id: string, enabled: boolean, db: Db = getDb()): void =>
	void db.update(vpnDevice).set({ enabled }).where(eq(vpnDevice.id, id)).run();

/** Removes a device and drops it from every rule that named it. */
export function removeDevice(id: string, db: Db = getDb()): void {
	db.delete(vpnDevice).where(eq(vpnDevice.id, id)).run();
	for (const r of listRules(db)) {
		const ids = ruleDevices(r);
		if (ids?.includes(id))
			db.update(vpnRule)
				.set({ devices: JSON.stringify(ids.filter((x) => x !== id)) })
				.where(eq(vpnRule.id, r.id))
				.run();
	}
}

export const listRules = (db: DbOrTx = getDb()): VpnRuleRow[] =>
	db.select().from(vpnRule).orderBy(vpnRule.createdAt).all();
export const getRule = (
	kind: VpnRuleKind,
	target: string,
	db: Db = getDb()
): VpnRuleRow | undefined =>
	db
		.select()
		.from(vpnRule)
		.where(and(eq(vpnRule.kind, kind), eq(vpnRule.target, target)))
		.get();

/** The device ids a rule lets in; null = every device. */
export function ruleDevices(r: Pick<VpnRuleRow, 'devices'>): string[] | null {
	if (r.devices === null) return null;
	try {
		const v: unknown = JSON.parse(r.devices);
		return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
	} catch {
		return [];
	}
}

export function saveRule(
	kind: VpnRuleKind,
	target: string,
	devices: string[] | null,
	db: Db = getDb()
): VpnRuleRow {
	const value = devices === null ? null : JSON.stringify([...new Set(devices)]);
	const existing = getRule(kind, target, db);
	if (existing) {
		db.update(vpnRule).set({ devices: value }).where(eq(vpnRule.id, existing.id)).run();
		return { ...existing, devices: value };
	}
	const row: VpnRuleRow = {
		id: randomUUID(),
		kind,
		target,
		devices: value,
		createdAt: new Date().toISOString()
	};
	db.insert(vpnRule).values(row).run();
	return row;
}

export const removeRule = (kind: VpnRuleKind, target: string, db: Db = getDb()): void =>
	void db
		.delete(vpnRule)
		.where(and(eq(vpnRule.kind, kind), eq(vpnRule.target, target)))
		.run();

/**
 * Whether the server may hold guards and private names of rules: set before an apply that has some.
 * With the last rule the apply after it was skipped too, and its port and name stayed as they were
 * until the panel started anew (audit 2026-12-26).
 */
let guards = false;
export const guardsMayStand = (): boolean => guards;
export const noteGuards = (some: boolean): void => void (guards = some);

// ---- undo ----------------------------------------------------------------------------------------
// A change is written first and applied after; when the apply fails or is stopped, its undo puts
// back what the change touched, and only while the change is still what is there: a newer change
// made to the same rule, device or setting meanwhile is the one that counts and is never undone.

/**
 * Runs `change` between two reads of what it touches; the undo puts the first read back only while
 * a read still equals the second (compared as JSON, in one synchronous step).
 */
function undoable<T>(read: () => T, change: () => void, put: (before: T) => void): () => void {
	const before = read();
	change();
	const after = JSON.stringify(read());
	return () => {
		if (JSON.stringify(read()) === after) put(before);
	};
}

/** Changes VPN settings; the undo puts the named ones back. */
export function changeSettings(
	keys: readonly (keyof VpnSettings)[],
	change: () => void,
	db: Db = getDb()
): () => void {
	const pick = () => {
		const v = getVpn(db);
		return v ? Object.fromEntries(keys.map((k) => [k, v[k]])) : null;
	};
	return undoable(pick, change, (before) => {
		const now = getVpn(db);
		if (before && now) setSetting('vpn', { ...now, ...before }, db);
	});
}

/** Changes a device (or adds it: `id` of the new one); the undo puts it back as it was or removes it. */
export function changeDevice(id: () => string, change: () => void, db: Db = getDb()): () => void {
	let key = '';
	const read = () => {
		const row = key ? (getDevice(key, db) ?? null) : null;
		const named = key
			? listRules(db)
					.filter((r) => ruleDevices(r)?.includes(key))
					.map((r) => r.id)
			: [];
		return { row, named };
	};
	// the id of a device that does not exist yet is known once the change made it
	let before: ReturnType<typeof read> | null = null;
	try {
		key = id();
		before = read();
	} catch {
		before = { row: null, named: [] };
	}
	change();
	key ||= id();
	const after = JSON.stringify(read());
	return () => {
		if (JSON.stringify(read()) !== after || !before) return;
		const { row, named } = before;
		db.transaction(() => {
			if (!row) {
				removeDevice(key, db);
				return;
			}
			db.insert(vpnDevice).values(row).onConflictDoUpdate({ target: vpnDevice.id, set: row }).run();
			for (const r of listRules(db)) {
				const ids = ruleDevices(r);
				if (named.includes(r.id) && ids && !ids.includes(key))
					db.update(vpnRule)
						.set({ devices: JSON.stringify([...ids, key]) })
						.where(eq(vpnRule.id, r.id))
						.run();
			}
		});
	};
}

/** Changes a rule; the undo puts it back as it was, or removes it when there was none. */
export function changeRule(
	kind: VpnRuleKind,
	target: string,
	change: () => void,
	db: Db = getDb()
): () => void {
	return undoable(
		() => getRule(kind, target, db) ?? null,
		change,
		(row) =>
			db.transaction(() => {
				removeRule(kind, target, db);
				if (row) db.insert(vpnRule).values(row).run();
			})
	);
}
