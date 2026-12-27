// The mail server put back.
import {
	OTHER_KEY,
	state,
	mail,
	world,
	put,
	ROOT,
	db,
	saved,
	NOW,
	place,
	mailOf
} from './restore-item-testing.js';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { endInterruptedRestore } from './restore-journal.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { mailAccount, mailAlias, mailDomain, stack } from '#lib/server/db/schema.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { listAccounts, listAliases, listDomains } from '#lib/server/mail/store.js';
import { removeAccount } from '#lib/server/mail/edit.js';
import { holdMail } from '#lib/server/mail/turn.js';
import { AsyncResource } from 'node:async_hooks';

/** Made outside any restore: what runs in it is a stranger to the one at work. */
const stranger = new AsyncResource('stranger');
const outside = { run: <T>(work: () => T): T => stranger.runInAsyncScope(work) };

describe('the mail server', () => {
	const dir = () => `${state.root}/data/stacks/atc-mail`;
	beforeEach(() => {
		mail.switched = [];
		mail.during = () => Promise.resolve();
		world.project = 'atc-mail';
		mailOf(saved, OTHER_KEY);
		saved
			.insert(stack)
			.values({ name: 'atc-mail', dir: dir(), createdAt: NOW, updatedAt: NOW })
			.run();
		const source = { kind: 'stack', name: 'atc-mail', volumes: [], databases: [] };
		setSetting('docker_sources_enc', encryptSecret(JSON.stringify([source]), OTHER_KEY), saved);
		put(`${ROOT}${dir()}/compose.yaml`, 'compose of the backup');
	});

	it('comes back with its mailboxes and is started with files of this server', async () => {
		await place('docker', 'stack:atc-mail');
		expect(db.select().from(mailAccount).all()).toHaveLength(2);
		const s = getSetting('mail', db)!;
		expect(s).toMatchObject({ hostname: 'mail.a.test', enabled: true, cert: null });
		expect(decryptSecret(s.relay!.passwordEnc)).toBe('pw');
		expect(mail.switched).toEqual([true]);
	});

	/** What was made on this server after the backup. */
	const since = () => {
		db.insert(mailDomain)
			.values(['a.test', 'new.test'].map((domain) => ({ domain, createdAt: NOW })))
			.run();
		db.insert(mailAccount)
			.values({ address: 'yeni@new.test', domain: 'new.test', passwordHash: 'h', createdAt: NOW })
			.run();
		db.insert(mailAlias)
			.values({ source: 'x@a.test', domain: 'a.test', target: 'yeni@new.test', createdAt: NOW })
			.run();
		setSetting('mail_boxes_left', ['veli@b.test'], db);
	};
	const names = () => [
		listDomains(db).map((d) => d.domain),
		listAccounts(db).map((a) => a.address),
		listAliases(db).map((a) => a.source)
	];

	it('is as it was at the backup: what was made since has no mail in it and goes', async () => {
		since();
		await place('docker', 'stack:atc-mail');
		expect(names()).toEqual([['a.test', 'b.test'], ['ali@a.test', 'veli@b.test'], ['info@b.test']]);
		expect(getSetting('mail_boxes_left', db)).toBeUndefined();
	});

	// regression: the mail of a removed mailbox came back with the volume, and nobody knew of it
	it('goes on deleting what was still to be deleted at the backup', async () => {
		setSetting('mail_boxes_left', ['eski@b.test', 'veli@b.test'], saved);
		await place('docker', 'stack:atc-mail');
		expect(getSetting('mail_boxes_left', db)).toEqual(['eski@b.test']);
	});

	// regression: the restore had ended by then, and the failure was a line of its clean-up
	it('is taken back when the mail server does not start with the files of this server', async () => {
		since();
		const before = names();
		mail.during = () => Promise.reject(new Error('port 25 is taken'));
		await expect(place('docker', 'stack:atc-mail')).rejects.toThrow('port 25 is taken');
		expect(names()).toEqual(before);
	});

	// regression: ended without a fault, it passed for a helper that had done its work
	it('waits until the mail server runs, one that ended is not enough', async () => {
		mail.during = () => {
			world.says = { state: 'exited', status: 'Exited (0) 1 second ago' };
			setTimeout(() => (world.says = null), 300);
			return Promise.resolve();
		};
		await place('docker', 'stack:atc-mail');
		expect(world.says).toBeNull();
	});

	it('is taken back after a cut only when nothing else has the mail server', async () => {
		const cut = (item: string) =>
			setSetting(
				'restore_journal',
				{ item, startedAt: '2026-12-26T00:00:00.000Z', steps: [{ op: 'note', label: 'look' }] },
				db
			);
		const back = () => endInterruptedRestore({ db, agent: { call: state.call } as AgentLike });
		cut('place:docker:stack:atc-mail');
		await holdMail(async () => {
			await expect(outside.run(back)).rejects.toThrow(/geri yükleniyor|being restored/);
		});
		expect(await back()).toMatchObject({ failed: [], look: ['look'] });
		cut('place:docker:stack:other');
		await holdMail(async () => {
			expect(await outside.run(back)).toMatchObject({ look: ['look'] });
		});
	});

	it('lets nobody change a mailbox while it comes back', async () => {
		let said: unknown;
		mail.during = () =>
			new Promise((go) => {
				// from outside the restore, as a request is
				outside.run(() => {
					void removeAccount('ali@a.test', db)
						.catch((e: unknown) => (said = e))
						.finally(() => go(undefined));
				});
			});
		await place('docker', 'stack:atc-mail');
		expect(String(said)).toMatch(/yedekten geri yükleniyor|being restored/);
		expect(names()[1]).toContain('ali@a.test');
	});

	it('gives back what was made since when the restore fails', async () => {
		since();
		const before = names();
		world.failUp = 1;
		await expect(place('docker', 'stack:atc-mail')).rejects.toThrow();
		expect(names()).toEqual(before);
		expect(getSetting('mail_boxes_left', db)).toEqual(['veli@b.test']);
	});

	it('leaves no mailbox behind when it could not be started', async () => {
		world.failUp = 1;
		await expect(place('docker', 'stack:atc-mail')).rejects.toThrow();
		for (const t of [mailDomain, mailAccount, mailAlias, stack])
			expect(db.select().from(t).all()).toEqual([]);
		expect(getSetting('mail', db)).toBeUndefined();
		expect(mail.switched).toEqual([]);
	});
});
