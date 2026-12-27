// GitHub REST client for the git-accounts feature: the account itself, repositories, branches,
// deploy keys and the OAuth device flow. Every request goes through `safeFetch` (SSRF checks,
// no redirects, capped body). Errors carry a code the UI maps to a message. Research:
// docs/research/github.md. Under ATC_E2E_FAKE_STATS=1 a small in-memory GitHub answers instead.
import { errMessage } from '#lib/shared/error-message.js';
import { fake } from '#lib/server/fake.js';
import { safeFetch, type SafeResponse } from '#lib/server/platform/safe-fetch.js';

export const API = 'https://api.github.com';
const WEB = 'https://github.com';
const HEADERS = {
	accept: 'application/vnd.github+json',
	'x-github-api-version': '2022-11-28'
};
/** Token prefixes GitHub issues for users (classic PAT, fine-grained PAT, OAuth app token). */
export const TOKEN_RE =
	/^(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,})$/;
export const DEVICE_SCOPE = 'repo read:org';
const MAX_PAGES = 5;
/** A page of 100 repositories is a few hundred KiB; well above the notification default. */
const BODY_CAP = 8 * 1024 * 1024;

export type GitHostErrorCode =
	| 'unauthorized'
	| 'forbidden'
	| 'not_found'
	| 'rate_limited'
	| 'validation'
	| 'network'
	/** The device flow: GitHub does not know the OAuth app's client ID, or the app has it off. */
	| 'client_id_unknown'
	| 'device_flow_disabled'
	| 'other';
export class GitHostError extends Error {
	constructor(
		public readonly code: GitHostErrorCode,
		message: string,
		public readonly status: number | null = null,
		/** Seconds until the rate limit resets, when GitHub said so. */
		public readonly retryAfterSec: number | null = null,
		/** The server that answered, as the message names it. */
		public readonly host = 'GitHub'
	) {
		super(message);
		this.name = 'GitHostError';
	}
}

export type GhUser = {
	login: string;
	id: number;
	name: string | null;
	avatarUrl: string | null;
	/** `X-OAuth-Scopes` of a classic/OAuth token; empty for fine-grained tokens. */
	scopes: string[];
};
export type GhRepo = {
	fullName: string;
	name: string;
	owner: string;
	private: boolean;
	defaultBranch: string;
	sshUrl: string;
	description: string | null;
	pushedAt: string | null;
};
export type GhBranch = { name: string; protected: boolean };
export type DeviceCode = {
	deviceCode: string;
	userCode: string;
	verificationUri: string;
	expiresIn: number;
	interval: number;
};
export type DeviceToken =
	{ state: 'pending'; interval: number } | { state: 'ok'; accessToken: string; scope: string };

/** The `rel="next"` URL of a Link header, or null on the last page. */
export function parseNextLink(header: string | null): string | null {
	if (!header) return null;
	for (const part of header.split(',')) {
		const m = /<([^>]+)>;\s*rel="next"/.exec(part.trim());
		if (m) return m[1];
	}
	return null;
}

/** Maps a non-2xx answer to a GitHostError (see research §1 and the decisions list). */
export function errorFor(
	res: Pick<SafeResponse, 'status' | 'headers' | 'text'>,
	host = 'GitHub'
): GitHostError {
	let message = `${host} API ${res.status}`;
	try {
		const body = JSON.parse(res.text) as {
			message?: unknown;
			errors?: { message?: string }[] | null;
		};
		if (typeof body.message === 'string') message = body.message;
		else if (body.message) message = JSON.stringify(body.message);
		const detail = Array.isArray(body.errors)
			? body.errors.map((e) => e?.message).filter(Boolean)
			: [];
		if (detail.length) message += `: ${detail.join('; ')}`;
	} catch {
		/* not JSON */
	}
	const remaining = res.headers.get('x-ratelimit-remaining');
	const retryAfter = res.headers.get('retry-after');
	if (res.status === 429 || (res.status === 403 && (remaining === '0' || retryAfter))) {
		const reset = Number(res.headers.get('x-ratelimit-reset'));
		const sec = retryAfter
			? Number(retryAfter)
			: Number.isFinite(reset) && reset > 0
				? Math.max(1, Math.round(reset - Date.now() / 1000))
				: 60;
		return new GitHostError('rate_limited', message, res.status, sec, host);
	}
	if (res.status === 401) return new GitHostError('unauthorized', message, 401, null, host);
	if (res.status === 403) return new GitHostError('forbidden', message, 403, null, host);
	if (res.status === 404) return new GitHostError('not_found', message, 404, null, host);
	if (res.status === 422) return new GitHostError('validation', message, 422, null, host);
	return new GitHostError('other', message, res.status, null, host);
}

/** The JSON body; a cut or malformed answer is a client error, not a crash. */
export function parseBody<T>(res: Pick<SafeResponse, 'text' | 'truncated'>): T {
	if (res.truncated) throw new GitHostError('other', 'answer too large');
	try {
		return JSON.parse(res.text) as T;
	} catch {
		throw new GitHostError('other', 'answer is not valid JSON');
	}
}

