// Client-safe shapes of the Git accounts feature (the page data and the account picker).
export type GitAccountView = {
	id: string;
	login: string;
	name: string | null;
	avatarUrl: string | null;
	tokenKind: 'pat' | 'oauth';
	scopes: string[];
	status: 'ok' | 'invalid';
	checkedAt: string | null;
	createdAt: string;
	/** Apps whose repository was picked through this account. */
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
