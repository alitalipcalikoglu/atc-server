// Stand-ins that keep the visitors after a deploy whose new and previous release both failed on the
// app's own port: looked at every half minute, and only while there is one.
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { getApp, type AppRow } from '#lib/server/apps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deployRunning } from '#lib/server/deploy-jobs.js';
import { endStandby, standbyDefaults, type StandbyDeps } from '#lib/server/deploy.js';
import { answersOnce } from '#lib/server/deploy-checks.js';
import { log } from '#lib/server/log.js';
import { forgetStandby, keptStandbys, standbyName } from '#lib/server/standby.js';

const EVERY_MS = 30_000;
/** Looks in a row at which the app must answer: one that keeps falling over answers now and then. */
const LOOKS = 2;
const good = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;

type Deps = Partial<StandbyDeps> & { db?: Db; fetch?: typeof fetch };

/** Null: pm2 could not be asked. */
const runs = (name: string, a: AgentLike): Promise<boolean | null> =>
	a.call('pm2.describe', { name }, { timeoutMs: 15_000 }).then(
		(r) => r.processes.some((p) => p.status === 'online' || p.status === 'launching'),
		() => null
	);

async function tendOne(row: AppRow, d: StandbyDeps & { db: Db }, f: typeof fetch): Promise<void> {
	good.set(row.id, (await answersOnce(row, f, d.agent)) ? (good.get(row.id) ?? 0) + 1 : 0);
	const answers = (good.get(row.id) ?? 0) >= LOOKS;
	// one that is gone helps nobody
	if (!answers && (await runs(standbyName(row.id), d.agent)) !== false) return;
	// a deploy began while this looked: it decides
	if (deployRunning('app', row.id)) return;
	const emit = (line: string) => log.info({ app: row.id, line }, 'deploy: a kept stand-in');
	if (await endStandby(row.id, d, emit)) good.delete(row.id);
}

/** Sends the visitors back to each app that answers on its own port again. Never throws. */
export async function tendStandbys(deps: Deps = {}): Promise<void> {
	const { fetch: f = globalThis.fetch, db = getDb(), ...rest } = deps;
	const d = { ...standbyDefaults, agent: realAgent, ...rest, db };
	for (const id of Object.keys(keptStandbys(db))) {
		if (deployRunning('app', id)) continue;
		const row = getApp(id, db);
		if (!row) forgetStandby(id, db);
		else
			await tendOne(row, d, f).catch((err: unknown) =>
				log.warn({ err, app: id }, 'deploy: a kept stand-in was not looked after')
			);
	}
	if (timer) clearTimeout(timer);
	timer = null;
	if (!Object.keys(keptStandbys(db)).length) return;
	timer = setTimeout(() => void tendStandbys(deps), EVERY_MS);
	timer.unref();
}
