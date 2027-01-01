import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	gitAccount,
	notificationChannel,
	pushSubscription,
	registryAccount,
	user
} from '#lib/server/db/schema.js';
import type { RestoreContext } from '#lib/server/backup/restore-context.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import * as m from '#lib/paraglide/messages.js';
import { PANEL_PARTS } from '#lib/restore.js';

const host = vi.hoisted(() => ({ synced: 0, refuse: false }));
vi.mock('#lib/server/docker/registry-accounts.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	syncRegistries: () => {
		host.synced++;
		return host.refuse && host.synced === 1
			? Promise.reject(new Error('the disk is full'))
			: Promise.resolve();
	}
}));

// what Caddy is given is its own tests' business
vi.mock('#lib/server/caddy/load.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	applyCaddy: () => Promise.resolve()
}));

import { panelPartSize, putRowsBack, restorePanelPart } from './restore-panel.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { PARTS } from '#lib/server/backup/restore-panel-parts.js';
import { getTableName } from 'drizzle-orm';

// regression: the parts below were the only ones no test ever put back
const open = () => {
	const db = testDb();
	return db;
};
let here = open();
let old = open();
type Step = {
	part: string;
	rows: Parameters<typeof putRowsBack>[1];
	changed: Parameters<typeof putRowsBack>[2];
};
const steps: Step[] = [];
let left: string[] = [];
/** Encrypted for this server: what the backup holds was encrypted with the key of the old one. */
const ctx = () =>
	({
		archive: {
			db: old,
			reveal: (v: string) => v,
			secret: (v: string) => v.replace('old-key', 'this-key')
		},
		db: here,
		emit: () => undefined,
		missing: left,
		undo: { saved: () => Promise.resolve(), write: (_: string, step: Step) => steps.push(step) }
	}) as unknown as RestoreContext;
const AT = '2026-01-02T03:04:05.000Z';
const times = { createdAt: AT, updatedAt: AT };

beforeEach(() => {
	here = open();
	old = open();
	steps.length = 0;
	host.synced = 0;
	host.refuse = false;
});