async function request(
	token: string | null,
	url: string,
	init: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown; accept?: string } = {}
): Promise<SafeResponse> {
	const headers: Record<string, string> = { ...HEADERS };
	if (init.accept) headers.accept = init.accept;
	if (token) headers.authorization = `Bearer ${token}`;
	if (init.body !== undefined) headers['content-type'] = 'application/json';
	try {
		return await safeFetch(
			url,
			{
				method: init.method ?? 'GET',
				headers,
				body: init.body === undefined ? undefined : JSON.stringify(init.body),
				timeoutMs: 20_000,
				maxBytes: BODY_CAP
			},
			{ hostSuffixes: ['api.github.com', 'github.com'] }
		);
	} catch (e) {
		throw new GitHostError('network', errMessage(e));
	}
}

async function json<T>(token: string | null, url: string, init?: Parameters<typeof request>[2]) {
	const res = await request(token, url, init);
	if (res.status < 200 || res.status >= 300) throw errorFor(res);
	return { data: parseBody<T>(res), headers: res.headers };
}

/** Every page of a list endpoint (follows `Link: rel="next"`, at most MAX_PAGES pages). */
async function paged<T>(token: string, url: string): Promise<T[]> {
	const out: T[] = [];
	let next: string | null = url;
	for (let page = 0; next && page < MAX_PAGES; page++) {
		const { data, headers } = await json<T[]>(token, next);
		out.push(...data);
		next = parseNextLink(headers.get('link'));
	}
	return out;
}

// ---- fake GitHub (E2E) -------------------------------------------------------------------------
export const FAKE_TOKEN = 'ghp_e2eFakeTokenForTheOctocatAccount00';
/** A second fake account, so the two Playwright projects do not share one row. */
export const FAKE_TOKEN_2 = 'ghp_e2eFakeTokenForTheHubotAccount0000';
const FAKE_REPOS: GhRepo[] = [
	{
		fullName: 'octocat/shop',
		name: 'shop',
		owner: 'octocat',
		private: true,
		defaultBranch: 'main',
		sshUrl: 'git@github.com:octocat/shop.git',
		description: 'The web shop',
		pushedAt: '2026-12-14T10:00:00Z'
	},
	{
		fullName: 'octocat/workers',
		name: 'workers',
		owner: 'octocat',
		private: false,
		defaultBranch: 'develop',
		sshUrl: 'git@github.com:octocat/workers.git',
		description: null,
		pushedAt: '2026-12-01T10:00:00Z'
	},
	{
		fullName: 'octocat/locked',
		name: 'locked',
		owner: 'octocat',
		private: true,
		defaultBranch: 'main',
		sshUrl: 'git@github.com:octocat/locked.git',
		description: 'No admin rights here',
		pushedAt: null
	}
];
let fakeDevicePolls = 0;
const fakeTokenOk = (token: string) =>
	token === FAKE_TOKEN || token === FAKE_TOKEN_2 || token.startsWith('gho_');

