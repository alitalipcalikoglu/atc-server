import { spawnSync } from 'node:child_process';
import { CliError, parseArgs } from './lib/cli.mjs';
import { say } from './lib/lang.mjs';

let args;
try {
	args = parseArgs(process.argv.slice(2), { flags: ['--agent', '--panel'] });
} catch (e) {
	if (!(e instanceof CliError)) throw e;
	console.error(
		`${e.message}\n\n${say('Kullanım: atc logs [--panel] [--agent]   (Ctrl+C ile çıkılır)', 'Usage: atc logs [--panel] [--agent]   (leave with Ctrl+C)')}`
	);
	process.exit(1);
}
const only = ['agent', 'panel'].filter((u) => args.flags.has(`--${u}`));
const units = (only.length ? only : ['agent', 'panel']).map((u) => `atc-${u}`);
spawnSync('journalctl', ['-f', '-n', '200', ...units.flatMap((u) => ['-u', u])], {
	stdio: 'inherit'
});
