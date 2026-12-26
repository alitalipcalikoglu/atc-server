// Stand-ins after their deploy: those that keep the visitors because the new and the previous
// release both failed on the app's own port, and those whose process could not be removed or
// outlived a panel that ended in the middle. Looked at every half minute, only while there is one.
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { appBusy, inAppTurn } from '#lib/server/apps/app-turn.js';
import { getApp, type AppRow } from '#lib/server/apps/apps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deployRunning } from '#lib/server/apps/deploy-jobs.js';
import {
	endStandby,
	removeStandby,
	standbyDefaults,
	type StandbyDeps
} from '#lib/server/apps/deploy-standby.js';
import { recoveryOf } from '#lib/server/apps/deploy-recovery.js';
import { answersOnce } from '#lib/server/apps/deploy-checks.js';
import { setAsidePorts } from '#lib/server/host/host-ports.js';
import { log } from '#lib/server/log.js';
import { standbyName, standbyPort } from '#lib/server/apps/standby.js';

const EVERY_MS = 30_000;
/** Looks in a row at which the app must answer: one that keeps falling over answers now and then. */
const LOOKS = 2;
/** The end of a deploy looks at once: an answer so soon after the last one says nothing new. */
const APART_MS = EVERY_MS - 1000;
const good = new Map<string, { looks: number; at: number }>();
let timer: ReturnType<typeof setTimeout> | null = null;

type Deps = Partial<StandbyDeps> & { db?: Db; fetch?: typeof fetch; apartMs?: number };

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

/** Notes what the app answered now; whether it did at enough looks, each some time after the last. */
function worksAgain(id: string, answered: boolean, apartMs: number): boolean {
	if (!answered) {
		good.delete(id);
		return false;
	}
	const [last, now] = [good.get(id), performance.now()];
	if (last && now - last.at < apartMs) return false;
	const looks = (last?.looks ?? 0) + 1;
	good.set(id, { looks, at: now });
	return looks >= LOOKS;
}

async function tendOne(
	row: AppRow,
	d: StandbyDeps & { db: Db },
	f: typeof fetch,
	apartMs: number
): Promise<void> {
	const answers = worksAgain(row.id, await answersOnce(row, f, d.agent), apartMs);
	// one that is gone helps nobody
	if (!answers && (await runs(standbyName(row.id), d.agent)) !== false) return;
	// a deploy began while this looked: it decides
	if (deployRunning('app', row.id)) return;
	if (await endStandby(row.id, d, sayOf(row.id))) good.delete(row.id);
}

async function look(
	id: string,
	d: StandbyDeps & { db: Db },
	f: typeof fetch,
	apartMs: number
): Promise<void> {
	const row = getApp(id, d.db);
	if (row && standbyPort(id) !== undefined) return tendOne(row, d, f, apartMs);
	good.delete(id);
	await (row ? endStandby : removeStandby)(id, d, sayOf(id));
}

/**
 * Sends the visitors back to each app that answers on its own port again, and removes the stand-ins
 * nobody is with. Never throws.
 */
export async function tendStandbys(deps: Deps = {}): Promise<void> {
	const { fetch: f = globalThis.fetch, db = getDb(), apartMs = APART_MS, ...rest } = deps;
	const d = { ...standbyDefaults, agent: realAgent, ...rest, db };
	for (const { id } of setAsidePorts()) {
		// a cut deploy that is still to be put right decides itself what becomes of it
		// (nor is one looked at that a restart or another round of this is at)
		if (deployRunning('app', id) || appBusy(id) || putRightLater(id, db)) {
			// what the app answered before says nothing of what is started now
			if (deployRunning('app', id)) good.delete(id);
			continue;
		}
		await inAppTurn(id, () => look(id, d, f, apartMs)).catch((err: unknown) =>
			log.warn({ err, app: id }, 'deploy: a stand-in was not looked after')
		);
	}
	if (timer) clearTimeout(timer);
	timer = null;
	if (!setAsidePorts().length) return;
	timer = setTimeout(() => void tendStandbys(deps), EVERY_MS);
	timer.unref();
}