// ---- API ---------------------------------------------------------------------------------------
export async function getUser(token: string): Promise<GhUser> {
	if (fake()) {
		if (!fakeTokenOk(token)) throw new GitHostError('unauthorized', 'Bad credentials', 401);
		const hubot = token === FAKE_TOKEN_2;
		return {
			login: hubot ? 'hubot' : 'octocat',
			id: hubot ? 480938 : 583231,
			name: hubot ? 'Hubot' : 'The Octocat',
			avatarUrl: null,
			scopes: token.startsWith('gho_') ? ['repo', 'read:org'] : ['repo']
		};
	}
	const { data, headers } = await json<{
		login: string;
		id: number;
		name: string | null;
		avatar_url: string | null;
	}>(token, `${API}/user`);
	const scopes = (headers.get('x-oauth-scopes') ?? '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	return { login: data.login, id: data.id, name: data.name, avatarUrl: data.avatar_url, scopes };
}

/** Repositories the token can see (own, collaborator, organisation), most recently pushed first. */
export async function listRepos(token: string): Promise<GhRepo[]> {
	if (fake()) return fakeTokenOk(token) ? FAKE_REPOS : [];
	const rows = await paged<{
		full_name: string;
		name: string;
		owner: { login: string };
		private: boolean;
		default_branch: string;
		ssh_url: string;
		description: string | null;
		pushed_at: string | null;
	}>(
		token,
		`${API}/user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&direction=desc&per_page=100`
	);
	return rows.map((r) => ({
		fullName: r.full_name,
		name: r.name,
		owner: r.owner.login,
		private: r.private,
		defaultBranch: r.default_branch,
		sshUrl: r.ssh_url,
		description: r.description,
		pushedAt: r.pushed_at
	}));
}

export async function listBranches(token: string, fullName: string): Promise<GhBranch[]> {
	if (fake()) {
		if (!FAKE_REPOS.some((r) => r.fullName === fullName))
			throw new GitHostError('not_found', 'Not Found', 404);
		return fullName === 'octocat/workers'
			? [
					{ name: 'develop', protected: false },
					{ name: 'main', protected: true }
				]
			: [
					{ name: 'main', protected: true },
					{ name: 'staging', protected: false }
				];
	}
	const rows = await paged<{ name: string; protected: boolean }>(
		token,
		`${API}/repos/${fullName}/branches?per_page=100`
	);
	return rows.map((b) => ({ name: b.name, protected: b.protected }));
}

export async function deleteDeployKey(token: string, fullName: string, id: number): Promise<void> {
	if (fake()) return;
	const res = await request(token, `${API}/repos/${fullName}/keys/${id}`, { method: 'DELETE' });
	// a key GitHub already dropped (token revoked, repo gone) is not an error
	if (res.status !== 204 && res.status !== 404) throw errorFor(res);
}

// ---- webhooks -----------------------------------------------------------------------------------
let fakeHookId = 1000;
/** Adds a push webhook to the repository (the `repo` scope covers repository webhooks). */
export async function createPushHook(
	token: string,
	fullName: string,
	hook: { url: string; secret: string }
): Promise<number> {
	if (fake()) {
		if (!fakeTokenOk(token)) throw new GitHostError('unauthorized', 'Bad credentials');
		return ++fakeHookId;
	}
	const { data } = await json<{ id: number }>(token, `${API}/repos/${fullName}/hooks`, {
		method: 'POST',
		body: {
			name: 'web',
			active: true,
			events: ['push'],
			config: { url: hook.url, content_type: 'json', secret: hook.secret, insecure_ssl: '0' }
		}
	});
	return data.id;
}

export async function deletePushHook(token: string, fullName: string, id: number): Promise<void> {
	if (fake()) return;
	const res = await request(token, `${API}/repos/${fullName}/hooks/${id}`, { method: 'DELETE' });
	// a hook someone already removed on GitHub is not an error
	if (res.status !== 204 && res.status !== 404) throw errorFor(res);
}

// ---- OAuth device flow ---------------------------------------------------------------------------
/**
 * Why GitHub refused to start a device flow, or null when it did not. Its 404 means it does not
 * know the client ID: read as any other 404 it said "repository not found".
 */
export function deviceCodeError(
	res: Pick<SafeResponse, 'status' | 'headers' | 'text'>
): GitHostError | null {
	if (res.status === 404) return new GitHostError('client_id_unknown', 'unknown client ID', 404);
	if (/device_flow_disabled/.test(res.text))
		return new GitHostError('device_flow_disabled', 'device flow is off', res.status);
	return res.status === 200 ? null : errorFor(res);
}

export async function requestDeviceCode(clientId: string): Promise<DeviceCode> {
	if (fake()) {
		fakeDevicePolls = 0;
		return {
			deviceCode: 'fake-device-code',
			userCode: 'ABCD-1234',
			verificationUri: 'https://github.com/login/device',
			expiresIn: 900,
			interval: 1
		};
	}
	const res = await request(null, `${WEB}/login/device/code`, {
		method: 'POST',
		body: { client_id: clientId, scope: DEVICE_SCOPE },
		accept: 'application/json'
	});
	const refused = deviceCodeError(res);
	if (refused) throw refused;
	const d = JSON.parse(res.text) as {
		device_code?: string;
		user_code?: string;
		verification_uri?: string;
		expires_in?: number;
		interval?: number;
		error?: string;
		error_description?: string;
	};
	if (d.error || !d.device_code || !d.user_code)
		throw new GitHostError('other', d.error_description ?? d.error ?? 'device flow failed');
	return {
		deviceCode: d.device_code,
		userCode: d.user_code,
		verificationUri: d.verification_uri ?? 'https://github.com/login/device',
		expiresIn: d.expires_in ?? 900,
		interval: d.interval ?? 5
	};
}

/** One poll of the token endpoint; `pending` means ask again after `interval` seconds. */
export async function pollDeviceToken(
	clientId: string,
	deviceCode: string,
	interval: number
): Promise<DeviceToken> {
	if (fake()) {
		fakeDevicePolls++;
		return fakeDevicePolls < 2
			? { state: 'pending', interval }
			: { state: 'ok', accessToken: 'gho_e2eFakeOauthTokenForOctocat000000', scope: DEVICE_SCOPE };
	}
	const res = await request(null, `${WEB}/login/oauth/access_token`, {
		method: 'POST',
		body: {
			client_id: clientId,
			device_code: deviceCode,
			grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
		},
		accept: 'application/json'
	});
	if (res.status !== 200) throw errorFor(res);
	const d = JSON.parse(res.text) as {
		access_token?: string;
		scope?: string;
		error?: string;
		error_description?: string;
		interval?: number;
	};
	if (d.access_token) return { state: 'ok', accessToken: d.access_token, scope: d.scope ?? '' };
	switch (d.error) {
		case 'authorization_pending':
			return { state: 'pending', interval };
		case 'slow_down':
			return { state: 'pending', interval: d.interval ?? interval + 5 };
		default:
			throw new GitHostError('other', d.error ?? 'device flow failed');
	}
}
