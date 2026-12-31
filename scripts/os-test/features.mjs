// Runs inside a throw-away system (run.sh) after exercise.mjs: uses the features of the panel for
// real, through the panel. `features.mjs before` sets everything up, `features.mjs after` looks at it
// again after a restart of the whole system.
import { run } from './panel.mjs';
import { apps } from './features/apps.mjs';
import { backup } from './features/backup.mjs';
import { ending } from './features/ending.mjs';
import { restart } from './features/restart.mjs';
import { sites } from './features/sites.mjs';

// one scenario, played in this order: a later case stands on what an earlier one made
const before = { ...sites, ...apps, ...backup };
const after = { ...restart, ...ending };

// `features.mjs before|after <case>...` runs the named cases only (run.sh: CASES). A name that is in
// neither list is a mistake, not an empty run that passes
const unknown = process.argv.slice(3).filter((name) => !(name in before) && !(name in after));
if (unknown.length > 0) {
	console.log(`FAIL no such case: ${unknown.join(', ')}`);
	console.log(`cases: ${[...Object.keys(before), ...Object.keys(after)].join(' | ')}`);
	process.exit(2);
}
await run({ before, after }[process.argv[2]], ['setup', 'panel after a restart']);
