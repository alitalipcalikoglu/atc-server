// Runs inside a throw-away system (run.sh): asks the installed agent for every change that depends on
// the operating system and looks at the result. Never run it on a server in use.
import { call, logs } from './exercise/shared.mjs';
import { access } from './exercise/access.mjs';
import { host } from './exercise/host.mjs';
import { jobs } from './exercise/jobs.mjs';

const steps = { ...jobs, ...access, ...host };

for (const [name, step] of Object.entries(steps)) {
	logs.length = 0;
	try {
		await step();
		console.log(`OK   ${name}`);
	} catch (e) {
		process.exitCode = 1;
		console.log(`FAIL ${name}  (${e.message})\n${logs.slice(-8).join('\n')}`);
	}
	// a change to SSH or the firewall goes back unless it is kept: kept, so that it does not go back
	// in the middle of a later step ('a change nobody keeps' looks at the going back itself)
	for (const area of ['ssh', 'firewall']) await call('undo.keep', { area }).catch(() => undefined);
}
