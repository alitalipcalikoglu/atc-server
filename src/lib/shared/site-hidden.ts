// What a static site never gives out: every name that begins with a dot, at any depth. Such files
// come along with a repository or an archive (`.env.local`, `.npmrc`, `.git`, `.htpasswd`) and hold
// what was never meant for visitors; a list of names would always miss one. The one exception is the
// folder of well-known addresses at the top (RFC 8615: certificate checks, security.txt, app links),
// and below it a name with a dot is hidden like anywhere else.
//
// One rule for everything that serves or checks a site: Caddy (the two patterns below), the file
// server of static apps (install/static-server.mjs, a file of its own that cannot import this one:
// site-hidden.spec.ts holds both to the same answers) and the look for links at a deploy.

export const WELL_KNOWN = '.well-known';

/** `path` as a visitor asks for it, or as a file lies below the site's folder: `/` between the names. */
export function hiddenInSite(path: string): boolean {
	const names = path.split('/').filter((name) => name !== '');
	return names.some((name, i) => name.startsWith('.') && !(i === 0 && name === WELL_KNOWN));
}

/**
 * The same rule for Caddy, whose patterns (RE2) know no "not followed by": a path is hidden when it
 * matches `below`, or when it matches `top` and not `wellKnown`.
 */
export const HIDDEN_PATTERNS = {
	/** a name with a dot anywhere below the first name */
	below: '^/+[^/]+/(.*/)?\\.',
	/** the first name begins with a dot */
	top: '^/+\\.',
	/** the first name is the well-known folder itself */
	wellKnown: `^/+\\${WELL_KNOWN}(/|$)`
} as const;
