// Breaks the health answer of a copy of the source, for the checks that install a broken release
// over a working one (scripts/install-rollback-check.sh): `/api/health` answers 503 under a condition.
//   node scripts/lib/break-health.mjs <path of +server.ts> <condition>
// The condition may use `url` and `getClientAddress`, which the route takes whatever else it takes.
import { readFileSync, writeFileSync } from 'node:fs';

/** The first line of the route, with whatever it takes from the request. */
const HEAD = /export const GET: RequestHandler = async \(\{([^}]*)\}\) => \{/;

/**
 * The source with the failing line as the first of the route.
 * @param {string} source
 * @param {string} condition
 */
export function breakHealth(source, condition) {
	const head = HEAD.exec(source);
	if (!head) throw new Error('the health route changed: no handler to break');
	const taken = head[1].split(',').map((name) => name.trim());
	for (const name of ['url', 'getClientAddress'])
		if (!taken.includes(name)) throw new Error(`the health route no longer takes ${name}`);
	return source.replace(
		head[0],
		`${head[0]}\n\tif (${condition}) return json({ ok: false }, { status: 503 });`
	);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const [file, condition] = process.argv.slice(2);
	writeFileSync(file, breakHealth(readFileSync(file, 'utf8'), condition));
}
