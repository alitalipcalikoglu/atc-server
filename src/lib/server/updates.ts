// Self-update: check GitHub releases, start the agent's update runner (install/update.sh as a
// transient systemd unit), follow its state across the panel restart, list and switch releases.
// Under ATC_E2E_FAKE_STATS=1 the agent is replaced by an in-memory fake.
import pkg from '../../../package.json' with { type: 'json' };
import { agent } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { safeFetch } from '#lib/server/notify/safe-fetch.js';
import {
	deleteSetting,
	getSetting,
	setSetting,
	settingSchemas,
	type SettingValue
} from '#lib/server/settings.js';
import type { OpName, OpParams, OpResult } from '#lib/shared/agent/ops.js';

export type UpdateSource = SettingValue<'update_source'>;
export type UpdateStatus = OpResult<'panel.update.status'>;
export type Releases = OpResult<'panel.releases'>;
export type AgentLike = {
	call<N extends OpName>(
		op: N,
		params: OpParams<N>,
		opts?: { timeoutMs?: number }
	): Promise<OpResult<N>>;
};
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
	htmlUrl: string;
};

export const CURRENT_VERSION: string = pkg.version;
export const DEFAULT_SOURCE: UpdateSource = settingSchemas.update_source.parse({});
const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';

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
	return next;
}
const token = (s: UpdateSource) => (s.tokenEnc ? decryptSecret(s.tokenEnc) : null);

// ---- GitHub ------------------------------------------------------------------------------------
type GhRelease = {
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
export function toReleaseInfo(r: GhRelease): ReleaseInfo {
	const asset = r.assets.find((a) => /\.tar\.gz$/.test(a.name));
	return {
		version: r.tag_name.replace(/^v/, ''),
		tag: r.tag_name,
		name: r.name ?? r.tag_name,
		notes: r.body ?? '',
		publishedAt: r.published_at,
		prerelease: r.prerelease,
		downloadUrl: asset ? asset.url : r.tarball_url,
		sha256: null,
		htmlUrl: r.html_url
	};
}

let cache: { at: number; info: ReleaseInfo | null; error: string | null } | null = null;
/** Latest release on GitHub (cached 30 min); null when there is none. Throws on network/auth errors. */
export async function checkForUpdate(
	opts: { force?: boolean; db?: Db } = {}
): Promise<{ latest: ReleaseInfo | null; updateAvailable: boolean; checkedAt: string }> {
	const db = opts.db ?? getDb();
	if (fake()) {
		const latest: ReleaseInfo = {
			version: '9.9.9',
			tag: 'v9.9.9',
			name: 'Fake release',
			notes: '- fake notes',
			publishedAt: '2026-12-14T00:00:00Z',
			prerelease: false,
			downloadUrl: 'https://example.invalid/release.tar.gz',
			sha256: null,
			htmlUrl: 'https://example.invalid/releases/v9.9.9'
		};
		return { latest, updateAvailable: true, checkedAt: new Date().toISOString() };
	}
	if (!opts.force && cache && Date.now() - cache.at < 30 * 60_000) {
		if (cache.error) throw new Error(cache.error);
		return {
			latest: cache.info,
			updateAvailable: cache.info ? isNewer(cache.info.version) : false,
			checkedAt: new Date(cache.at).toISOString()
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
			{ method: 'GET', headers, timeoutMs: 15_000 },
			{ hostSuffixes: ['api.github.com'] }
		);
		if (res.status === 404)
			throw new Error(t ? 'repository not found' : 'repository not found or private (set a token)');
		if (res.status === 401 || res.status === 403)
			throw new Error(`GitHub refused the request (${res.status})`);
		if (res.status !== 200) throw new Error(`GitHub API ${res.status}`);
		const picked = pickRelease(JSON.parse(res.text) as GhRelease[], source.includePrerelease);
		const info = picked ? toReleaseInfo(picked) : null;
		// optional "<asset>.sha256" sidecar
		if (info && picked) {
			const side = picked.assets.find((a) => a.name.endsWith('.sha256'));
			if (side) {
				const sh = await safeFetch(
					side.url,
					{
						method: 'GET',
						headers: { ...headers, accept: 'application/octet-stream' },
						timeoutMs: 15_000
					},
					{ hostSuffixes: ['api.github.com'] }
				).catch(() => null);
				const hex = sh && sh.status === 200 ? /[0-9a-f]{64}/.exec(sh.text)?.[0] : undefined;
				if (hex) info.sha256 = hex;
			}
		}
		cache = { at: Date.now(), info, error: null };
		return {
			latest: info,
			updateAvailable: info ? isNewer(info.version) : false,
			checkedAt: new Date().toISOString()
		};
	} catch (e) {
		cache = { at: Date.now(), info: null, error: e instanceof Error ? e.message : String(e) };
		throw e;
	}
}
export const resetUpdateCache = () => (cache = null);

// ---- fake agent ---------------------------------------------------------------------------------
const fakeState = {
	updates: new Map<string, UpdateStatus>(),
	releases: [
		{
			path: '/opt/atc-server/releases/0.1.0-20261214100000',
			version: '0.1.0',
			installedAt: '2026-12-14T10:00:00Z'
		}
	],
	current: '/opt/atc-server/releases/0.1.0-20261214100000'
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
			setTimeout(() => {
				const p = params as OpParams<'panel.update.start'>;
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
			}, 1500);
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
			return { current: fakeState.current, releases: fakeState.releases } as OpResult<typeof op>;
		return { ok: true } as OpResult<typeof op>;
	}
};
const agentOf = (deps: { agent?: AgentLike }) => deps.agent ?? (fake() ? fakeAgent : agent);

// ---- running an update -------------------------------------------------------------------------
export async function startUpdate(
	target: ReleaseInfo,
	deps: { agent?: AgentLike; db?: Db } = {}
): Promise<{ id: string }> {
	const db = deps.db ?? getDb();
	const source = getSource(db);
	const r = await agentOf(deps).call(
		'panel.update.start',
		{
			source: {
				kind: 'url',
				url: target.downloadUrl,
				sha256: target.sha256 ?? undefined,
				token: token(source) ?? undefined
			}
		},
		{ timeoutMs: 60_000 }
	);
	setSetting(
		'update_state',
		{ id: r.id, version: target.version, startedAt: new Date().toISOString() },
		db
	);
	return { id: r.id };
}
export async function startUpdateFromDir(
	path: string,
	deps: { agent?: AgentLike; db?: Db } = {}
): Promise<{ id: string }> {
	const db = deps.db ?? getDb();
	const r = await agentOf(deps).call(
		'panel.update.start',
		{ source: { kind: 'dir', path } },
		{ timeoutMs: 60_000 }
	);
	setSetting('update_state', { id: r.id, version: 'dir', startedAt: new Date().toISOString() }, db);
	return { id: r.id };
}
export async function switchRelease(
	path: string,
	deps: { agent?: AgentLike; db?: Db } = {}
): Promise<{ id: string }> {
	const db = deps.db ?? getDb();
	const r = await agentOf(deps).call(
		'panel.update.start',
		{ source: { kind: 'release', path } },
		{ timeoutMs: 60_000 }
	);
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
export const listReleases = (deps: { agent?: AgentLike } = {}) =>
	agentOf(deps).call('panel.releases', {}, { timeoutMs: 10_000 });
export const lastUpdate = (db: Db = getDb()) => getSetting('update_state', db) ?? null;
export const clearLastUpdate = (db: Db = getDb()) => deleteSetting('update_state', db);