describe('records of the panel out of a backup', () => {
	const account = (id: string, tokenEnc: string) => ({
		id,
		login: id,
		tokenEnc,
		tokenKind: 'pat' as const,
		...times
	});

	it('writes Git accounts over their own, with tokens this server can read, and keeps the others', async () => {
		old
			.insert(gitAccount)
			.values([account('ali', 'old-key:a'), account('new', 'old-key:n')])
			.run();
		here
			.insert(gitAccount)
			.values([account('ali', 'stale'), account('own', 'mine')])
			.run();
		await restorePanelPart(ctx(), 'git');
		const rows = here.select().from(gitAccount).all();
		expect(Object.fromEntries(rows.map((r) => [r.id, r.tokenEnc]))).toEqual({
			ali: 'this-key:a',
			new: 'this-key:n',
			own: 'mine'
		});
		expect(panelPartSize('git', here)).toBe(3);
		expect(steps).toMatchObject([{ op: 'panel', part: 'git' }]);
	});

	const registry = (host: string, passwordEnc: string) => ({
		host,
		user: 'ali',
		passwordEnc,
		checkedAt: AT,
		...times
	});

	it('gives Docker the registry accounts it put back, and takes both back when that fails', async () => {
		old.insert(registryAccount).values(registry('ghcr.io', 'old-key:g')).run();
		here.insert(registryAccount).values(registry('ghcr.io', 'before')).run();
		host.refuse = true;
		await expect(restorePanelPart(ctx(), 'registries')).rejects.toThrow('the disk is full');
		// what the failed restore does with the step it wrote down
		const { part, rows, changed } = steps[0];
		await putRowsBack(part, rows, changed, here);
		expect(here.select().from(registryAccount).get()?.passwordEnc).toBe('before');
		// the old accounts were given to Docker again
		expect(host.synced).toBe(2);
		await restorePanelPart(ctx(), 'registries');
		expect(here.select().from(registryAccount).get()?.passwordEnc).toBe('this-key:g');
	});

	const channel = (id: string, more: object = {}) => ({
		id,
		kind: 'webhook' as const,
		name: id,
		configEnc: `old-key:${id}`,
		...times,
		...more
	});
	const person = (username: string) => ({ username, passwordHash: 'x', ...times });
	const browser = (id: string) => ({
		id,
		endpoint: `https://push.test/${id}`,
		p256dh: 'p',
		auth: 'a',
		createdAt: AT
	});

	it('leaves a channel its record on this server, and starts a new one without a record', async () => {
		old
			.insert(notificationChannel)
			.values([channel('hook', { lastError: 'then' }), channel('new', { lastOkAt: AT })])
			.run();
		here
			.insert(notificationChannel)
			.values(channel('hook', { configEnc: 'stale', lastError: 'now' }))
			.run();
		await restorePanelPart(ctx(), 'notifications');
		expect(here.select().from(notificationChannel).all()).toMatchObject([
			{ id: 'hook', configEnc: 'this-key:hook', lastError: 'now' },
			{ id: 'new', configEnc: 'this-key:new', lastOkAt: null, lastError: null }
		]);
	});

	it('brings the browsers along with the key they are subscribed to, or neither', async () => {
		setSetting('vapid_keys_enc', 'old-key:pair', old);
		setSetting('heartbeat_url_enc', 'old-key:beat', old);
		old.insert(pushSubscription).values(browser('phone')).run();
		await restorePanelPart(ctx(), 'notifications');
		expect(getSetting('vapid_keys_enc', here)).toBe('this-key:pair');
		expect(getSetting('heartbeat_url_enc', here)).toBe('this-key:beat');
		expect(here.select().from(pushSubscription).all()).toHaveLength(1);

		// one of an account goes to the administrator of the same name, who has another number here
		here = open();
		old
			.insert(user)
			.values([person('ali'), person('veli')])
			.run();
		here
			.insert(user)
			.values([person('can'), person('veli')])
			.run();
		const ofOld = (name: string) =>
			old
				.select()
				.from(user)
				.all()
				.find((u) => u.username === name)!;
		old
			.insert(pushSubscription)
			.values([
				{ ...browser('ali'), userId: ofOld('ali').id },
				{ ...browser('veli'), userId: ofOld('veli').id }
			])
			.run();
		await restorePanelPart(ctx(), 'notifications');
		const veli = here
			.select()
			.from(user)
			.all()
			.find((u) => u.username === 'veli')!;
		expect(
			here
				.select()
				.from(pushSubscription)
				.all()
				.map((s) => [s.id, s.userId])
		).toEqual([
			['phone', null],
			['veli', veli.id]
		]);

		here = open();
		setSetting('vapid_keys_enc', 'own', here);
		setSetting('heartbeat_url_enc', 'own', here);
		left = [];
		await restorePanelPart(ctx(), 'notifications');
		expect(getSetting('vapid_keys_enc', here)).toBe('own');
		// regression: the browsers of the backup were passed over without a word
		expect(left).toEqual([m.restore_missing_push({ count: 3 })]);
		expect(getSetting('heartbeat_url_enc', here)).toBe('own');
		expect(here.select().from(pushSubscription).all()).toEqual([]);
	});

	// regression: neither was in any part: a server that was moved lost them without a word
	it('brings the options of the web server and the target of the audit log', async () => {
		setSetting('caddy_options', { email: 'a@example.test', headers: ['x_token'] }, old);
		const target = {
			...{ kind: 'https' as const, url: 'https://log.example.test', host: '', port: 0 },
			...{ tls: true, allowPrivate: false, tokenEnc: 'old-key:t', ca: null }
		};
		setSetting('audit_export', target, old);
		setSetting('audit_export_state', { sent: 900, at: AT, error: null, since: null }, old);
		await restorePanelPart(ctx(), 'dns');
		// (what follows is of the running panel)
		PARTS.settings.copy(ctx().archive, here, []);
		expect(getSetting('caddy_options', here)).toEqual({
			email: 'a@example.test',
			headers: ['x_token']
		});
		expect(getSetting('audit_export', here)).toMatchObject({ ...target, tokenEnc: 'this-key:t' });
		// what was sent there is a number of the other server's log
		expect(getSetting('audit_export_state', here)).toMatchObject({ sent: 0, since: null });
	});

	it('takes a backup that holds nothing of a part', async () => {
		for (const part of PANEL_PARTS) expect(panelPartSize(part, old), part).toBe(0);
		await restorePanelPart(ctx(), 'git');
		await restorePanelPart(ctx(), 'notifications');
		expect(here.select().from(gitAccount).all()).toEqual([]);
	});
});

describe('the parts of the records', () => {
	it('each table and setting belongs to one part, and every part has something to count', () => {
		const parts = Object.values(PARTS);
		const tables = parts.flatMap((p) => p.tables.map((t) => getTableName(t.table)));
		expect(new Set(tables).size).toBe(tables.length);
		const settings = parts.flatMap((p) => p.settings);
		expect(new Set(settings).size).toBe(settings.length);
		for (const [name, p] of Object.entries(PARTS)) {
			expect(p.tables.length + (p.countedSettings?.length ?? 0), name).toBeGreaterThan(0);
			expect(p.counted ?? 0, name).toBeLessThanOrEqual(p.tables.length);
		}
	});
});
