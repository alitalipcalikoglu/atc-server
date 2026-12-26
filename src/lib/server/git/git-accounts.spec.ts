import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/config.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/server/config.js')>();
	return { config: { ...actual.config, APP_KEY: Buffer.alloc(32, 7).toString('base64') } };
});

import { createDb, runMigrations } from '#lib/server/db/index.js';
import { auditLog } from '#lib/server/db/schema.js';
import {
	accountRepos,
	accountToken,
	addGitAccount,
	getDeviceSession,
	listGitAccounts,
	recheckGitAccount,
	removeGitAccount,
	resetRepoCache,
	startDeviceFlow,
	summarizeAccount
} from './git-accounts.js';
import { FAKE_TOKEN, GitHostError } from './github.js';

function freshDb() {
	const db = createDb(':memory:');
	runMigrations(db);
	return db;
}

describe('git accounts (fake GitHub)', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		resetRepoCache();
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
	});

	it('adds an account after the /user check, keeps the token encrypted and lists repositories', async () => {
		const db = freshDb();
		await expect(
			addGitAccount({ token: 'ghp_' + 'x'.repeat(30), kind: 'pat' }, db)
		).rejects.toBeInstanceOf(GitHostError);
		const row = await addGitAccount({ token: FAKE_TOKEN, kind: 'pat' }, db);
		expect(row).toMatchObject({ id: 'octocat', login: 'octocat', scopes: 'repo', status: 'ok' });
		expect(row.tokenEnc).not.toContain(FAKE_TOKEN);
		expect(accountToken(row)).toBe(FAKE_TOKEN);
		expect(summarizeAccount(row)).not.toHaveProperty('tokenEnc');
		const repos = await accountRepos(row);
		expect(repos.map((r) => r.fullName)).toContain('octocat/shop');
		// a second token for the same login replaces the first row
		const again = await addGitAccount({ token: 'gho_' + 'y'.repeat(30), kind: 'oauth' }, db);
		expect(again.id).toBe('octocat');
		expect(again.tokenKind).toBe('oauth');
		expect(listGitAccounts(db)).toHaveLength(1);
		const checked = await recheckGitAccount('octocat', db);
		expect(checked.status).toBe('ok');
		removeGitAccount('octocat', db);
		expect(listGitAccounts(db)).toHaveLength(0);
	});

	it('runs the device flow to a stored oauth account', async () => {
		const db = freshDb();
		const s = await startDeviceFlow('Iv1.fakeclient', db, { actor: 'admin', ip: '203.0.113.9' });
		expect(s).toMatchObject({ status: 'pending', userCode: 'ABCD-1234' });
		await vi.waitFor(() => expect(getDeviceSession(s.id)?.status).toBe('done'), { timeout: 5000 });
		expect(getDeviceSession(s.id)?.accountId).toBe('octocat');
		// audit 2026-12-23: the account added in the background was in no line of the audit log
		expect(db.select().from(auditLog).all()).toMatchObject([
			{ actor: 'admin', action: 'git.account.add', target: 'octocat', ip: '203.0.113.9' }
		]);
		expect(listGitAccounts(db)[0]).toMatchObject({
			tokenKind: 'oauth',
			oauthClientId: 'Iv1.fakeclient'
		});
	});
});
