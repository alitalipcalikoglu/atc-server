import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', async () => {
	const actual = await vi.importActual<typeof import('../config.js')>('../config.js');
	return {
		config: {
			...actual.config,
			APP_KEY: Buffer.alloc(32, 9).toString('base64'),
			ORIGIN: 'https://panel.test'
		}
	};
});

import { createDb } from '../db/index.js';
import { notificationOutbox } from '../db/schema.js';
import {
	createChannel,
	deleteChannel,
	listChannels,
	publicConfig,
	testChannel,
	updateChannel
} from './index.js';
import { fakeSent } from './channels/index.js';
import { notify } from './events.js';
import { processOutbox } from './outbox.js';
import { sender } from './channels/index.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('notification channels', () => {
	let db: ReturnType<typeof createDb>;
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		db = testDb();
		fakeSent.length = 0;
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
	});

	it('stores configs encrypted, hides secrets and keeps them on blank updates', async () => {
		const ch = createChannel(
			{
				kind: 'telegram',
				name: 'Ops',
				config: {
					botToken: '123456789:ABCdefGHIjklMNOpqrSTUvwxYZ0123456789abc',
					chatId: '-100123'
				},
				events: ['*'],
				minSeverity: 'warning'
			},
			db
		);
		expect(ch.configEnc).not.toContain('123456789:ABC');
		expect(publicConfig(ch)).toEqual({
			botToken: null,
			botTokenSet: true,
			chatId: '-100123',
			silent: false
		});
		const upd = updateChannel(
			ch.id,
			{ config: { botToken: '', chatId: '-100999', silent: true }, name: 'Ops 2' },
			db
		);
		expect(publicConfig(upd)).toMatchObject({ botTokenSet: true, chatId: '-100999', silent: true });
		expect(upd.name).toBe('Ops 2');
		expect(() =>
			createChannel(
				{
					kind: 'webhook',
					name: 'x',
					config: { url: 'ftp://nope' },
					events: ['*'],
					minSeverity: 'info'
				},
				db
			)
		).toThrow();
		const r = await testChannel(ch.id, db);
		expect(r.ok).toBe(true);
		expect(fakeSent).toEqual([{ kind: 'telegram', title: 'Deneme bildirimi' }]);
		expect(listChannels(db)[0].lastOkAt).toBeTruthy();
		deleteChannel(ch.id, db);
		expect(listChannels(db)).toHaveLength(0);
	});

	// review: the test wrote down that the channel works, and the messages that had waited for hours
	// went on waiting: the next one found a channel that was not down
	it('sends what waited at a channel that was down once its test goes through', async () => {
		const config = { botToken: '123456789:ABCdefGHIjklMNOpqrSTUvwxYZ0123456789abc', chatId: '5' };
		const ch = createChannel(
			{ kind: 'telegram', name: 'T', config, events: ['*'], minSeverity: 'info' },
			db
		);
		notify('test', { severity: 'info', title: 'waited' }, { db });
		const later = new Date(Date.now() + 3 * 3_600_000).toISOString();
		db.update(notificationOutbox).set({ attempts: 3, nextAt: later }).run();
		await testChannel(ch.id, db);
		fakeSent.length = 0;
		await processOutbox(sender, { db });
		expect(fakeSent.map((s) => s.title)).toEqual(['waited']);
	});

	it('routes real events through the outbox to the fake sender', async () => {
		createChannel(
			{
				kind: 'ntfy',
				name: 'phone',
				config: { topic: 'atc-test-topic' },
				events: ['deploy.finished'],
				minSeverity: 'info'
			},
			db
		);
		notify('deploy.finished', { severity: 'info', title: 'shop deployed' }, { db });
		notify('backup.finished', { severity: 'info', title: 'ignored by filter' }, { db });
		const r = await processOutbox(sender, { db });
		expect(r).toEqual({ sent: 1, failed: 0, dead: 0 });
		expect(fakeSent).toEqual([{ kind: 'ntfy', title: 'shop deployed' }]);
	});
});
