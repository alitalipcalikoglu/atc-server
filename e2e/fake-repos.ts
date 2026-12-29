// TEST ONLY: the repositories the stand-in for the agent can look into (e2e/fake-jobs.ts), told apart
// by their address, in the lines of the panel's probe script (src/lib/server/apps/repo-probe.ts).

/** What the package manager keeps after an install. */
export const PM_CACHES_BYTES = 310 * 1024 * 1024;

const listed = (paths: string[]): string[] => paths.map((p) => `F ${p}`);
const file = (name: string, content: string): string =>
	`C ${name} ${Buffer.from(content).toString('base64')}`;

export function repositoryAnswers(
	url: string,
	root = ''
): string[] | { code: number; lines: string[] } {
	if (url.includes('unreachable'))
		return { code: 128, lines: ['fatal: unable to access the repository'] };
	// `monorepo` in the address has its projects in folders
	if (url.includes('monorepo') && !root)
		return listed(['apps/api/package.json', 'apps/web/package.json']);
	// `python` in the address is a project the panel builds as an image
	if (url.includes('python')) return listed(['requirements.txt', 'app.py']);
	// `php-<version>` in the address is a project for that version of PHP
	const php = /php-(\d\.\d)/.exec(url)?.[1];
	if (php)
		return [
			...listed(['public/index.php']),
			file('composer.json', JSON.stringify({ require: { php: `~${php}.0` } }))
		];
	return [
		...listed(['package-lock.json', 'public/uploads/.gitkeep'].map((p) => root + p)),
		file('package.json', '{"scripts":{"start":"node server.js"}}'),
		// `node-<major>` in the address asks for that version (one the server lacks)
		file('.nvmrc', `${/node-(\d+)/.exec(url)?.[1] ?? '22'}\n`),
		file(
			'.env.example',
			'DATABASE_URL=file:./data/app.db\nSESSION_SECRET=\nMAIL_FROM=noreply@example.com\n'
		)
	];
}
