// Which release an update takes: asked by the panel (src/lib/server/panel/updates.ts) and by
// `atc update`, which took the newest one whatever the panel had been told to wait for.

/** @param {string} v @returns {[number, number, number, string] | null} */
export function parseVersion(v) {
	const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(v.trim());
	return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? ''] : null;
}

/**
 * -1 when a < b, 0 equal, 1 when a > b; a prerelease is lower than its release.
 * @param {string} a @param {string} b @returns {number}
 */
export function compareVersions(a, b) {
	const pa = parseVersion(a);
	const pb = parseVersion(b);
	if (!pa || !pb) return a.localeCompare(b);
	for (const i of /** @type {const} */ ([0, 1, 2]))
		if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
	if (pa[3] === pb[3]) return 0;
	if (!pa[3]) return 1;
	if (!pb[3]) return -1;
	return pa[3] < pb[3] ? -1 : 1;
}

/** How long a release has to be out before a panel that waits for settled ones is offered it. */
export const SETTLED_DAYS = 7;

/**
 * A release whose notes have a security section is not waited for.
 * @param {{ body: string | null }} r
 */
const isSecurity = (r) => /^### (G\u00fcvenlik|Security)\s*$/m.test(r.body ?? '');

/**
 * The newest release the settings allow.
 * @template {{ tag_name: string, body: string | null, published_at: string, prerelease: boolean, draft: boolean }} R
 * @param {R[]} list
 * @param {{ includePrerelease: boolean, settled: boolean }} source
 * @returns {R | null}
 */
export function pickRelease(list, { includePrerelease, settled }, now = Date.now()) {
	const since = now - SETTLED_DAYS * 24 * 3600_000;
	const candidates = list.filter(
		(r) =>
			!r.draft &&
			(includePrerelease || !r.prerelease) &&
			(!settled || Date.parse(r.published_at) <= since || isSecurity(r))
	);
	candidates.sort((a, b) => compareVersions(b.tag_name, a.tag_name));
	return candidates[0] ?? null;
}
