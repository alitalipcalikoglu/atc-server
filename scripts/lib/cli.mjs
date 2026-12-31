// Shared by the command-line scripts: arguments read strictly, and the lock of installations.
import { spawnSync } from 'node:child_process';
import { say } from './lang.mjs';

/** An argument the command does not know, or one too many: said, and nothing is done. */
export class CliError extends Error {}

/**
 * Reads the arguments of a command. Anything it does not name is refused: a mistyped option used to
 * be passed over, so `restore <copy> --verfy` restored for real.
 * @param {string[]} argv
 * @param {{ flags?: string[], values?: string[], positionals?: number }} known options without a
 *   value, options with one (`--name value` or `--name=value`), and how many other words at most
 * @returns {{ flags: Set<string>, values: Record<string, string>, rest: string[] }}
 */
export function parseArgs(argv, { flags = [], values = [], positionals = 0 } = {}) {
	const out = { flags: new Set(), values: /** @type {Record<string, string>} */ ({}), rest: [] };
	for (let i = 0; i < argv.length; i++) {
		const word = argv[i];
		if (!word.startsWith('-') || word === '-') {
			if (out.rest.length >= positionals)
				throw new CliError(say(`fazladan argüman: ${word}`, `one argument too many: ${word}`));
			out.rest.push(word);
			continue;
		}
		const eq = word.indexOf('=');
		const name = eq > 0 ? word.slice(0, eq) : word;
		if (flags.includes(name)) {
			if (eq > 0) throw new CliError(say(`${name} değer almaz`, `${name} takes no value`));
			if (out.flags.has(name))
				throw new CliError(say(`${name} iki kez yazılmış`, `${name} is given twice`));
			out.flags.add(name);
		} else if (values.includes(name)) {
			if (name in out.values)
				throw new CliError(say(`${name} iki kez yazılmış`, `${name} is given twice`));
			const value = eq > 0 ? word.slice(eq + 1) : argv[++i];
			if (value === undefined || (eq < 0 && value.startsWith('--')))
				throw new CliError(say(`${name} bir değer ister`, `${name} needs a value`));
			out.values[name] = value;
		} else throw new CliError(say(`bilinmeyen seçenek: ${name}`, `unknown option: ${name}`));
	}
	return out;
}

/** Ends the command with a word about it unless it runs as root. */
export function needRoot() {
	if (process.getuid?.() === 0) return;
	console.error(
		say(
			'Bu komut root yetkisi ister; başına sudo ekleyin.',
			'This command needs root; put sudo in front of it.'
		)
	);
	process.exit(1);
}

/** The lock install.sh, install/update.sh and every script that changes the installation take. */
export const ADMIN_LOCK = '/run/lock/atc-server-admin.lock';
const BUSY = 75;

/**
 * One installation, update, restore or recovery at a time: the script runs again under `flock`,
 * which holds the lock until it ends, and this call never returns in the first process. Under a
 * caller that holds it already (the installer running the setup) it returns at once.
 * @param {{ run?: typeof spawnSync, env?: NodeJS.ProcessEnv, exit?: (code: number) => never }} [deps]
 */
export function underAdminLock({ run = spawnSync, env = process.env, exit = process.exit } = {}) {
	if (env.ATC_ADMIN_LOCK_HELD === '1') return;
	const r = run(
		'flock',
		['-n', '-E', String(BUSY), ADMIN_LOCK, process.execPath, ...process.argv.slice(1)],
		{ stdio: 'inherit', env: { ...env, ATC_ADMIN_LOCK_HELD: '1' } }
	);
	if (r.status === BUSY)
		console.error(
			say(
				'Başka bir kurulum, güncelleme ya da geri yükleme sürüyor; bitince yeniden deneyin.',
				'Another installation, update or restore is running; try again when it ends.'
			)
		);
	exit(r.status ?? 1);
}
