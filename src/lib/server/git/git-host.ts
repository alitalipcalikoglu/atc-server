// One face for the Git servers an account can be on: GitHub (github.ts), GitLab and Gitea/Forgejo, on
// their public addresses or on one of your own. The token is sent to the account's own server only:
// https, no redirects. An address on the local network is allowed, it is the administrator's choice.
import { errMessage } from '#lib/shared/error-message.js';
import { fake } from '#lib/server/fake.js';
import { safeFetch, type SafeResponse } from '#lib/server/platform/safe-fetch.js';
import * as gh from '#lib/server/git/github.js';
import type { GitProvider } from '#lib/git-accounts.js';

export type HostRef = { provider: GitProvider; baseUrl: string; token: string };
type Init = { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown };

const MAX_PAGES = 10;
const BODY_CAP = 8 * 1024 * 1024;

const apiOf = (h: HostRef) => `${h.baseUrl}/api/${h.provider === 'gitlab' ? 'v4' : 'v1'}`;
const authOf = (h: HostRef): Record<string, string> =>
	h.provider === 'gitlab' ? { 'private-token': h.token } : { authorization: `token ${h.token}` };

async function request(h: HostRef, url: string, init: Init = {}): Promise<SafeResponse> {
	const host = new URL(h.baseUrl).host;
	// a link to the next page comes from the server: it may not take the token anywhere else
	if (new URL(url).origin !== new URL(h.baseUrl).origin)
		throw new gh.GitHostError('other', 'address of another server', null, null, host);
	try {
		return await safeFetch(
			url,
			{
				method: init.method ?? 'GET',
				headers: {
					accept: 'application/json',
					...authOf(h),
					...(init.body === undefined ? {} : { 'content-type': 'application/json' })
				},
				body: init.body === undefined ? undefined : JSON.stringify(init.body),
				timeoutMs: 20_000,
				maxBytes: BODY_CAP
			},
			{ allowPrivate: true }
		);
	} catch (e) {
		throw new gh.GitHostError('network', errMessage(e), null, null, host);
	}
}
async function json<T>(h: HostRef, url: string, init?: Init) {
	const res = await request(h, url, init);
	if (res.status < 200 || res.status >= 300) throw gh.errorFor(res, new URL(h.baseUrl).host);
	return { data: gh.parseBody<T>(res), headers: res.headers };
}
async function paged<T>(h: HostRef, url: string): Promise<T[]> {
	const out: T[] = [];
	let next: string | null = url;
	for (let n = 0; next && n < MAX_PAGES; n++) {
		const r: { data: T[]; headers: Headers } = await json<T[]>(h, next);
		out.push(...r.data);
		next = gh.parseNextLink(r.headers.get('link'));
	}
	return out;
}
const project = (name: string) => encodeURIComponent(name);

// E2E: a GitLab or Gitea of one user with one project
const fakeRepo = (h: HostRef): gh.GhRepo => ({
	fullName: h.provider === 'gitlab' ? 'team/web/site' : 'team/site',
	name: 'site',
	owner: 'team',
	private: true,
	defaultBranch: 'main',
	sshUrl: '',
	description: null,
	pushedAt: null
});

export async function getUser(h: HostRef): Promise<gh.GhUser> {
	if (h.provider === 'github') return gh.getUser(h.token);
	if (fake()) {
		if (h.token.includes('wrong'))
			throw new gh.GitHostError('unauthorized', 'Unauthorized', 401, null, new URL(h.baseUrl).host);
		// `<kind>-<login>`: each test signs in as someone of its own
		return {
			login: h.token.replace(/^[a-z]+-/, ''),
			id: 7,
			name: null,
			avatarUrl: null,
			scopes: []
		};
	}
	const { data } = await json<{
		id: number;
		username?: string;
		login?: string;
		name?: string;
		full_name?: string;
		avatar_url?: string | null;
	}>(h, `${apiOf(h)}/user`);
	const login = data.username ?? data.login;
	if (!login)
		throw new gh.GitHostError(
			'other',
			'the answer names no user',
			null,
			null,
			new URL(h.baseUrl).host
		);
	return {
		login,
		id: data.id,
		name: data.name || data.full_name || null,
		avatarUrl: data.avatar_url ?? null,
		scopes: []
	};
}

