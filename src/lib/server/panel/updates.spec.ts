import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/config.js', async () => {
	const actual =
		await vi.importActual<typeof import('#lib/server/config.js')>('#lib/server/config.js');
	return { config: { ...actual.config, APP_KEY: Buffer.alloc(32, 3).toString('base64') } };
});

type Canned = { status: number; text: string; location?: string };
type Answers = {
	body: string;
	/** Answers of single addresses; every other one gets `body`. */
	at: Record<string, Canned | undefined>;
	asked: { url: string; headers: Record<string, string> }[];
};
const answer = vi.hoisted((): Answers => ({ body: '', at: {}, asked: [] }));
vi.mock('#lib/server/platform/safe-fetch.js', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/platform/safe-fetch.js')>(
		'#lib/server/platform/safe-fetch.js'
	);
	return {
		...actual,
		// the real body cap on a canned answer
		safeFetch: (
			url: string,
			init: { maxBytes?: number; redirects?: string; headers?: Record<string, string> },
			policy: { hostSuffixes?: string[] }
		) => {
			answer.asked.push({ url, headers: init.headers ?? {} });
			const own = answer.at[url];
			if (own) {
				const host = new URL(url).hostname;
				if (!policy.hostSuffixes?.some((s) => host === s || host.endsWith(`.${s}`)))
					return Promise.reject(new Error(`host ${host} is not allowed`));
				// as the real one: a redirect is an error unless the caller asks for it
				if (own.location && init.redirects !== 'return')
					return Promise.reject(new Error(`redirect to ${own.location} refused`));
				return Promise.resolve({
					status: own.status,
					headers: new Headers(own.location ? { location: own.location } : {}),
					text: own.text
				});
			}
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

import { createDb } from '#lib/server/db/index.js';
import { notificationEvent } from '#lib/server/db/schema.js';
import {
	checkForUpdate,
	checksumAsset,
	getSource,
	isNewer,
	lastUpdate,
	peekUpdate,
	removeRelease,
	resetUpdateCache,
	runScheduledCheck,
	type GhRelease,
	setSource,
	startUpdate,
	switchRelease,
	toReleaseInfo,
	updateStatus,
	listReleases,
	type AgentLike
} from './updates.js';
import { compareVersions, pickRelease } from '../../../../scripts/lib/releases.mjs';
import * as m from '#lib/paraglide/messages.js';
import { UPDATE_CUT, UPDATE_STOPPED } from '#lib/shared/update-errors.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('updates', () => {
	let db: ReturnType<typeof createDb>;
	beforeEach(() => {
		db = testDb();
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
		vi.useRealTimers();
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
		const plain = { includePrerelease: false, settled: false };
		const list = [
			rel('v1.0.0'),
			rel('v1.1.0-beta.1', { prerelease: true }),
			rel('v1.0.5'),
			rel('v2.0.0', { draft: true })
		];
		expect(pickRelease(list, plain)?.tag_name).toBe('v1.0.5');
		expect(pickRelease(list, { ...plain, includePrerelease: true })?.tag_name).toBe(
			'v1.1.0-beta.1'
		);
		// settled ones only: a week old, or with a security fix
		const now = Date.parse('2026-12-22T00:00:00Z');
		const young = { published_at: '2026-12-21T00:00:00Z' };
		const settled = (...more: GhRelease[]) =>
			pickRelease([...list, ...more], { ...plain, settled: true }, now)?.tag_name;
		expect(settled(rel('v1.0.7', young))).toBe('v1.0.5');
		expect(
			settled(
				rel('v1.0.6', { ...young, body: '### Güvenlik\r\n\n- x' }),
				rel('v1.0.7', { ...young, body: 'Güvenlik' })
			)
		).toBe('v1.0.6');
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
			downloadUrl: 'https://api.github.com/repos/x/y/releases/assets/1'
		});
		const asset = (name: string, id: number) => ({
			name,
			url: `https://api.github.com/repos/x/y/releases/assets/${id}`,
			browser_download_url: `https://github.com/x/y/releases/download/v1.0.6/${name}`,
			size: 10
		});
		// regression: without a token the files come from their public addresses, which the
		// hourly limit of the API does not count
		const open = toReleaseInfo(
			rel('v1.0.6', {
				assets: [asset('atc-server-1.0.6.tar.gz', 1), asset('atc-server-1.0.6.tar.gz.sha256', 2)]
			}),
			false
		);
		expect(open.downloadUrl).toBe(
			'https://github.com/x/y/releases/download/v1.0.6/atc-server-1.0.6.tar.gz'
		);
		// regression: a release also carries install.sh and its checksum; the first ".sha256" listed
		// was taken for the archive's, and the update refused the archive as changed
		expect(
			checksumAsset(
				rel('v1.0.7', {
					assets: [
						asset('install.sh', 4),
						asset('install.sh.sha256', 5),
						asset('atc-server-1.0.7.tar.gz', 1),
						asset('atc-server-1.0.7.tar.gz.sha256', 2)
					]
				})
			)?.url
		).toBe('https://api.github.com/repos/x/y/releases/assets/2');
		// built for this processor: taken with its own checksum, and only when it has one
		const built = `atc-server-1.0.9-linux-${process.arch}.tgz`;
		const both = [asset('atc-server-1.0.9.tar.gz', 1), asset('atc-server-1.0.9.tar.gz.sha256', 2)];
		const whole = rel('v1.0.9', {
			assets: [asset(built, 6), asset(`${built}.sha256sum`, 7), ...both]
		});
		expect(toReleaseInfo(whole, false)).toMatchObject({
			prebuilt: true,
			downloadUrl: expect.stringContaining(built) as string
		});
		expect(checksumAsset(whole)?.name).toBe(`${built}.sha256sum`);
		const bare = rel('v1.0.9', { assets: [asset(built, 6), ...both] });
		expect(toReleaseInfo(bare)).toMatchObject({ prebuilt: false });
		expect(checksumAsset(bare)?.name).toBe('atc-server-1.0.9.tar.gz.sha256');
		expect(checksumAsset(rel('v1.0.8', { assets: [asset('install.sh.sha256', 5)] }))).toBeNull();
	});

	// a release without a checksum was downloaded and installed all the same
	it('starts no update of a release that has no checksum', async () => {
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
			sha256: null,
			htmlUrl: ''
		};
		await expect(startUpdate(release, { agent: a as never, db })).rejects.toThrow(/SHA-256/);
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
				htmlUrl: ''
			},
			{ agent: a, db }
		);
		expect(r.id).toBe('u1');
		// asked first: no update beside a package upgrade
		expect(calls.shift()).toMatchObject({ op: 'packages.upgrading' });
		expect(calls[0]).toEqual({
			op: 'panel.update.start',
			params: {
				source: {
					kind: 'url',
					url: 'https://api.github.com/repos/me/panel/releases/assets/9',
					sha256: 'a'.repeat(64),
					token: 'tok',
					version: '1.2.0'
				}
			}
		});
		expect(lastUpdate(db)).toMatchObject({ id: 'u1', version: '1.2.0' });
		expect((await updateStatus('u1', { agent: a })).status).toBe('done');
		await switchRelease('/opt/atc-server/releases/1.1.0-x', { agent: a, db });
		expect(lastUpdate(db)).toMatchObject({ version: '1.1.0' });
		expect((await listReleases({ agent: a })).current).toBe('/r');
	});

	it('says in its own language that an update was stopped', async () => {
		const of = async (error: string | null) =>
			(
				await updateStatus('u1', {
					agent: { call: () => Promise.resolve({ status: 'failed', error }) } as never
				})
			).error;
		expect(await of(UPDATE_STOPPED)).toBe(m.selfupdate_error_stopped());
		expect(await of(UPDATE_CUT)).toBe(m.selfupdate_error_cut());
		expect(await of('derleme durdu')).toBe('derleme durdu');
		expect(await of(null)).toBeNull();
	});

	// regression: an update started beside a package upgrade restarts the agent under it
	it('starts no update and switches no release while packages are being upgraded', async () => {
		const asked: string[] = [];
		const a: AgentLike = {
			call: (op: string) => {
				asked.push(op);
				return Promise.resolve(op === 'packages.upgrading' ? { running: true } : { id: 'u9' });
			}
		} as never;
		const release = {
			version: '1.2.0',
			tag: 'v1.2.0',
			name: '',
			notes: '',
			publishedAt: '',
			prerelease: false,
			downloadUrl: 'https://api.github.com/repos/me/panel/releases/assets/9',
			sha256: 'a'.repeat(64),
			htmlUrl: ''
		};
		await expect(startUpdate(release, { agent: a, db })).rejects.toThrow(/upgrade|yükseltme/i);
		await expect(
			switchRelease('/opt/atc-server/releases/1.1.0-x', { agent: a, db })
		).rejects.toThrow(/upgrade|yükseltme/i);
		expect(asked).toEqual(['packages.upgrading', 'packages.upgrading']);
	});

	// regression: a second update given while one ran took over the record of the first, and
	// the page followed a run that had been refused
	it('says that another run is in progress and leaves the record of that run alone', async () => {
		const { AgentError } = await import('#lib/shared/agent/protocol.js');
		const { setSetting } = await import('#lib/server/settings.js');
		setSetting(
			'update_state',
			{ id: 'first', version: '1.2.0', startedAt: '2026-12-24T00:00:00Z' },
			db
		);
		const refusing = (code: 'busy' | 'conflict', message: string, detail?: unknown): AgentLike =>
			({
				call: (op: string) =>
					op === 'packages.upgrading'
						? Promise.resolve({ running: false })
						: Promise.reject(new AgentError(code, message, detail))
			}) as never;
		const release = {
			version: '1.3.0',
			tag: 'v1.3.0',
			name: '',
			notes: '',
			publishedAt: '',
			prerelease: false,
			downloadUrl: 'https://api.github.com/repos/me/panel/releases/assets/9',
			sha256: 'a'.repeat(64),
			htmlUrl: ''
		};
		const busy = refusing('busy', 'an installation or update is running');
		const said = /başka bir kurulum|another installation/i;
		await expect(startUpdate(release, { agent: busy, db })).rejects.toThrow(said);
		await expect(
			switchRelease('/opt/atc-server/releases/1.1.0-x', { agent: busy, db })
		).rejects.toThrow(said);
		await expect(
			removeRelease('/opt/atc-server/releases/1.1.0-x', {
				agent: refusing('conflict', 'worded in any way', { reason: 'installing' })
			})
		).rejects.toThrow(said);
		expect(lastUpdate(db)).toMatchObject({ id: 'first', version: '1.2.0' });
		// any other refusal is said as it is
		await expect(
			removeRelease('/opt/atc-server/releases/1.1.0-x', {
				agent: refusing('conflict', 'the release in use')
			})
		).rejects.toThrow('the release in use');
	});

	it('fakes the whole flow under the E2E flag', async () => {
		// (the stand-in builds for 1.5 s; the clock goes on by itself, so what waits 10 ms still ends)
		vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true });
		process.env.ATC_E2E_FAKE_STATS = '1';
		const c = await checkForUpdate({ db });
		expect(c.updateAvailable).toBe(true);
		const { id } = await startUpdate(c.latest!, { db });
		expect((await updateStatus(id)).status).toBe('running');
		await vi.advanceTimersByTimeAsync(1600);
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

	it('takes the checksum from where GitHub redirects to, without the token', async () => {
		// regression: the redirect was refused and the release then counted as one
		// without a checksum, so no panel could update itself
		delete process.env.ATC_E2E_FAKE_STATS;
		const api = 'https://api.github.com/repos/me/panel/releases/assets';
		const stored = 'https://release-assets.githubusercontent.com/x/2?sig=1';
		const asset = (name: string, id: number) => ({
			name,
			url: `${api}/${id}`,
			browser_download_url: '',
			size: 1
		});
		const list = JSON.stringify([
			{
				tag_name: 'v9.9.9',
				name: null,
				body: null,
				published_at: '2026-12-20T00:00:00Z',
				prerelease: false,
				draft: false,
				html_url: '',
				tarball_url: '',
				assets: [asset('atc-server-9.9.9.tar.gz', 1), asset('atc-server-9.9.9.tar.gz.sha256', 2)]
			}
		]);
		setSource({ repo: 'me/panel', token: 'tok', includePrerelease: false, autoCheck: true }, db);
		answer.body = list;
		answer.asked = [];
		answer.at = {
			[`${api}/2`]: { status: 302, text: '', location: stored },
			[stored]: { status: 200, text: `${'b'.repeat(64)}  atc-server-9.9.9.tar.gz\n` }
		};
		const { latest } = await checkForUpdate({ db, force: true });
		expect(latest?.sha256).toBe('b'.repeat(64));
		const at = (url: string) => answer.asked.find((a) => a.url === url)?.headers;
		expect(at(`${api}/2`)?.authorization).toBe('Bearer tok');
		expect(at(stored)).not.toHaveProperty('authorization');

		// a redirect anywhere else is not followed, and the check says why
		answer.at[`${api}/2`] = { status: 302, text: '', location: 'https://example.com/x' };
		answer.at['https://example.com/x'] = { status: 200, text: 'c'.repeat(64) };
		await expect(checkForUpdate({ db, force: true })).rejects.toThrow(/not allowed/);
		answer.at[`${api}/2`] = { status: 403, text: '' };
		await expect(checkForUpdate({ db, force: true })).rejects.toThrow(/403/);
		answer.at = {};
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
		vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true });
		process.env.ATC_E2E_FAKE_STATS = '1';
		setSource({ repo: 'e2e/failing', includePrerelease: false, autoCheck: true }, db);
		const c = await checkForUpdate({ db });
		const { id } = await startUpdate(c.latest!, { db });
		await vi.advanceTimersByTimeAsync(1600);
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
		// regression: the failure was swallowed, the scheduler counted the run as done
		await expect(runScheduledCheck(db)).rejects.toThrow('repository not found');
	});
});
