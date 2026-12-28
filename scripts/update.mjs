// Updates the installation: from a source checkout or an unpacked release (`--from`), or, with no
// argument, to the newest signed release (re-runs the installer, keeps the configuration).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { APP_DIR } from './lib/env.mjs';
import { updatePlan } from './lib/update-plan.mjs';
import { say } from './lib/lang.mjs';

const i = process.argv.indexOf('--from');
const plan = updatePlan({
	from: i >= 0 ? process.argv[i + 1] : undefined,
	appDir: APP_DIR,
	exists: existsSync
});
if (!plan) {
	console.error(
		say(
			'Kullanım: npm run update [-- --from <kaynak dizini>]',
			'Usage: npm run update [-- --from <source folder>]'
		)
	);
	process.exit(1);
}
execFileSync('bash', [plan.installer, ...plan.args], { stdio: 'inherit' });
