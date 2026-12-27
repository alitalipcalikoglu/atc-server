// Who can still get into the server over SSH and administer it. The agent refuses a change that
// would leave nobody, the Security page says so before; both ask here.

export type SshAdmin = {
	name: string;
	/** Has an authorized key it can sign in with: the account is not past its day, sshd lets it in. */
	key: boolean;
	/** Has a password that can be typed (a locked or empty one cannot), with the same meaning. */
	password: boolean;
};

export type SshAccess = {
	permitRootLogin: string;
	passwordAuthentication: boolean;
	pubkeyAuthentication: boolean;
	/** root and the members of the administrators' group with a login shell. */
	admins: readonly SshAdmin[];
};

/** The administrators SSH lets in with these settings. */
export function whoCanEnter(a: SshAccess): string[] {
	return a.admins
		.filter((u) => {
			const byKey = a.pubkeyAuthentication && u.key;
			const byPassword = a.passwordAuthentication && u.password;
			if (u.name !== 'root') return byKey || byPassword;
			if (a.permitRootLogin === 'no') return false;
			return byKey || (a.permitRootLogin === 'yes' && byPassword);
		})
		.map((u) => u.name);
}

/** What a change does to who may enter; only what it touches is given. */
export type SshChange = Partial<Omit<SshAccess, 'admins'>> & {
	/** An administrator who is deleted or loses the administrators' group. */
	removeAdmin?: string;
	/** A user who loses the last key. */
	loseKey?: string;
};

export const afterChange = (a: SshAccess, change: SshChange): SshAccess => ({
	permitRootLogin: change.permitRootLogin ?? a.permitRootLogin,
	passwordAuthentication: change.passwordAuthentication ?? a.passwordAuthentication,
	pubkeyAuthentication: change.pubkeyAuthentication ?? a.pubkeyAuthentication,
	admins: a.admins
		.filter((u) => u.name !== change.removeAdmin)
		.map((u) => (u.name === change.loseKey ? { ...u, key: false } : u))
});

/**
 * Whether a change shuts out the last administrator. A server nobody could enter before is not made
 * worse by it: the panel must still be able to set it right step by step.
 */
export const locksOut = (a: SshAccess, change: SshChange): boolean =>
	whoCanEnter(a).length > 0 && whoCanEnter(afterChange(a, change)).length === 0;
