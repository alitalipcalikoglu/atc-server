// One reading of "where the files come from" for every form that asks it: the create dialog of an app,
// its repository inspection, and the source cards of an app and of a site.
import { z } from 'zod';
import type { DeploySource } from '#lib/apps.js';
import { branchName, gitUrl, type AppSource } from '#lib/server/apps/source.js';
import { sharedPath } from '#lib/server/apps/release-path.js';
import { getGitAccount, listGitAccounts, REPO_RE, repoUrl } from '#lib/server/git/git-accounts.js';
import type { AccountOption } from '#lib/git-accounts.js';
import * as m from '#lib/paraglide/messages.js';

export const SOURCE_FIELDS = [
	'sourceKind',
	'url',
	'branch',
	'accountId',
	'repo',
	'submodules'
] as const;

/** `./apps/web/` and `/apps/web` are what people type for `apps/web`. */
export const cleanFolder = (text: string): string =>
	text
		.trim()
		.replace(/^(\.?\/)+/, '')
		.replace(/\/+$/, '');

/** A folder of the repository as typed; empty = its top. */
export const folderField = z
	.string()
	.max(200)
	.transform(cleanFolder)
	.pipe(z.union([z.literal(''), sharedPath]))
	.default('');

export const sourceForm = z
	.object({
		sourceKind: z.enum(['git', 'account']).optional(),
		url: z.string().max(500).default(''),
		branch: z.string().max(300).default(''),
		accountId: z.string().max(64).default(''),
		repo: z.string().max(500).default(''),
		submodules: z.enum(['1', '0']).default('0')
	})
	.strict();

export type GitSource = Extract<AppSource, { kind: 'git' }>;
export type ReadSource =
	{ ok: true; source: GitSource } | { ok: false; fieldErrors: Record<string, string> };

export function readSource(raw: Partial<z.infer<typeof sourceForm>>): ReadSource {
	const fieldErrors: Record<string, string> = {};
	if (!branchName.safeParse(raw.branch ?? '').success)
		fieldErrors.branch = m.sites_source_error_branch();
	const branch = raw.branch ?? '';
	if (raw.sourceKind !== 'account') {
		if (!gitUrl.safeParse(raw.url ?? '').success) fieldErrors.url = m.sites_source_error_url();
		return Object.keys(fieldErrors).length
			? { ok: false, fieldErrors }
			: { ok: true, source: { kind: 'git', url: raw.url!.trim(), branch } };
	}
	const account = raw.accountId ? getGitAccount(raw.accountId) : undefined;
	if (!account) fieldErrors.accountId = m.apps_error_account();
	const repo = raw.repo ?? '';
	if (!REPO_RE.test(repo)) fieldErrors.repo = m.apps_error_repo();
	if (!account || Object.keys(fieldErrors).length) return { ok: false, fieldErrors };
	const submodules = raw.submodules === '1' ? { submodules: true } : {};
	return {
		ok: true,
		source: {
			kind: 'git',
			url: repoUrl(account, repo),
			branch,
			accountId: account.id,
			repo,
			...submodules
		}
	};
}

/**
 * What is saved when `next` takes the place of `before`. The panel's own key for the repository is
 * kept, so going back to an address does not need a new one; a form that only knows address and
 * branch does not change how the same address is reached.
 */
export function replaceSource(
	before: AppSource | null,
	next: GitSource,
	asked: 'git' | 'account' | undefined
): GitSource {
	if (before?.kind !== 'git') return next;
	if (asked === undefined && before.url === next.url) return { ...before, branch: next.branch };
	return { ...next, publicKey: before.publicKey };
}

/** The source as the deploy cards show it; null when there is no repository. */
export function sourceView(
	source: AppSource | null
): Extract<DeploySource, { kind: 'git' }> | null {
	if (source?.kind !== 'git') return null;
	const account = source.accountId ? getGitAccount(source.accountId) : undefined;
	return {
		kind: 'git',
		url: source.url,
		branch: source.branch,
		// an account's repository is cloned with its token: there is no key to show
		publicKey: source.accountId ? '' : (source.publicKey ?? ''),
		repo: source.accountId ? (source.repo ?? null) : null,
		accountId: source.accountId ?? null,
		submodules: source.submodules === true,
		webUrl: account && source.repo ? `${account.baseUrl}/${source.repo}` : null,
		folder: source.folder ?? ''
	};
}

/** Accounts a repository can be picked from. */
export const accountOptions = (): AccountOption[] =>
	listGitAccounts().map((a) => ({
		id: a.id,
		login: a.login,
		provider: a.provider,
		baseUrl: a.baseUrl
	}));
