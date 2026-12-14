import { spawnSync } from 'node:child_process';
const units = process.argv.includes('--agent')
	? ['atc-agent']
	: process.argv.includes('--panel')
		? ['atc-panel']
		: ['atc-agent', 'atc-panel'];
spawnSync('journalctl', ['-f', '-n', '200', ...units.flatMap((u) => ['-u', u])], {
	stdio: 'inherit'
});
