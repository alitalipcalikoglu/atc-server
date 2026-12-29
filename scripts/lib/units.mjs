// Starting the services of the panel from a command of the administrator.
import { execFileSync, spawnSync } from 'node:child_process';

/**
 * `start` or `restart` of units, whatever was started just before: systemd refuses a unit its sixth
 * start within ten seconds, and it stays down. A few recovery commands one after another are enough
 * for that. Forgetting the earlier starts is what `reset-failed` does; a unit it does not know is
 * told by the start itself.
 */
export function bringUp(
	/** @type {'start' | 'restart'} */ verb,
	/** @type {string[]} */ units,
	/** @type {{ run?: (args: string[]) => unknown, forget?: (args: string[]) => unknown }} */ deps = {}
) {
	const run = deps.run ?? ((args) => execFileSync('systemctl', args, { stdio: 'inherit' }));
	const forget = deps.forget ?? ((args) => spawnSync('systemctl', args, { stdio: 'ignore' }));
	forget(['reset-failed', ...units]);
	run([verb, ...units]);
}
