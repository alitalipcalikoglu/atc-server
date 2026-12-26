// Stand-ins after their deploy: those that keep the visitors because the new and the previous
// release both failed on the app's own port, and those whose process could not be removed or
// outlived a panel that ended in the middle. Looked at every half minute, only while there is one.
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { getApp, type AppRow } from '#lib/server/apps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deployRunning } from '#lib/server/deploy-jobs.js';
import {
	endStandby,
	removeStandby,
	standbyDefaults,
	type StandbyDeps
} from '#lib/server/deploy.js';
import { recoveryOf } from '#lib/server/deploy-recovery.js';
import { answersOnce } from '#lib/server/deploy-checks.js';
import { setAsidePorts } from '#lib/server/host-ports.js';
import { log } from '#lib/server/log.js';
import { standbyName, standbyPort } from '#lib/server/standby.js';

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

const putRightLater = (id: string, db: Db): boolean => {
	const r = recoveryOf(id, db);
	return r !== undefined && r.state !== 'failed';
};

const sayOf = (app: string) => (line: string) => log.info({ app, line }, 'deploy: a stand-in');

async function tendOne(row: AppRow, d: StandbyDeps & { db: Db }, f: typeof fetch): Promise<void> {
	good.set(row.id, (await answersOnce(row, f, d.agent)) ? (good.get(row.id) ?? 0) + 1 : 0);
	const answers = (good.get(row.id) ?? 0) >= LOOKS;
	// one that is gone helps nobody
	if (!answers && (await runs(standbyName(row.id), d.agent)) !== false) return;
	// a deploy began while this looked: it decides
	if (deployRunning('app', row.id)) return;
	if (await endStandby(row.id, d, sayOf(row.id))) good.delete(row.id);
}

/**
 * Sends the visitors back to each app that answers on its own port again, and removes the stand-ins
 * nobody is with. Never throws.
 */
export async function tendStandbys(deps: Deps = {}): Promise<void> {
	const { fetch: f = globalThis.fetch, db = getDb(), ...rest } = deps;
	const d = { ...standbyDefaults, agent: realAgent, ...rest, db };
	for (const { id } of setAsidePorts()) {
		// a cut deploy that is still to be put right decides itself what becomes of it
		if (deployRunning('app', id) || putRightLater(id, db)) continue;
		const row = getApp(id, db);
		const look = !row
			? removeStandby(id, d, sayOf(id))
			: standbyPort(id) === undefined
				? endStandby(id, d, sayOf(id))
				: tendOne(row, d, f);
		await look.catch((err: unknown) =>
			log.warn({ err, app: id }, 'deploy: a stand-in was not looked after')
		);
	}
	if (timer) clearTimeout(timer);
	timer = null;
	if (!setAsidePorts().length) return;
	timer = setTimeout(() => void tendStandbys(deps), EVERY_MS);
	timer.unref();
}
