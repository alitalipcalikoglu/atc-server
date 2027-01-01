// Updates the installation: from a source checkout or an unpacked release (`--from`), or, with no
// argument, to the newest release (re-runs the installer, keeps the configuration). The release comes
// from where the panel takes its own (Settings › Updates).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { APP_DIR, panelDbPath, readEnv } from './lib/env.mjs';
import { compareVersions } from './lib/releases.mjs';
import { releaseFor, updatePlan, updateSource } from './lib/update-plan.mjs';
import { say } from './lib/lang.mjs';

const i = process.argv.indexOf('--from');
const where = {
	from: i >= 0 ? process.argv[i + 1] : undefined,
	appDir: APP_DIR,
	exists: existsSync
};
let plan = updatePlan(where);
if (!plan) {
	console.error(
		say(
			'Kullanım: npm run update [-- --from <kaynak dizini>]',
			'Usage: npm run update [-- --from <source folder>]'
		)
	);
	process.exit(1);
}
const env = { ...process.env };
if (plan.args.includes('--release')) {
	const source = panelSource();
	if (source?.repo) {
		let release;
		try {
			release = await releaseFor({ ...source, repo: source.repo });
		} catch (e) {
			console.error(
				say(
					`Sürümler okunamadı (${source.repo}): ${e.message}`,
					`The releases could not be read (${source.repo}): ${e.message}`
				)
			);
			process.exit(1);
		}
		const installed = JSON.parse(readFileSync(`${APP_DIR}/current/package.json`, 'utf8')).version;
		if (!release || (release !== 'latest' && compareVersions(release, installed) < 0)) {
			console.log(
				say(
					`Paneldeki güncelleme ayarlarına uyan daha yeni bir sürüm yok; kurulu sürüm ${installed}.`,
					`No newer release fits the update settings of the panel; ${installed} is installed.`
				)
			);
			process.exit(0);
		}
		plan = updatePlan({ ...where, repo: source.repo, release }) ?? plan;
		// in the environment, which only root reads: nothing of it is in a file or in the arguments
		if (source.token) env.ATC_GITHUB_TOKEN = source.token;
	}
}
execFileSync('bash', [plan.installer, ...plan.args], { stdio: 'inherit', env });

/** What the panel was told; null, with a word about it, when it cannot be read. */
function panelSource() {
	const panel = readEnv('panel');
	try {
		const Database = createRequire(import.meta.url)('better-sqlite3');
		const db = new Database(panelDbPath(panel), { readonly: true, fileMustExist: true });
		try {
			return updateSource(db, panel.APP_KEY ?? '');
		} finally {
			db.close();
		}
	} catch (e) {
		console.error(
			say(
				`Paneldeki güncelleme kaynağı okunamadı (${e.message}); varsayılan depodaki en yeni sürüm kurulacak.`,
				`The update source set in the panel could not be read (${e.message}); the newest release of the default repository will be installed.`
			)
		);
		return null;
	}
}
