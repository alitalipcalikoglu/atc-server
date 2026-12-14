// Updates the installation from a source checkout or a release tarball (re-runs the installer, keeps config).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { APP_DIR } from './lib/env.mjs';

const i = process.argv.indexOf('--from');
const from =
	i >= 0 ? process.argv[i + 1] : existsSync(`${APP_DIR}/src`) ? `${APP_DIR}/src` : undefined;
if (!from) {
	console.error('Kullanım: npm run update -- --from <kaynak dizini>');
	process.exit(1);
}
execFileSync('bash', [`${from}/install.sh`, '--from', from, '--yes'], { stdio: 'inherit' });
