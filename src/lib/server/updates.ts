// Self-update: check GitHub releases, start the agent's update runner (install/update.sh as a
// transient systemd unit), follow its state across the panel restart, list and switch releases.
// Under ATC_E2E_FAKE_STATS=1 the agent is replaced by an in-memory fake.
import { AgentError } from '#lib/shared/agent/protocol.js';
import { errText } from '#lib/server/error-text.js';
import { fake } from '#lib/server/fake.js';
import { dailyCron } from '#lib/maintenance.js';
import { getNightly } from '#lib/server/maintenance-settings.js';
import { say } from '#lib/server/notify/text.js';
import pkg from '../../../package.json' with { type: 'json' };
import { agent } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { jsonBody, safeFetch } from '#lib/server/notify/safe-fetch.js';
import { notify } from '#lib/server/notify/events.js';
import { notificationEvent } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { schedule } from '#lib/server/scheduler.js';
import { and, eq } from 'drizzle-orm';
import {
	deleteSetting,
	getSetting,
	setSetting,
	settingSchemas,
	type SettingValue
} from '#lib/server/settings.js';
import type { OpParams, OpResult } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';

export type UpdateSource = SettingValue<'update_source'>;
export type UpdateStatus = OpResult<'panel.update.status'>;
export type Releases = OpResult<'panel.releases'>;
import type { AgentLike } from '#lib/server/agent/client.js';
export type { AgentLike };
export type ReleaseInfo = {
	version: string;
	tag: string;
	name: string;
	notes: string;
	publishedAt: string;
	prerelease: boolean;
	/** Release asset (tar.gz) or GitHub's tarball endpoint. */
	downloadUrl: string;
	sha256: string | null;
	/** The archive's signature (`<asset>.sig`); a release without one is not installed. */
	signatureUrl: string | null;
	htmlUrl: string;
};

export const CURRENT_VERSION: string = pkg.version;
export const DEFAULT_SOURCE: UpdateSource = settingSchemas.update_source.parse({});
/** 20 releases with their notes; GitHub allows 125,000 characters of notes each. */
const RELEASES_CAP = 8 * 1024 * 1024;

// ---- versions ----------------------------------------------------------------------------------
export function parseVersion(v: string): [number, number, number, string] | null {
	const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(v.trim());
	return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? ''] : null;
}
/** -1 when a < b, 0 equal, 1 when a > b; a prerelease is lower than its release. */
export function compareVersions(a: string, b: string): number {
	const pa = parseVersion(a);
	const pb = parseVersion(b);
	if (!pa || !pb) return a.localeCompare(b);
	for (let i = 0; i < 3; i++)
		if (pa[i] !== pb[i]) return (pa[i] as number) < (pb[i] as number) ? -1 : 1;
	if (pa[3] === pb[3]) return 0;
	if (!pa[3]) return 1;
	if (!pb[3]) return -1;
	return pa[3] < pb[3] ? -1 : 1;
}
export const isNewer = (candidate: string, current = CURRENT_VERSION) =>
	compareVersions(candidate, current) > 0;

// ---- source settings -------------------------------------------------------------------------
export const getSource = (db: Db = getDb()): UpdateSource =>
	getSetting('update_source', db) ?? DEFAULT_SOURCE;
export function setSource(
	input: { repo: string; token?: string | null; includePrerelease: boolean; autoCheck: boolean },
	db: Db = getDb()
): UpdateSource {
	const current = getSource(db);
	const tokenEnc =
		input.token === undefined || input.token === ''
			? current.tokenEnc
			: input.token === null
				? null
				: encryptSecret(input.token);
	const next: UpdateSource = {
		repo: input.repo,
		tokenEnc,
		includePrerelease: input.includePrerelease,
		autoCheck: input.autoCheck
	};
	setSetting('update_source', next, db);
	// a different repository, token or channel invalidates what was found before
	if (
		current.repo !== next.repo ||
		current.tokenEnc !== next.tokenEnc ||
		current.includePrerelease !== next.includePrerelease
	)
		resetUpdateCache({ db });
	return next;
}
const token = (s: UpdateSource) => (s.tokenEnc ? decryptSecret(s.tokenEnc) : null);

// ---- GitHub ------------------------------------------------------------------------------------
export type GhRelease = {
	tag_name: string;
	name: string | null;
	body: string | null;
	published_at: string;
	prerelease: boolean;
	draft: boolean;
	html_url: string;
	tarball_url: string;
	assets: { name: string; url: string; browser_download_url: string; size: number }[];
};

