// Accounts on Git servers: rows in `git_account` with the token encrypted at rest. The token is used only for
// API calls (account check, repository and branch lists) and for cloning the apps picked from the
// account (git-access.ts). Device-flow sessions live in memory while the user authorises on github.com.
import { youngerThan } from '#lib/shared/age.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { errMessage } from '#lib/shared/error-message.js';
import { audit } from '#lib/server/platform/audit.js';
import { keepNewest } from '#lib/server/platform/cache.js';
import { asc, eq } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { gitAccount } from '#lib/server/db/schema.js';
import * as gh from '#lib/server/git/github.js';
import * as host from '#lib/server/git/git-host.js';
import { GITHUB_URL, type GitProvider } from '#lib/git-accounts.js';
import { log } from '#lib/server/log.js';
import { slugify } from '#lib/server/platform/slug.js';

export type GitAccountRow = typeof gitAccount.$inferSelect;
export type GitAccountSummary = {
	id: string;
	provider: GitProvider;
	baseUrl: string;
	login: string;
	name: string | null;
	avatarUrl: string | null;
	tokenKind: GitAccountRow['tokenKind'];
	scopes: string[];
	status: GitAccountRow['status'];
	checkedAt: string | null;
	createdAt: string;
};
const LIST_TTL_MS = 60_000;

export function listGitAccounts(db: Db = getDb()): GitAccountRow[] {
	return db.select().from(gitAccount).orderBy(asc(gitAccount.login)).all();
}
export function getGitAccount(id: string, db: Db = getDb()): GitAccountRow | undefined {
	return db.select().from(gitAccount).where(eq(gitAccount.id, id)).get();
}
export const summarizeAccount = (r: GitAccountRow): GitAccountSummary => ({
	id: r.id,
	provider: r.provider,
	baseUrl: r.baseUrl,
	login: r.login,
	name: r.name,
	avatarUrl: r.avatarUrl,
	tokenKind: r.tokenKind,
	scopes: r.scopes ? r.scopes.split(',') : [],
	status: r.status,
	checkedAt: r.checkedAt,
	createdAt: r.createdAt
});
export const accountToken = (row: Pick<GitAccountRow, 'tokenEnc'>): string =>
	decryptSecret(row.tokenEnc);
/** The account's server with its token, for calls and clones. */
export const hostRef = (row: GitAccountRow): host.HostRef => ({
	provider: row.provider,
	baseUrl: row.baseUrl,
	token: accountToken(row)
});

/**
 * Checks the token against `GET /user` and stores the account; a second token for the same login
 * replaces the first (re-authorisation). Throws `GitHostError`.
 */
export async function addGitAccount(
	input: {
		token: string;
		kind: GitAccountRow['tokenKind'];
		clientId?: string | null;
		provider?: GitProvider;
		baseUrl?: string;
	},
	db: Db = getDb()
): Promise<GitAccountRow> {
	const provider = input.provider ?? 'github';
	const baseUrl = provider === 'github' ? GITHUB_URL : (input.baseUrl ?? GITHUB_URL);
	const user = await host.getUser({ provider, baseUrl, token: input.token });
	const now = new Date().toISOString();
	const all = listGitAccounts(db);
	const existing = all.find((a) => a.login === user.login && a.baseUrl === baseUrl);
	// the same name on two servers is two accounts
	const name = slugify(user.login) || `${provider}-${user.id}`;
	const free = (id: string) => !all.some((a) => a.id === id);
	let id = existing?.id ?? name;
	if (!existing && !free(id)) id = `${name}-${slugify(new URL(baseUrl).host)}`.slice(0, 64);
	for (let n = 2; !existing && !free(id); n++) id = `${name}-${n}`;
	const values = {
		login: user.login,
		name: user.name,
		avatarUrl: user.avatarUrl,
		tokenEnc: encryptSecret(input.token),
		tokenKind: input.kind,
		scopes: user.scopes.join(','),
		oauthClientId: input.clientId ?? null,
		status: 'ok' as const,
		checkedAt: now,
		updatedAt: now
	};
	if (existing) db.update(gitAccount).set(values).where(eq(gitAccount.id, id)).run();
	else
		db.insert(gitAccount)
			.values({ id, provider, baseUrl, createdAt: now, ...values })
			.run();
	repoCache.delete(id);
	return getGitAccount(id, db)!;
}

/** Re-runs the account check; an unauthorized answer marks the row invalid instead of throwing. */
export async function recheckGitAccount(id: string, db: Db = getDb()): Promise<GitAccountRow> {
	const row = getGitAccount(id, db);
	if (!row) throw new Error('account not found');
	const now = new Date().toISOString();
	try {
		const user = await host.getUser(hostRef(row));
		db.update(gitAccount)
			.set({
				login: user.login,
				name: user.name,
				avatarUrl: user.avatarUrl,
				scopes: user.scopes.join(','),
				status: 'ok',
				checkedAt: now,
				updatedAt: now
			})
			.where(eq(gitAccount.id, id))
			.run();
	} catch (e) {
		if (e instanceof gh.GitHostError && e.code === 'unauthorized') {
			db.update(gitAccount)
				.set({ status: 'invalid', checkedAt: now, updatedAt: now })
				.where(eq(gitAccount.id, id))
				.run();
		} else throw e;
	}
	return getGitAccount(id, db)!;
}

export function removeGitAccount(id: string, db: Db = getDb()): void {
	db.delete(gitAccount).where(eq(gitAccount.id, id)).run();
	repoCache.delete(id);
}

