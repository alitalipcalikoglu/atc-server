// What `npm run update` runs. Without `--from` it could only update an installation that kept a
// source checkout: on every other one it printed its usage, and the newest release was installed
// by fetching the installer by hand.
import { open } from './rekey-core.mjs';
import { pickRelease } from './releases.mjs';

/**
 * The installer to run and its arguments, or null when there is none to run.
 * - `--from <dir>`: that source tree or unpacked release;
 * - a source checkout kept beside the installation: that;
 * - otherwise the installer of the release in use, which fetches the release (the newest one unless
 *   `release` names another) from `repo` and checks its checksum before anything of it is run.
 * @param {{ from?: string, appDir: string, exists: (path: string) => boolean, repo?: string, release?: string }} o
 */
export function updatePlan({ from, appDir, exists, repo, release = 'latest' }) {
	if (from) return { installer: `${from}/install.sh`, args: ['--from', from, '--yes'] };
	if (exists(`${appDir}/src/install.sh`))
		return { installer: `${appDir}/src/install.sh`, args: ['--from', `${appDir}/src`, '--yes'] };
	if (exists(`${appDir}/current/install.sh`))
		return {
			installer: `${appDir}/current/install.sh`,
			args: ['--release', release, ...(repo ? ['--repo', repo] : []), '--yes']
		};
	return null;
}

/**
 * Where the panel takes its updates from (Settings › Updates); null when nothing was set there.
 * Throws when it cannot be read: a database or a token that does not open.
 * @param {import('better-sqlite3').Database} db @param {string} key APP_KEY
 * @returns {{ repo?: string, token: string | null, includePrerelease: boolean, settled: boolean } | null}
 */
export function updateSource(db, key) {
	const row = /** @type {{ value: string } | undefined} */ (
		db.prepare("SELECT value FROM setting WHERE key = 'update_source'").get()
	);
	if (!row) return null;
	const set = JSON.parse(row.value);
	const token = set.tokenEnc ? open(set.tokenEnc, key) : null;
	if (set.tokenEnc && token === null) throw new Error('the token does not open with APP_KEY');
	return {
		repo: /^[\w.-]+\/[\w.-]+$/.test(set.repo ?? '') ? set.repo : undefined,
		token,
		includePrerelease: set.includePrerelease === true,
		settled: set.settled === true
	};
}

/**
 * The release to ask the installer for: `latest`, which GitHub answers itself, or the one the
 * settings allow; null when they allow none yet.
 * @param {{ repo: string, token: string | null, includePrerelease: boolean, settled: boolean }} source
 * @param {typeof fetch} [get]
 */
export async function releaseFor(source, get = fetch) {
	if (!source.settled && !source.includePrerelease) return 'latest';
	const res = await get(`https://api.github.com/repos/${source.repo}/releases?per_page=100`, {
		headers: {
			accept: 'application/vnd.github+json',
			'x-github-api-version': '2022-11-28',
			...(source.token ? { authorization: `Bearer ${source.token}` } : {})
		},
		signal: AbortSignal.timeout(30_000)
	});
	if (!res.ok) throw new Error(`GitHub API ${res.status}`);
	return pickRelease(await res.json(), source)?.tag_name ?? null;
}
