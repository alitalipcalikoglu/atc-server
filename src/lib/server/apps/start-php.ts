// How an app on PHP is started: one process, the server of install/php-server.sh.
import type { AppRow } from '#lib/server/apps/apps.js';
import { phpOf, type PhpSettings } from '#lib/server/apps/php-settings.js';
import type { PlanAgent, StartPlan } from '#lib/server/apps/start-plan.js';
import { INSTALL_DIR } from '#lib/shared/paths.js';

/** What the words of the command line are, the script says at its top. */
export const phpServerArgs = (php: PhpSettings, appDir: string): string[] => [
	`${INSTALL_DIR}/php-server.sh`,
	php.version,
	php.dir || '.',
	// beside the releases: its sockets and the sessions of the visitors outlive a deploy
	`${appDir}/.php`,
	...(['memory', 'upload', 'seconds', 'children'] as const).map((k) => `${k}=${php[k]}`)
];

/** null: the app runs on Node. */
export async function planFromPhp(
	row: Partial<Pick<AppRow, 'php' | 'dir'>> & Pick<AppRow, 'maxMemory'>,
	releaseDir: string,
	exists: PlanAgent['exists']
): Promise<StartPlan | null> {
	const php = phpOf(row);
	if (!php) return null;
	if (!row.dir) throw new Error('the folder of the app is not known');
	if (php.dir && !(await exists(`${releaseDir}/${php.dir}`)))
		throw new Error(
			`folder "${php.dir}" is not in the release: check the folder to publish in the app settings`
		);
	return {
		kind: 'php',
		file: `PHP ${php.version}`,
		entries: [
			{
				name: php.dir || 'index.php',
				script: '/bin/bash',
				interpreter: 'none',
				args: phpServerArgs(php, row.dir),
				nodeArgs: [],
				cwd: null,
				instances: 1,
				execMode: 'fork',
				env: {},
				maxMemory: row.maxMemory,
				autorestart: true,
				cron: null
			}
		]
	};
}