export function pickRelease(list: GhRelease[], includePrerelease: boolean): GhRelease | null {
	const candidates = list.filter((r) => !r.draft && (includePrerelease || !r.prerelease));
	candidates.sort((a, b) => compareVersions(b.tag_name, a.tag_name));
	return candidates[0] ?? null;
}
/**
 * Where a release file is fetched from. With a token through the API (a private repository answers
 * nowhere else); without one at its public address: the API answers an address without a token 60
 * times an hour, shared by everybody behind it, and an update took several of those (audit
 * 2026-12-23).
 */
export const assetUrl = (a: GhRelease['assets'][number], withToken: boolean): string =>
	withToken || !a.browser_download_url ? a.url : a.browser_download_url;

export function toReleaseInfo(r: GhRelease, withToken = true): ReleaseInfo {
	const asset = r.assets.find((a) => /\.tar\.gz$/.test(a.name));
	const sig = asset && r.assets.find((a) => a.name === `${asset.name}.sig`);
	return {
		version: r.tag_name.replace(/^v/, ''),
		tag: r.tag_name,
		name: r.name ?? r.tag_name,
		notes: r.body ?? '',
		publishedAt: r.published_at,
		prerelease: r.prerelease,
		downloadUrl: asset ? assetUrl(asset, withToken) : r.tarball_url,
		sha256: null,
		signatureUrl: sig ? assetUrl(sig, withToken) : null,
		htmlUrl: r.html_url
	};
}

/**
 * The archive's own `<asset>.sha256`: a release also carries install.sh with its checksum, which is
 * not the archive's.
 */
export function checksumAsset(r: GhRelease): GhRelease['assets'][number] | null {
	const asset = r.assets.find((a) => /\.tar\.gz$/.test(a.name));
	return (asset && r.assets.find((a) => a.name === `${asset.name}.sha256`)) ?? null;
}

/** Where GitHub keeps release files; the API answers with a redirect to one of these. */
const ASSET_HOSTS = ['githubusercontent.com'];

/**
 * The text of a small release file. GitHub redirects the API address to its storage; that one
 * redirect is followed, only to its own hosts and without the token.
 */
async function assetText(url: string, headers: Record<string, string>): Promise<string> {
	const first = await safeFetch(
		url,
		{
			method: 'GET',
			headers: { ...headers, accept: 'application/octet-stream' },
			timeoutMs: 15_000,
			redirects: 'return'
		},
		// (a file's public address is on github.com and leads to the same storage)
		{ hostSuffixes: ['api.github.com', 'github.com'] }
	);
	const to = first.status >= 300 && first.status < 400 ? first.headers.get('location') : null;
	const res = to
		? await safeFetch(to, { method: 'GET', timeoutMs: 15_000 }, { hostSuffixes: ASSET_HOSTS })
		: first;
	if (res.status !== 200) throw new Error(`GitHub API ${res.status}`);
	return res.text;
}