// ---- repositories and branches (short cache per account) ---------------------------------------
const repoCache = new Map<string, { at: number; repos: gh.GhRepo[] }>();

export async function accountRepos(
	row: GitAccountRow,
	opts: { force?: boolean } = {}
): Promise<gh.GhRepo[]> {
	const hit = repoCache.get(row.id);
	if (!opts.force && hit && youngerThan(hit.at, LIST_TTL_MS)) return hit.repos;
	const repos = await host.listRepos(hostRef(row));
	repoCache.delete(row.id);
	repoCache.set(row.id, { at: Date.now(), repos });
	keepNewest(repoCache, 200);
	return repos;
}
const branchCache = new Map<string, { at: number; branches: gh.GhBranch[] }>();
export const resetRepoCache = () => {
	repoCache.clear();
	branchCache.clear();
};

export async function accountBranches(
	row: GitAccountRow,
	fullName: string,
	opts: { force?: boolean } = {}
): Promise<gh.GhBranch[]> {
	const key = `${row.id}:${fullName}`;
	const hit = branchCache.get(key);
	if (!opts.force && hit && youngerThan(hit.at, LIST_TTL_MS)) return hit.branches;
	const branches = await host.listBranches(hostRef(row), fullName);
	branchCache.delete(key);
	branchCache.set(key, { at: Date.now(), branches });
	keepNewest(branchCache, 200, LIST_TTL_MS);
	return branches;
}

/** `owner/name`; a GitLab project may lie deeper (`group/team/name`). No segment starts with a dot. */
export const REPO_RE =
	/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}(?:\/[A-Za-z0-9_][A-Za-z0-9._-]{0,99}){1,10}$/;
/** The address an app picked from an account is stored and shown with. */
export const repoUrl = (
	account: Pick<GitAccountRow, 'provider' | 'baseUrl'>,
	fullName: string
): string =>
	account.provider === 'github'
		? `git@github.com:${fullName}.git`
		: `${account.baseUrl}/${fullName}.git`;

// ---- OAuth device flow ---------------------------------------------------------------------------
export type DeviceSession = {
	id: string;
	clientId: string;
	userCode: string;
	verificationUri: string;
	expiresAt: string;
	status: 'pending' | 'done' | 'failed' | 'expired';
	accountId: string | null;
	error: string | null;
};
/** Who started the flow: the account it ends in is written to the audit log in their name. */
export type DeviceActor = { actor: string; ip?: string };
const sessions = new Map<
	string,
	DeviceSession & { deviceCode: string; interval: number; by: DeviceActor | null }
>();
const SESSION_KEEP_MS = 10 * 60_000;

/** Asks GitHub for a user code and starts polling for the token in the background. */
export async function startDeviceFlow(
	clientId: string,
	db: Db = getDb(),
	by: DeviceActor | null = null
): Promise<DeviceSession> {
	const code = await gh.requestDeviceCode(clientId);
	const id = crypto.randomUUID();
	const s = {
		id,
		clientId,
		userCode: code.userCode,
		verificationUri: code.verificationUri,
		expiresAt: new Date(Date.now() + code.expiresIn * 1000).toISOString(),
		status: 'pending' as const,
		accountId: null,
		error: null,
		deviceCode: code.deviceCode,
		interval: code.interval,
		by
	};
	sessions.set(id, s);
	void pollLoop(id, db);
	return publicSession(s);
}

const publicSession = (s: DeviceSession): DeviceSession => ({
	id: s.id,
	clientId: s.clientId,
	userCode: s.userCode,
	verificationUri: s.verificationUri,
	expiresAt: s.expiresAt,
	status: s.status,
	accountId: s.accountId,
	error: s.error
});

export function getDeviceSession(id: string): DeviceSession | undefined {
	const s = sessions.get(id);
	return s ? publicSession(s) : undefined;
}

/**
 * Gives an attempt up: the loop that asks GitHub ends at its next turn. A closed dialog left it
 * asking until the code ran out, a quarter of an hour of requests for nobody.
 * One that is done stays for the dialog that may still read it. True when one was given up.
 */
export function cancelDeviceFlow(id: string): boolean {
	const s = sessions.get(id);
	if (s?.status !== 'pending') return false;
	return sessions.delete(id);
}

async function pollLoop(id: string, db: Db): Promise<void> {
	const s = sessions.get(id);
	if (!s) return;
	while (s.status === 'pending') {
		if (Date.now() > Date.parse(s.expiresAt)) {
			s.status = 'expired';
			break;
		}
		await sleep(s.interval * 1000);
		// given up meanwhile (`cancelDeviceFlow`)
		if (!sessions.has(id)) return;
		try {
			const r = await gh.pollDeviceToken(s.clientId, s.deviceCode, s.interval);
			if (r.state === 'pending') {
				s.interval = r.interval;
				continue;
			}
			const row = await addGitAccount(
				{ token: r.accessToken, kind: 'oauth', clientId: s.clientId },
				db
			);
			s.accountId = row.id;
			s.status = 'done';
			// The account is added here, in the background, minutes after the action that started
			// the flow: the audit log had the start and never the account.
			if (s.by) audit(s.by.actor, 'git.account.add', row.id, { via: 'device' }, s.by.ip, db);
		} catch (e) {
			s.status = 'failed';
			s.error = errMessage(e);
			log.warn({ err: e }, 'github device flow failed');
		}
	}
	setTimeout(() => sessions.delete(id), SESSION_KEEP_MS).unref();
}
