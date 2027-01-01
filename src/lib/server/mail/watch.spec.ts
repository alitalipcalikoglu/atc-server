import { beforeEach, describe, expect, it, vi } from 'vitest';
const list = vi.hoisted(() => ({ listContainers: vi.fn() }));
vi.mock('#lib/server/docker/docker.js', async (real) => ({ ...(await real<object>()), ...list }));
import { type Db } from '#lib/server/db/index.js';
import { mailAccount, mailAlias, mailDomain } from '#lib/server/db/schema.js';
import { MAIL_STACK } from '#lib/shared/mail-stack.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { openEvents } from '#lib/server/notify/events.js';
import * as m from '#lib/paraglide/messages.js';
import { changeMail } from './store.js';
import { setSetting } from '#lib/server/settings.js';
import {
	evaluateMailboxes,
	evaluateMailServer,
	evaluateQueue,
	evaluateSending,
	MAIL_BURST,
	MAIL_STUCK,
	mailTurn
} from './watch.js';
import { testDb } from '#lib/server/db/db-testing.js';

const NOW = '2026-12-26T00:00:00.000Z';
const now = () => new Date(NOW);
let db: Db;
beforeEach(() => {
	db = testDb();
	setSetting('mail', { hostname: 'mail.a.test', enabled: true, cert: null }, db);
	db.insert(mailDomain).values({ domain: 'a.test', createdAt: NOW }).run();
	const box = { domain: 'a.test', passwordHash: 'h', createdAt: NOW };
	db.insert(mailAccount)
		.values([
			{ ...box, address: 'small@a.test', quotaMb: 10 },
			{ ...box, address: 'free@a.test', quotaMb: null }
		])
		.run();
	evaluateMailServer('running', { db, now });
});
const open = () =>
	openEvents(db)
		.map((e) => `${e.kind}:${e.key}:${e.severity}`)
		.sort();

describe('the watch on the mail server', () => {
	// regression: the sizes of the mailboxes came first, and when they could not be read neither the
	// senders nor the queue were looked at
	it('looks at the queue also when the mailboxes cannot be read', async () => {
		list.listContainers.mockResolvedValue([
			{
				name: 'mail',
				state: 'running',
				status: 'Up 2 hours (healthy)',
				composeProject: MAIL_STACK
			}
		]);
		const via = {
			call: (op: string) => {
				if (op === 'mail.boxes') return Promise.reject(new Error('boxes'));
				if (op === 'mail.sent') return Promise.resolve({ senders: [] });
				return Promise.resolve({ total: 9, stuck: MAIL_STUCK, messages: [] });
			}
		} as unknown as AgentLike;
		await expect(mailTurn(db, via)).rejects.toThrow('boxes');
		expect(open()).toEqual(['mail.queue:queue:warning']);
	});

	it('tells a stopped one at the second look, and not one that was switched off', () => {
		evaluateMailServer('stopped', { db, now });
		expect(open()).toEqual([]);
		// Docker did not answer: neither a second look nor good news
		evaluateMailServer(null, { db, now });
		evaluateMailServer('stopped', { db, now });
		expect(open()).toEqual(['mail.down:mail.a.test:critical']);
		evaluateMailServer(null, { db, now });
		expect(open()).toEqual(['mail.down:mail.a.test:critical']);
		changeMail({ enabled: false }, db);
		evaluateMailServer('off', { db, now });
		expect(open()).toEqual([]);
	});

	it('tells one that runs and does not work, and good news only once it works', () => {
		evaluateMailServer('unhealthy', { db, now });
		expect(open()).toEqual([]);
		evaluateMailServer('unhealthy', { db, now });
		expect(open()).toEqual(['mail.down:mail.a.test:critical']);
		expect(openEvents(db)[0].title).toBe(m.event_mail_unhealthy({ host: 'mail.a.test' }));
		// started again: not known to work yet
		evaluateMailServer('starting', { db, now });
		expect(open()).toHaveLength(1);
		evaluateMailServer('running', { db, now });
		expect(open()).toEqual([]);
		// one that starts and falls over again and again
		for (const s of ['stopped', 'starting', 'stopped'] as const) evaluateMailServer(s, { db, now });
		expect(open()).toHaveLength(1);
	});

	it('tells a certificate that was not renewed in time', () => {
		const cert = (day: string) =>
			changeMail({ cert: { source: 'authority', notAfter: `2027-01-${day}T00:00:00.000Z` } }, db);
		cert('20');
		evaluateMailServer('running', { db, now });
		expect(open()).toEqual([]);
		cert('01');
		evaluateMailServer('running', { db, now });
		expect(open()).toEqual(['mail.cert:mail.a.test:warning']);
		cert('31');
		evaluateMailServer('running', { db, now });
		expect(open()).toEqual([]);
	});

	it('tells a mailbox that fills up, never one without a limit', () => {
		const sizes = (mb: number) =>
			new Map(['small@a.test', 'free@a.test'].map((a) => [a, mb * 1024 * 1024]));
		evaluateMailboxes(sizes(8), { db, now });
		expect(open()).toEqual([]);
		evaluateMailboxes(sizes(9), { db, now });
		expect(open()).toEqual(['mail.full:small@a.test:warning']);
		evaluateMailboxes(sizes(10), { db, now });
		expect(open()).toEqual(['mail.full:small@a.test:critical']);
		evaluateMailboxes(sizes(1), { db, now });
		expect(open()).toEqual([]);
	});

	it('tells a mailbox that sends more than a person writes', () => {
		const sent = (recipients: number) =>
			evaluateSending([{ address: 'small@a.test', recipients }], { db, now });
		sent(MAIL_BURST - 1);
		expect(open()).toEqual([]);
		sent(MAIL_BURST);
		expect(open()).toEqual(['mail.burst:small@a.test:critical']);
		evaluateSending([], { db, now });
		expect(open()).toEqual([]);
	});

	it('tells mail that waits for hours, and not a single one', () => {
		evaluateQueue(MAIL_STUCK - 1, { db, now });
		expect(open()).toEqual([]);
		evaluateQueue(MAIL_STUCK, { db, now });
		expect(open()).toEqual(['mail.queue:queue:warning']);
		evaluateQueue(0, { db, now });
		expect(open()).toEqual([]);
	});

	it('adds up what a mailbox sends under its other names', () => {
		db.insert(mailAlias)
			.values({
				source: 'info@a.test',
				domain: 'a.test',
				target: 'b@elsewhere.test,small@a.test',
				createdAt: NOW
			})
			.run();
		const half = MAIL_BURST / 2;
		evaluateSending(
			[
				{ address: 'info@a.test', recipients: half },
				{ address: 'small@a.test', recipients: half },
				// a name the panel does not know is told as it is
				{ address: 'odd@a.test', recipients: MAIL_BURST }
			],
			{ db, now }
		);
		expect(open()).toEqual(['mail.burst:odd@a.test:critical', 'mail.burst:small@a.test:critical']);
		evaluateSending([{ address: 'postmaster@a.test', recipients: MAIL_BURST }], { db, now });
		// the first mailbox of the domain gets the mail of that name, and may sign in with it
		expect(open()).toHaveLength(1);
		expect(open()[0]).not.toContain('postmaster');
	});
});
