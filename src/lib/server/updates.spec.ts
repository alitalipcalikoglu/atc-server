import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

vi.mock('./config.js', async () => {
	const actual = await vi.importActual<typeof import('./config.js')>('./config.js');
	return { config: { ...actual.config, APP_KEY: Buffer.alloc(32, 3).toString('base64') } };
});

const answer = vi.hoisted(() => ({ body: '' }));
vi.mock('./notify/safe-fetch.js', async () => {
	const actual =
		await vi.importActual<typeof import('./notify/safe-fetch.js')>('./notify/safe-fetch.js');
	return {
		...actual,
		// the real body cap on a canned answer
		safeFetch: (_url: string, init: { maxBytes?: number }) => {
			const cap = init.maxBytes ?? actual.RESPONSE_CAP;
			return Promise.resolve({
				status: 200,
				headers: new Headers(),
				text: answer.body.slice(0, cap),
				truncated: answer.body.length > cap
			});
		}
	};
});

import { createDb, MIGRATIONS_FOLDER } from './db/index.js';
import { notificationEvent } from './db/schema.js';
import {
	checkForUpdate,
	checksumAsset,
	compareVersions,
	getSource,
	isNewer,
	lastUpdate,
	peekUpdate,
	resetUpdateCache,
	runScheduledCheck,
	pickRelease,
	setSource,
	startUpdate,
	switchRelease,
	toReleaseInfo,
	updateStatus,
	listReleases,
	type AgentLike
} from './updates.js';