type CheckEntry = { at: number; info: ReleaseInfo | null; error: string | null };
// memory first; the persisted copy (settings.update_check) survives a panel restart
let cache: CheckEntry | null = null;
function remember(entry: CheckEntry, db: Db): void {
	cache = entry;
	try {
		setSetting(
			'update_check',
			{ at: new Date(entry.at).toISOString(), info: entry.info, error: entry.error },
			db
		);
	} catch (e) {
		log.warn({ err: e }, 'could not persist the update check');
	}
}
function recall(db?: Db): CheckEntry | null {
	if (cache) return cache;
	let saved: SettingValue<'update_check'> | null | undefined;
	try {
		saved = getSetting('update_check', db ?? getDb());
	} catch {
		return null; // no database yet (boot, unit tests): nothing remembered
	}
	if (!saved) return null;
	cache = { at: Date.parse(saved.at), info: saved.info, error: saved.error };
	return cache;
}
/** Latest release on GitHub (cached 30 min); null when there is none. Throws on network/auth errors. */
export async function checkForUpdate(
	opts: { force?: boolean; db?: Db } = {}
): Promise<{ latest: ReleaseInfo | null; updateAvailable: boolean; checkedAt: string }> {
	const db = opts.db ?? getDb();
	if (fake()) {
		// The fake GitHub is steered by the configured repository, so E2E drives it through the UI:
		// e2e/uptodate has nothing newer, e2e/private answers like a private repository without a token.
		const repo = getSource(db).repo;
		if (repo === 'e2e/private') {
			const message = 'repository not found or private (set a token)';
			remember({ at: Date.now(), info: null, error: message }, db);
			throw new Error(message);
		}
		const latest: ReleaseInfo = {
			version: repo === 'e2e/uptodate' ? CURRENT_VERSION : '9.9.9',
			tag: repo === 'e2e/uptodate' ? `v${CURRENT_VERSION}` : 'v9.9.9',
			name: 'Fake release',
			notes: '- fake notes\n- second fake note',
			publishedAt: '2026-12-14T00:00:00Z',
			prerelease: false,
			downloadUrl: 'https://example.invalid/release.tar.gz',
			sha256: 'a'.repeat(64),
			signatureUrl: 'https://example.invalid/release.tar.gz.sig',
			htmlUrl: 'https://example.invalid/releases/v9.9.9'
		};
		const at = Date.now();
		remember({ at, info: latest, error: null }, db);
		return {
			latest,
			updateAvailable: isNewer(latest.version),
			checkedAt: new Date(at).toISOString()
		};
	}
	const known = recall(db);
	if (!opts.force && known && Date.now() - known.at < 30 * 60_000) {
		if (known.error) throw new Error(known.error);
		return {
			latest: known.info,
			updateAvailable: known.info ? isNewer(known.info.version) : false,
			checkedAt: new Date(known.at).toISOString()
		};
	}
	const source = getSource(db);
	const headers: Record<string, string> = {
		accept: 'application/vnd.github+json',
		'x-github-api-version': '2022-11-28'
	};
	const t = token(source);
	if (t) headers.authorization = `Bearer ${t}`;
	try {
		const res = await safeFetch(
			`https://api.github.com/repos/${source.repo}/releases?per_page=20`,
			{ method: 'GET', headers, timeoutMs: 15_000, maxBytes: RELEASES_CAP },
			{ hostSuffixes: ['api.github.com'] }
		);
		if (res.status === 404)
			throw new Error(t ? 'repository not found' : 'repository not found or private (set a token)');
		// the hourly limit of the address (or of the token): said with the time it ends
		const reset = Number(res.headers.get('x-ratelimit-reset'));
		if (
			(res.status === 403 || res.status === 429) &&
			res.headers.get('x-ratelimit-remaining') === '0' &&
			Number.isFinite(reset) &&
			reset > 0
		)
			throw new Error(`GitHub rate limit reached until ${new Date(reset * 1000).toISOString()}`);
		if (res.status === 401 || res.status === 403)
			throw new Error(`GitHub refused the request (${res.status})`);
		if (res.status !== 200) throw new Error(`GitHub API ${res.status}`);
		const picked = pickRelease(jsonBody<GhRelease[]>(res), source.includePrerelease);
		const info = picked ? toReleaseInfo(picked, Boolean(t)) : null;
		// optional "<asset>.sha256" sidecar
		if (info && picked) {
			const side = checksumAsset(picked);
			if (side) {
				// a checksum that could not be fetched fails the check: kept as "none", it made a signed
				// release look unsigned
				info.sha256 =
					/[0-9a-f]{64}/.exec(await assetText(assetUrl(side, Boolean(t)), headers))?.[0] ?? null;
			}
		}
		const at = Date.now();
		remember({ at, info, error: null }, db);
		return {
			latest: info,
			updateAvailable: info ? isNewer(info.version) : false,
			checkedAt: new Date(at).toISOString()
		};
	} catch (e) {
		remember({ at: Date.now(), info: null, error: errText(e) }, db);
		throw e;
	}
}
/** Forgets the last check; with `keepPersisted` only the memory copy (what a restart does). */
export function resetUpdateCache(opts: { keepPersisted?: boolean; db?: Db } = {}): void {
	cache = null;
	if (opts.keepPersisted) return;
	try {
		deleteSetting('update_check', opts.db ?? getDb());
	} catch {
		// no database yet (unit tests without one): nothing persisted either
	}
}

export type UpdatePeek = {
	latest: ReleaseInfo | null;
	updateAvailable: boolean;
	checkedAt: string;
	error: string | null;
};
/** The last check result without any network call (null = never checked since the panel started). */
export function peekUpdate(db?: Db): UpdatePeek | null {
	const known = recall(db);
	if (!known) return null;
	return {
		latest: known.info,
		updateAvailable: known.info ? isNewer(known.info.version) : false,
		checkedAt: new Date(known.at).toISOString(),
		error: known.error
	};
}