/** What the token can read, most recently used first. */
export async function listRepos(h: HostRef): Promise<gh.GhRepo[]> {
	if (h.provider === 'github') return gh.listRepos(h.token);
	if (fake()) return [fakeRepo(h)];
	if (h.provider === 'gitlab') {
		const rows = await paged<{
			path_with_namespace: string;
			path: string;
			visibility?: string;
			default_branch?: string | null;
			ssh_url_to_repo?: string;
			description?: string | null;
			last_activity_at?: string | null;
		}>(
			h,
			`${apiOf(h)}/projects?membership=true&archived=false&order_by=last_activity_at&per_page=100`
		);
		return rows.map((r) => ({
			fullName: r.path_with_namespace,
			name: r.path,
			owner: r.path_with_namespace.slice(0, -(r.path.length + 1)),
			private: r.visibility !== 'public',
			defaultBranch: r.default_branch ?? 'main',
			sshUrl: r.ssh_url_to_repo ?? '',
			description: r.description ?? null,
			pushedAt: r.last_activity_at ?? null
		}));
	}
	const rows = await paged<{
		full_name: string;
		name: string;
		private: boolean;
		default_branch?: string;
		ssh_url?: string;
		description?: string | null;
		updated_at?: string | null;
	}>(h, `${apiOf(h)}/user/repos?limit=50`);
	return rows
		.map((r) => ({
			fullName: r.full_name,
			name: r.name,
			owner: r.full_name.split('/')[0],
			private: r.private,
			defaultBranch: r.default_branch || 'main',
			sshUrl: r.ssh_url ?? '',
			description: r.description || null,
			pushedAt: r.updated_at ?? null
		}))
		.sort((a, b) => (b.pushedAt ?? '').localeCompare(a.pushedAt ?? ''));
}

export async function listBranches(h: HostRef, repo: string): Promise<gh.GhBranch[]> {
	if (h.provider === 'github') return gh.listBranches(h.token, repo);
	if (fake()) return [{ name: 'main', protected: true }];
	const url =
		h.provider === 'gitlab'
			? `${apiOf(h)}/projects/${project(repo)}/repository/branches?per_page=100`
			: `${apiOf(h)}/repos/${repo}/branches?limit=50`;
	return (await paged<{ name: string; protected?: boolean }>(h, url)).map((b) => ({
		name: b.name,
		protected: b.protected === true
	}));
}

const hooksOf = (h: HostRef, repo: string) =>
	h.provider === 'gitlab'
		? `${apiOf(h)}/projects/${project(repo)}/hooks`
		: `${apiOf(h)}/repos/${repo}/hooks`;

/** Adds a push webhook to the repository; resolves with its id there. */
export async function createPushHook(
	h: HostRef,
	repo: string,
	hook: { url: string; secret: string }
): Promise<number> {
	if (h.provider === 'github') return gh.createPushHook(h.token, repo, hook);
	if (fake()) return 2000;
	const body =
		h.provider === 'gitlab'
			? { url: hook.url, token: hook.secret, push_events: true, enable_ssl_verification: true }
			: {
					type: 'gitea',
					active: true,
					events: ['push'],
					config: { url: hook.url, content_type: 'json', secret: hook.secret }
				};
	return (await json<{ id: number }>(h, hooksOf(h, repo), { method: 'POST', body })).data.id;
}

export async function deletePushHook(h: HostRef, repo: string, id: number): Promise<void> {
	if (h.provider === 'github') return gh.deletePushHook(h.token, repo, id);
	if (fake()) return;
	const res = await request(h, `${hooksOf(h, repo)}/${id}`, { method: 'DELETE' });
	if (res.status !== 204 && res.status !== 404) throw gh.errorFor(res, new URL(h.baseUrl).host);
}

/** The user name git sends with the token over https. */
export const gitUser = (h: Pick<HostRef, 'provider'>): string =>
	h.provider === 'github' ? 'x-access-token' : 'oauth2';
