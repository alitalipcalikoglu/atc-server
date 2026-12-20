// Client-safe shapes of the Git accounts feature (the page data and the account picker).
export const GIT_PROVIDERS = ['github', 'gitlab', 'gitea'] as const;
export type GitProvider = (typeof GIT_PROVIDERS)[number];
/** Names are the products' own: not translated. */
export const PROVIDER_NAMES: Record<GitProvider, string> = {
	github: 'GitHub',
	gitlab: 'GitLab',
	gitea: 'Gitea / Forgejo'
};
export const GITHUB_URL = 'https://github.com';
export const GITLAB_URL = 'https://gitlab.com';

export type AccountOption = { id: string; login: string; provider: GitProvider; baseUrl: string };

/** How an account reads in a list: the server only where it is not the well-known one. */
export const accountLabel = (a: Omit<AccountOption, 'id'>) =>
	a.provider === 'github' ? a.login : `${a.login} (${new URL(a.baseUrl).host})`;

export type GitAccountView = {
	id: string;
	provider: GitProvider;
	baseUrl: string;
	login: string;
	name: string | null;
	avatarUrl: string | null;
	tokenKind: 'pat' | 'oauth';
	scopes: string[];
	status: 'ok' | 'invalid';
	checkedAt: string | null;
	createdAt: string;
	/** Apps and sites whose repository was picked through this account. */
	apps: number;
};

export type RepoOption = {
	fullName: string;
	private: boolean;
	defaultBranch: string;
	description: string | null;
	pushedAt: string | null;
};
export type BranchOption = { name: string; protected: boolean };

export type DeviceState = {
	status: 'pending' | 'done' | 'failed' | 'expired';
	accountId: string | null;
	error: string | null;
	expiresAt: string;
};