describe('updates', () => {
	let db: ReturnType<typeof createDb>;
	beforeEach(() => {
		db = createDb(':memory:');
		migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
	});

	it('compares versions and picks the newest non-draft release', () => {
		expect(compareVersions('1.2.3', 'v1.2.3')).toBe(0);
		expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
		expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBe(-1);
		expect(isNewer('0.1.1', '0.1.0')).toBe(true);
		expect(isNewer('0.1.0', '0.1.0')).toBe(false);
		const rel = (tag: string, extra: Partial<Parameters<typeof toReleaseInfo>[0]> = {}) => ({
			tag_name: tag,
			name: null,
			body: null,
			published_at: '2026-12-14T00:00:00Z',
			prerelease: false,
			draft: false,
			html_url: `https://github.com/x/y/releases/${tag}`,
			tarball_url: `https://api.github.com/repos/x/y/tarball/${tag}`,
			assets: [],
			...extra
		});
		const list = [
			rel('v1.0.0'),
			rel('v1.1.0-beta.1', { prerelease: true }),
			rel('v1.0.5'),
			rel('v2.0.0', { draft: true })
		];
		expect(pickRelease(list, false)?.tag_name).toBe('v1.0.5');
		expect(pickRelease(list, true)?.tag_name).toBe('v1.1.0-beta.1');
		const info = toReleaseInfo(
			rel('v1.0.5', {
				assets: [
					{
						name: 'atc-server-1.0.5.tar.gz',
						url: 'https://api.github.com/repos/x/y/releases/assets/1',
						browser_download_url:
							'https://github.com/x/y/releases/download/v1.0.5/atc-server-1.0.5.tar.gz',
						size: 10
					}
				]
			})
		);
		expect(info).toMatchObject({
			version: '1.0.5',
			downloadUrl: 'https://api.github.com/repos/x/y/releases/assets/1',
			signatureUrl: null
		});
		const asset = (name: string, id: number) => ({
			name,
			url: `https://api.github.com/repos/x/y/releases/assets/${id}`,
			browser_download_url: `https://github.com/x/y/releases/download/v1.0.6/${name}`,
			size: 10
		});
		expect(
			toReleaseInfo(
				rel('v1.0.6', {
					assets: [
						asset('atc-server-1.0.6.tar.gz', 1),
						asset('atc-server-1.0.6.tar.gz.sha256', 2),
						asset('atc-server-1.0.6.tar.gz.sig', 3)
					]
				})
			).signatureUrl
		).toBe('https://api.github.com/repos/x/y/releases/assets/3');
		// regression: a release also carries install.sh and its checksum; the first ".sha256" listed
		// was taken for the archive's, and the update refused the archive as changed
		expect(
			checksumAsset(
				rel('v1.0.7', {
					assets: [
						asset('install.sh', 4),
						asset('install.sh.sha256', 5),
						asset('install.sh.sig', 6),
						asset('atc-server-1.0.7.tar.gz', 1),
						asset('atc-server-1.0.7.tar.gz.sha256', 2),
						asset('atc-server-1.0.7.tar.gz.sig', 3)
					]
				})
			)?.url
		).toBe('https://api.github.com/repos/x/y/releases/assets/2');
		expect(checksumAsset(rel('v1.0.8', { assets: [asset('install.sh.sha256', 5)] }))).toBeNull();
	});

	// a release without a signature or checksum was downloaded and installed all the same
	it('starts no update of a release that is not signed or has no checksum', async () => {
		const calls: unknown[] = [];
		const a = { call: (op: string) => (calls.push(op), Promise.resolve({ ok: true, id: 'x' })) };
		const release = {
			version: '1.2.0',
			tag: 'v1.2.0',
			name: '',
			notes: '',
			publishedAt: '',
			prerelease: false,
			downloadUrl: 'https://api.github.com/repos/me/panel/releases/assets/9',
			sha256: 'a'.repeat(64),
			signatureUrl: null,
			htmlUrl: ''
		};
		await expect(startUpdate(release, { agent: a as never, db })).rejects.toThrow();
		await expect(
			startUpdate(
				{ ...release, sha256: null, signatureUrl: 'https://x.test/s.sig' },
				{ agent: a as never, db }
			)
		).rejects.toThrow();
		expect(calls).toEqual([]);
	});

	it('stores the source with an encrypted token that blank updates keep', () => {
		expect(getSource(db).repo).toBe('alitalipcalikoglu/atc-server');
		const s = setSource(
			{ repo: 'me/panel', token: 'ghp_secret', includePrerelease: true, autoCheck: true },
			db
		);
		expect(s.tokenEnc).not.toContain('ghp_secret');
		expect(
			setSource({ repo: 'me/panel', token: '', includePrerelease: false, autoCheck: false }, db)
				.tokenEnc
		).toBe(s.tokenEnc);
		expect(
			setSource({ repo: 'me/panel', token: null, includePrerelease: false, autoCheck: false }, db)
				.tokenEnc
		).toBeNull();
	});

	it('starts an update through the agent and remembers it', async () => {
		const calls: unknown[] = [];
		const a: AgentLike = {
			async call(op, params) {
				await Promise.resolve();
				calls.push({ op, params });
				if (op === 'panel.update.start') return { ok: true, id: 'u1' } as never;
				if (op === 'panel.update.status')
					return {
						id: 'u1',
						status: 'done',
						phase: 'verify',
						previous: '/p',
						release: '/r',
						error: null,
						at: 'now',
						log: ['x']
					} as never;
				return { current: '/r', releases: [] } as never;
			}
		};
		setSource({ repo: 'me/panel', token: 'tok', includePrerelease: false, autoCheck: true }, db);
		const r = await startUpdate(
			{
				version: '1.2.0',
				tag: 'v1.2.0',
				name: '',
				notes: '',
				publishedAt: '',
				prerelease: false,
				downloadUrl: 'https://api.github.com/repos/me/panel/releases/assets/9',
				sha256: 'a'.repeat(64),
				signatureUrl: 'https://api.github.com/repos/me/panel/releases/assets/10',
				htmlUrl: ''
			},
			{ agent: a, db }
		);
		expect(r.id).toBe('u1');
		expect(calls[0]).toEqual({
			op: 'panel.update.start',
			params: {
				source: {
					kind: 'url',
					url: 'https://api.github.com/repos/me/panel/releases/assets/9',
					sha256: 'a'.repeat(64),
					signatureUrl: 'https://api.github.com/repos/me/panel/releases/assets/10',
					token: 'tok',
					// the updater lists the releases in between when the target's key is not trusted yet
					chain: { repo: 'me/panel', version: '1.2.0', includePrerelease: false }
				}
			}
		});
		expect(lastUpdate(db)).toMatchObject({ id: 'u1', version: '1.2.0' });
		expect((await updateStatus('u1', { agent: a })).status).toBe('done');
		await switchRelease('/opt/atc-server/releases/1.1.0-x', { agent: a, db });
		expect(lastUpdate(db)).toMatchObject({ version: '1.1.0' });
		expect((await listReleases({ agent: a })).current).toBe('/r');
	});

	it('fakes the whole flow under the E2E flag', async () => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		const c = await checkForUpdate({ db });
		expect(c.updateAvailable).toBe(true);
		const { id } = await startUpdate(c.latest!, { db });
		expect((await updateStatus(id)).status).toBe('running');
		await new Promise((r) => setTimeout(r, 1700));
		expect((await updateStatus(id)).status).toBe('done');
		expect((await listReleases()).current).toContain('9.9.9');
	});

	it('reads a release list whose notes exceed the notification body cap', async () => {
		// regression: cut at 64 KB it failed with "Unterminated string in JSON at position 62191"
		delete process.env.ATC_E2E_FAKE_STATS;
		const release = (tag: string) => ({
			tag_name: tag,
			name: tag,
			body: 'ş'.repeat(50_000),
			published_at: '2026-12-16T00:00:00Z',
			prerelease: false,
			draft: false,
			html_url: 'https://github.com/a/b',
			tarball_url: 'https://api.github.com/t',
			assets: []
		});
		answer.body = JSON.stringify([release('v9.9.8'), release('v9.9.9')]);
		expect((await checkForUpdate({ db, force: true })).latest?.version).toBe('9.9.9');
		answer.body = JSON.stringify('x'.repeat(9 * 1024 * 1024));
		await expect(checkForUpdate({ db, force: true })).rejects.toThrow(/larger than expected/);
	});

	it('peeks at the last check without a network call and drops it when the source changes', async () => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		resetUpdateCache();
		expect(peekUpdate()).toBeNull();
		await checkForUpdate({ db });
		expect(peekUpdate()).toMatchObject({ updateAvailable: true, error: null });
		expect(peekUpdate()?.latest?.version).toBe('9.9.9');
		setSource({ repo: 'e2e/uptodate', includePrerelease: false, autoCheck: true }, db);
		expect(peekUpdate()).toBeNull();
		const c = await checkForUpdate({ db });
		expect(c.updateAvailable).toBe(false);
		expect(peekUpdate()?.updateAvailable).toBe(false);
		setSource({ repo: 'e2e/private', includePrerelease: false, autoCheck: true }, db);
		await expect(checkForUpdate({ db })).rejects.toThrow(/private/);
		expect(peekUpdate()?.error).toMatch(/private/);
	});

	it('remembers the last check across a restart', async () => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		resetUpdateCache({ db });
		await checkForUpdate({ db });
		// a restart loses the memory copy; the persisted one answers until the next check
		resetUpdateCache({ keepPersisted: true });
		expect(peekUpdate(db)).toMatchObject({ updateAvailable: true, error: null });
		expect(peekUpdate(db)?.latest?.version).toBe('9.9.9');
		resetUpdateCache({ db });
		expect(peekUpdate(db)).toBeNull();
	});

	it('ends the e2e/failing run rolled back', async () => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		setSource({ repo: 'e2e/failing', includePrerelease: false, autoCheck: true }, db);
		const c = await checkForUpdate({ db });
		const { id } = await startUpdate(c.latest!, { db });
		await new Promise((r) => setTimeout(r, 1700));
		expect(await updateStatus(id)).toMatchObject({ status: 'rolled_back' });
	});

	it('raises one notification per new version and none when auto-check is off', async () => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		const events = () =>
			db
				.select()
				.from(notificationEvent)
				.all()
				.filter((e) => e.kind === 'update.available');
		setSource({ repo: 'me/panel', includePrerelease: false, autoCheck: false }, db);
		await runScheduledCheck(db);
		expect(events()).toHaveLength(0);
		setSource({ repo: 'me/panel', includePrerelease: false, autoCheck: true }, db);
		await runScheduledCheck(db);
		await runScheduledCheck(db);
		expect(events()).toHaveLength(1);
		expect(events()[0]).toMatchObject({ key: '9.9.9', state: 'oneshot' });
		setSource({ repo: 'e2e/private', includePrerelease: false, autoCheck: true }, db);
		await expect(runScheduledCheck(db)).resolves.toBeUndefined();
	});
});