// ---- daily check --------------------------------------------------------------------------------
/** One scheduled tick: a forced check when auto-check is on; a version found for the first time raises an event. */
export async function runScheduledCheck(db: Db = getDb()): Promise<void> {
	if (!getSource(db).autoCheck) return;
	try {
		const r = await checkForUpdate({ force: true, db });
		if (!r.updateAvailable || !r.latest) return;
		const seen = db
			.select({ id: notificationEvent.id })
			.from(notificationEvent)
			.where(
				and(
					eq(notificationEvent.kind, 'update.available'),
					eq(notificationEvent.key, r.latest.version)
				)
			)
			.get();
		if (seen) return;
		notify(
			'update.available',
			{
				key: r.latest.version,
				severity: 'info',
				title: say('panel_update', { tag: r.latest.tag }),
				body: r.latest.name,
				data: { version: r.latest.version, url: r.latest.htmlUrl }
			},
			{ db }
		);
	} catch (e) {
		log.warn({ err: e instanceof Error ? e.message : String(e) }, 'scheduled update check failed');
	}
}
/** Also called after the time of the check changed. */
export const startUpdateChecks = (db: Db = getDb()): void => {
	// not under the E2E fake: a tick must not add events behind the tests' back
	if (!fake())
		schedule('updates.check', dailyCron(getNightly(db).updateCheck), () => runScheduledCheck());
};

// ---- fake agent ---------------------------------------------------------------------------------
const FIRST_RELEASE = `/opt/atc-server/releases/${CURRENT_VERSION}-20261214100000`;
const fakeState = {
	/** The next started run ends rolled back (steered by the e2e/failing repository). */
	failNext: false,
	/** The next started run takes seconds, not 1.5 s (e2e/slow): time to close and reopen its dialog. */
	slowNext: false,
	updates: new Map<string, UpdateStatus>(),
	releases: [
		{
			path: FIRST_RELEASE,
			version: CURRENT_VERSION,
			installedAt: '2026-12-14T10:00:00Z'
		}
	],
	current: FIRST_RELEASE,
	/** pm2 stays on the release it was started from until it is restarted, as on a server. */
	pm2: FIRST_RELEASE
};
export const fakeUpdates = () => fakeState;
const fakeAgent: AgentLike = {
	async call(op, params) {
		await new Promise((r) => setTimeout(r, 10));
		if (op === 'panel.update.start') {
			const id = `fake-${fakeState.updates.size + 1}`;
			const st: UpdateStatus = {
				id,
				status: 'running',
				phase: 'build',
				previous: fakeState.current,
				release: null,
				error: null,
				at: new Date().toISOString(),
				log: ['==> downloading', '==> building']
			};
			fakeState.updates.set(id, st);
			const failing = fakeState.failNext;
			fakeState.failNext = false;
			const duration = fakeState.slowNext ? 8000 : 1500;
			fakeState.slowNext = false;
			setTimeout(() => {
				const p = params as OpParams<'panel.update.start'>;
				if (failing) {
					Object.assign(st, {
						status: 'rolled_back',
						phase: 'verify',
						error: 'new release failed the health check; previous release restored',
						log: [...st.log, '==> new panel unhealthy; rolling back']
					});
					return;
				}
				const release =
					p.source.kind === 'release'
						? p.source.path
						: '/opt/atc-server/releases/9.9.9-20261214120000';
				Object.assign(st, {
					status: 'done',
					phase: 'verify',
					release,
					log: [...st.log, '==> update verified']
				});
				if (p.source.kind !== 'release' && !fakeState.releases.some((r) => r.path === release))
					fakeState.releases.unshift({
						path: release,
						version: '9.9.9',
						installedAt: new Date().toISOString()
					});
				fakeState.current = release;
			}, duration);
			return { ok: true, id } as OpResult<typeof op>;
		}
		if (op === 'panel.update.status') {
			const p = params as OpParams<'panel.update.status'>;
			return (fakeState.updates.get(p.id) ?? {
				id: p.id,
				status: 'unknown',
				phase: '',
				previous: null,
				release: null,
				error: null,
				at: null,
				log: []
			}) as OpResult<typeof op>;
		}
		if (op === 'panel.releases')
			return {
				current: fakeState.current,
				pm2: fakeState.pm2,
				releases: fakeState.releases
			} as OpResult<typeof op>;
		if (op === 'pm2.renew') {
			fakeState.pm2 = fakeState.current;
			return { restored: 2, missing: [] } as unknown as OpResult<typeof op>;
		}
		if (op === 'panel.release.remove') {
			const p = params as OpParams<'panel.release.remove'>;
			if (p.path === fakeState.current) throw new Error('the active release cannot be removed');
			fakeState.releases = fakeState.releases.filter((r) => r.path !== p.path);
			return { ok: true } as OpResult<typeof op>;
		}
		return { ok: true } as OpResult<typeof op>;
	}
};
export const agentOf = (deps: { agent?: AgentLike }) => deps.agent ?? (fake() ? fakeAgent : agent);

