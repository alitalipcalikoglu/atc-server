// What a password of a panel account must be. Apart from the panel: the recovery script sets a
// password from the command line and imports this (audit 2026-12-23: it checked the length alone).
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

export type PasswordProblem = 'too_short' | 'too_long' | 'contains_username' | 'common';

const DENY = [
	'password',
	'passw0rd',
	'123456',
	'12345678',
	'qwerty',
	'letmein',
	'admin',
	'welcome',
	'iloveyou',
	'abc123'
];

/** Returns the first policy violation, or null when the password is acceptable. */
export function checkPasswordPolicy(password: string, username: string): PasswordProblem | null {
	if (password.length < PASSWORD_MIN) return 'too_short';
	if (password.length > PASSWORD_MAX) return 'too_long';
	const lower = password.toLowerCase();
	if (username && lower.includes(username.toLowerCase())) return 'contains_username';
	const stripped = lower.replace(/[^a-z0-9]/g, '');
	if (
		DENY.some((d) => stripped === d || (stripped.startsWith(d) && stripped.length <= d.length + 4))
	)
		return 'common';
	if (/^(.)\1+$/.test(password)) return 'common';
	return null;
}
