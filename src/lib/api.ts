// The REST API as the pages see it: the sections a key may reach and the key list (no tokens).
export const API_SECTIONS = [
	'server',
	'alerts',
	'sites',
	'apps',
	'docker',
	'databases',
	'services',
	'backups',
	'jobs'
] as const;
export type ApiSection = (typeof API_SECTIONS)[number];
export type ApiLevel = 'read' | 'write';
export type ApiScope = `${ApiSection}:${ApiLevel}`;

/** Sections that only read: nothing in them changes anything. */
export const READ_ONLY_SECTIONS: readonly ApiSection[] = ['alerts', 'jobs'];

export const isApiScope = (s: string): s is ApiScope => {
	const [section, level] = s.split(':');
	return (
		API_SECTIONS.includes(section as ApiSection) &&
		(level === 'read' || (level === 'write' && !READ_ONLY_SECTIONS.includes(section as ApiSection)))
	);
};

/** A write scope includes reading the same section. */
export const scopeAllows = (granted: readonly string[], needed: ApiScope): boolean => {
	if (granted.includes(needed)) return true;
	const [section, level] = needed.split(':');
	return level === 'read' && granted.includes(`${section}:write`);
};

/** How long a new key may live, in days. */
export const API_EXPIRY_DAYS = ['never', '1', '7', '30', '90', '365'] as const;

/** Shown before the secret part of every token, so a leaked one is easy to find in a scan. */
export const API_TOKEN_PREFIX = 'atc_';

export type ApiKeyView = {
	id: string;
	name: string;
	/** The token's first characters, to tell keys apart. */
	prefix: string;
	scopes: ApiScope[];
	allowIps: string[] | null;
	expiresAt: string | null;
	expired: boolean;
	lastUsedAt: string | null;
	lastUsedIp: string | null;
	createdAt: string;
};

/** One endpoint as the documentation lists it. */
export type ApiEndpointView = {
	method: 'GET' | 'POST';
	path: string;
	scope: ApiScope;
	summary: string;
};