// ---- running an update -------------------------------------------------------------------------
/**
 * An update installs packages itself and restarts the agent: beside a package upgrade it would wait
 * for apt's lock until its patience ended, and fail half done. The agent refuses as well.
 */
async function refuseWhileUpgrading(deps: { agent?: AgentLike }): Promise<void> {
	const upgrading = await agentOf(deps)
		.call('packages.upgrading', {}, { timeoutMs: 10_000 })
		.then(
			(r) => r.running,
			() => false
		);
	if (upgrading) throw new Error(m.selfupdate_error_upgrading());
}

/**
 * The agent's refusal while an installation, update or restore runs, in the language of the page.
 * The record of the update that runs is not touched: it is written only for a run the agent took.
 */
function notWhileBusy(e: unknown): never {
	if (
		e instanceof AgentError &&
		(e.code === 'busy' ||
			(e.code === 'conflict' && /installation or update is running/.test(e.message)))
	)
		throw new Error(m.selfupdate_error_busy(), { cause: e });
	throw e;
}

export async function startUpdate(
	target: ReleaseInfo,
	deps: { agent?: AgentLike; db?: Db } = {}
): Promise<{ id: string }> {
	const db = deps.db ?? getDb();
	const source = getSource(db);
	// install.sh and update.sh refuse it as well; said here before anything starts
	if (!target.sha256 || !target.signatureUrl) throw new Error(m.selfupdate_error_unsigned());
	await refuseWhileUpgrading(deps);
	if (fake() && source.repo === 'e2e/failing') fakeState.failNext = true;
	if (fake() && source.repo === 'e2e/slow') fakeState.slowNext = true;
	const r = await agentOf(deps)
		.call(
			'panel.update.start',
			{
				source: {
					kind: 'url',
					url: target.downloadUrl,
					sha256: target.sha256,
					signatureUrl: target.signatureUrl,
					token: token(source) ?? undefined,
					// a server that missed signing-key rotations walks through the releases in between
					chain: {
						repo: source.repo,
						version: target.version,
						includePrerelease: source.includePrerelease
					}
				}
			},
			{ timeoutMs: 60_000 }
		)
		.catch(notWhileBusy);
	setSetting(
		'update_state',
		{ id: r.id, version: target.version, startedAt: new Date().toISOString() },
		db
	);
	return { id: r.id };
}
export async function switchRelease(
	path: string,
	deps: { agent?: AgentLike; db?: Db } = {}
): Promise<{ id: string }> {
	const db = deps.db ?? getDb();
	await refuseWhileUpgrading(deps);
	const r = await agentOf(deps)
		.call('panel.update.start', { source: { kind: 'release', path } }, { timeoutMs: 60_000 })
		.catch(notWhileBusy);
	setSetting(
		'update_state',
		{
			id: r.id,
			version: path.split('/').pop()?.split('-')[0] ?? '',
			startedAt: new Date().toISOString()
		},
		db
	);
	return { id: r.id };
}
export const updateStatus = (id: string, deps: { agent?: AgentLike } = {}) =>
	agentOf(deps).call('panel.update.status', { id }, { timeoutMs: 10_000 });
export const removeRelease = (path: string, deps: { agent?: AgentLike } = {}) =>
	agentOf(deps).call('panel.release.remove', { path }, { timeoutMs: 150_000 }).catch(notWhileBusy);
export const listReleases = (deps: { agent?: AgentLike } = {}) =>
	agentOf(deps).call('panel.releases', {}, { timeoutMs: 10_000 });
export const lastUpdate = (db: Db = getDb()) => getSetting('update_state', db) ?? null;
export const clearLastUpdate = (db: Db = getDb()) => deleteSetting('update_state', db);
