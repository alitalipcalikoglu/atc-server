// GitHub accounts: rows in `git_account` with the token encrypted at rest. The token is used only for
// API calls (account check, repository and branch lists) and for cloning the apps picked from the
// account (git-access.ts). Device-flow sessions live in memory while the user authorises on github.com.
import { asc, eq } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { gitAccount } from '#lib/server/db/schema.js';
import * as gh from '#lib/server/github.js';
import { log } from '#lib/server/log.js';
import { slugify } from '#lib/server/sites.js';

export type GitAccountRow = typeof gitAccount.$inferSelect;
export type GitAccountSummary = {
	id: string;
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

/**
 * Checks the token against `GET /user` and stores the account; a second token for the same login
 * replaces the first (re-authorisation). Throws `GitHubError`.
 */
export async function addGitAccount(
	input: { token: string; kind: GitAccountRow['tokenKind']; clientId?: string | null },
	db: Db = getDb()
): Promise<GitAccountRow> {
	const user = await gh.getUser(input.token);
	const now = new Date().toISOString();
	const existing = listGitAccounts(db).find((a) => a.login === user.login);
	const id = existing?.id ?? (slugify(user.login) || `gh-${user.id}`);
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
			.values({ id, provider: 'github', createdAt: now, ...values })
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
		const user = await gh.getUser(accountToken(row));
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
		if (e instanceof gh.GitHubError && e.code === 'unauthorized') {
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
	if (!opts.force && hit && Date.now() - hit.at < LIST_TTL_MS) return hit.repos;
	const repos = await gh.listRepos(accountToken(row));
	repoCache.set(row.id, { at: Date.now(), repos });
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
	if (!opts.force && hit && Date.now() - hit.at < LIST_TTL_MS) return hit.branches;
	const branches = await gh.listBranches(accountToken(row), fullName);
	branchCache.set(key, { at: Date.now(), branches });
	return branches;
}

/** `owner/name` of a GitHub repository. */
export const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
export const repoSshUrl = (fullName: string) => `git@github.com:${fullName}.git`;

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
const sessions = new Map<string, DeviceSession & { deviceCode: string; interval: number }>();
const SESSION_KEEP_MS = 10 * 60_000;

/** Asks GitHub for a user code and starts polling for the token in the background. */
export async function startDeviceFlow(clientId: string, db: Db = getDb()): Promise<DeviceSession> {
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
		interval: code.interval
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

async function pollLoop(id: string, db: Db): Promise<void> {
	const s = sessions.get(id);
	if (!s) return;
	while (s.status === 'pending') {
		if (Date.now() > Date.parse(s.expiresAt)) {
			s.status = 'expired';
			break;
		}
		await new Promise((r) => setTimeout(r, s.interval * 1000));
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
		} catch (e) {
			s.status = 'failed';
			s.error = e instanceof Error ? e.message : String(e);
			log.warn({ err: e }, 'github device flow failed');
		}
	}
	setTimeout(() => sessions.delete(id), SESSION_KEEP_MS).unref();
}
