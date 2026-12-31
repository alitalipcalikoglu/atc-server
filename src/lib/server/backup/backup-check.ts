// The weekly check of a repository: its structure, a part of its data, and a rehearsal of a restore.
import * as m from '#lib/paraglide/messages.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { type Rehearsal, rehearse } from '#lib/server/backup/backup-rehearsal.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import {
	chosen,
	type Deps,
	depsOf,
	message,
	progressLines,
	recorded
} from '#lib/server/backup/backup-runs.js';
import { listSnapshots } from '#lib/server/backup/backup-snapshots.js';
import type { BackupRunRow } from '#lib/server/backup/backup-types.js';
import { eachRepo, type Targets } from '#lib/server/backup/backup-runs.js';
import { releaseList } from '#lib/server/backup/snapshot-list.js';
import type { Db } from '#lib/server/db/index.js';
import { type Job, startJob } from '#lib/server/platform/jobs.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';

/** Takes the newest backup of the repository as a restore would: see backup-rehearsal.ts. */
async function rehearsal(
	repo: BackupRepo,
	run: { db: Db; a: AgentLike; signal: AbortSignal; emit: (line: string) => void },
	practise = rehearse
): Promise<Rehearsal> {
	const list = await listSnapshots(repo, [], { db: run.db, agent: run.a }, run.signal);
	try {
		return await practise(repo, list, run);
	} finally {
		releaseList(list);
	}
}

/** What to do about what a check found, in the words of the panel and with where to do it. */
export const checkHints = (r: {
	errors: number;
	suggestPrune: boolean;
	suggestRepairIndex: boolean;
}): string[] => [
	...(r.errors ? [m.backup_check_hint_errors({ count: r.errors })] : []),
	...(r.suggestRepairIndex ? [m.backup_check_hint_index()] : []),
	...(r.suggestPrune ? [m.backup_check_hint_prune()] : [])
];

/** What the record of a check says, the worst of what it found first. */
function checkStatus(found: { failed: boolean; advice: boolean; untried: boolean }) {
	if (found.failed) return 'failed';
	if (found.advice) return 'warning';
	return found.untried ? 'partial' : 'ok';
}

/** Weekly structure check with a rotating read-data subset so every pack is read once in 12 weeks. */
export function runCheck(
	trigger: BackupRunRow['trigger'],
	deps: Deps & Targets & { practise?: typeof rehearse } = {}
): Job {
	const { db, a, now } = depsOf(deps);
	return startJob(
		'backup.check',
		async (emit, signal) => {
			const repos = chosen(db, deps.repoIds);
			const week = Math.floor(now().getTime() / (7 * 86_400_000));
			const subset = `${(week % 12) + 1}/12`;
			await eachRepo(repos, { emit, signal }, 'check', async (repo) => {
				const { result } = await recorded(
					{ db, now, signal },
					repo.id,
					'check',
					trigger,
					async () => {
						emit(`restic check --read-data-subset=${subset}`);
						const r = await a.call(
							'restic.check',
							{ repo: repo.spec, readDataSubset: subset },
							{ timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) }
						);
						// the check says the packs are whole; the rehearsal, that the newest backup can be
						// put back. A repository that cannot be listed is told by the check itself.
						let undone: string | null = null;
						const practice = r.errors
							? null
							: await rehearsal(repo, { db, a, signal, emit }, deps.practise).catch(
									(e: unknown) => {
										signal.throwIfAborted();
										undone = `rehearsal not done: ${message(e)}`;
										emit(undone);
										return null;
									}
								);
						const bad = practice?.problems ?? [];
						const untried = practice?.untried ?? [];
						return {
							result: { ...r, rehearsal: bad },
							record: {
								status: checkStatus({
									failed: r.errors > 0 || bad.length > 0,
									advice: r.suggestPrune || r.suggestRepairIndex || undone !== null,
									untried: untried.length > 0
								}),
								log: [
									`errors ${r.errors}${r.suggestPrune ? ', prune suggested' : ''}${r.suggestRepairIndex ? ', repair-index suggested' : ''}`,
									...checkHints(r),
									// before: the record of the check said nothing of it
									...(undone !== null ? [undone] : []),
									...untried.map((p) => `rehearsal: ${p}`),
									...(practice?.left ?? []).map((p) => `rehearsal: ${p}`),
									...(practice
										? bad.length
											? bad.map((p) => `rehearsal: ${p}`)
											: [`rehearsal: ${practice.checked.join(', ') || 'nothing to rehearse'}`]
										: [])
								].join('\n'),
								error: r.errors
									? `${r.errors} errors`
									: bad.length
										? `rehearsal: ${bad.join('; ')}`
										: untried.length
											? `rehearsal: ${untried.join('; ')}`
											: null
							}
						};
					}
				);
				return result.errors ? [`${result.errors} errors`] : result.rehearsal;
			});
		},
		{ exclusive: true, cancellable: true }
	);
}
