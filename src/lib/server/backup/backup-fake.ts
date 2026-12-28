// In-memory restic for the E2E runs (ATC_E2E_FAKE_STATS=1): repositories that remember their password
// and snapshots, instant jobs.
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentLike } from '#lib/server/agent/client.js';
import { agent } from '#lib/server/agent/client.js';
import { describeRepo } from '#lib/server/backup/backup-repos.js';
import { PANEL_COPY } from '#lib/server/backup/backup-selection.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import type { OpParams, OpResult, ResticRepo, ResticSnapshot } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

const fakeState = {
	installed: false,
	version: '0.20.0',
	/** By target (describeRepo). */
	repos: {} as Record<string, { password: string; snapshots: ResticSnapshot[] }>,
	failNext: null as string | null
};
const storeOf = (repo: ResticRepo) => fakeState.repos[describeRepo(repo).target];
function openStore(repo: ResticRepo) {
	const store = storeOf(repo);
	if (!store) throw new Error('repository does not exist');
	if (store.password !== repo.password) throw new Error('wrong password or no key found');
	return store;
}
/** The backup server of the tests refuses to delete, unless its address says otherwise. */
const refuses = (repo: ResticRepo): { appendOnly?: boolean } =>
	repo.kind === 'rest' ? { appendOnly: !repo.url.includes('deletes') } : {};
/** The copy of the panel's database the last backup took: the only file it keeps. */
let savedPanel: Buffer | null = null;
export function fakeRestic(): typeof fakeState {
	return fakeState;
}
function fakeSnapshot(tags: string[], paths: string[]): ResticSnapshot {
	const id = Math.random().toString(16).slice(2).padEnd(64, '0');
	return {
		id,
		shortId: id.slice(0, 8),
		time: new Date().toISOString(),
		// restic names a snapshot after the machine it ran on, as retention looks for it
		hostname: hostname(),
		paths,
		tags,
		summary: {
			totalBytesProcessed: 1_048_576 * (tags.includes('files') ? 48 : 3),
			totalFilesProcessed: tags.includes('files') ? 1200 : 1,
			dataAdded: 262_144
		}
	};
}
export const fakeAgent: AgentLike = {
	async call(op, params, opts) {
		await sleep(20);
		if (fakeState.failNext) {
			const msg = fakeState.failNext;
			fakeState.failNext = null;
			throw new Error(msg);
		}
		switch (op) {
			case 'restic.status':
				return {
					installed: fakeState.installed,
					version: fakeState.installed ? fakeState.version : null
				} as OpResult<typeof op>;
			case 'restic.install':
				opts?.onEvent?.('progress', { phase: 'download', pct: 100 });
				fakeState.installed = true;
				return { ok: true, version: fakeState.version } as OpResult<typeof op>;
			case 'restic.init': {
				const { repo } = params as OpParams<'restic.init'>;
				const existed = storeOf(repo) !== undefined;
				if (existed) openStore(repo);
				else
					fakeState.repos[describeRepo(repo).target] = { password: repo.password, snapshots: [] };
				return {
					ok: true,
					id: existed ? null : 'fake-repo',
					existed,
					path: repo.kind === 'local' ? repo.path : null,
					mount: null,
					...refuses(repo)
				} as OpResult<typeof op>;
			}
			case 'restic.wipe': {
				const { repo } = params as OpParams<'restic.wipe'>;
				openStore(repo);
				const path = describeRepo(repo).target;
				delete fakeState.repos[path];
				return { ok: true, path } as OpResult<typeof op>;
			}
			case 'restic.open':
				openStore((params as OpParams<'restic.open'>).repo);
				return {
					ok: true,
					mount: null,
					...refuses((params as OpParams<'restic.open'>).repo)
				} as OpResult<typeof op>;
			case 'restic.backup': {
				const p = params as OpParams<'restic.backup'>;
				if (p.paths.some((path) => PANEL_COPY().startsWith(`${path}/`)) && existsSync(PANEL_COPY()))
					savedPanel = readFileSync(PANEL_COPY());
				opts?.onEvent?.('progress', { percent: 50, filesDone: 600, bytesDone: 1, totalBytes: 2 });
				const s = fakeSnapshot(
					p.tags,
					p.stdinCommand || p.stdinText !== undefined ? [`/${p.stdinFilename ?? 'stdin'}`] : p.paths
				);
				openStore(p.repo).snapshots.unshift(s);
				return {
					ok: true,
					snapshotId: s.id,
					filesNew: 10,
					filesChanged: 2,
					filesUnmodified: 1188,
					dataAdded: 262_144,
					totalBytesProcessed: s.summary!.totalBytesProcessed,
					totalFilesProcessed: s.summary!.totalFilesProcessed,
					durationSec: 1.5,
					warnings: []
				} as OpResult<typeof op>;
			}
			case 'restic.snapshot': {
				const p = params as OpParams<'restic.snapshot'>;
				const found = openStore(p.repo).snapshots.find((s) => s.id.startsWith(p.id));
				return { snapshot: found ?? null } as OpResult<typeof op>;
			}
			case 'restic.snapshot-list': {
				const p = params as OpParams<'restic.snapshot-list'>;
				const list = openStore(p.repo).snapshots.filter((s) =>
					p.tags.every((t) => s.tags.includes(t))
				);
				for (let i = 0; i < list.length; i += 500)
					opts?.onEvent?.('progress', { snapshots: list.slice(i, i + 500) });
				return { count: list.length } as OpResult<typeof op>;
			}
			case 'restic.forget':
				return {
					ok: true,
					removed: 0,
					kept: openStore((params as OpParams<'restic.forget'>).repo).snapshots.length
				} as OpResult<typeof op>;
			case 'sqlite.copies':
				return { files: [] } as OpResult<typeof op>;
			case 'restic.forget-snapshots': {
				const { snapshots: ids, repo } = params as OpParams<'restic.forget-snapshots'>;
				const store = openStore(repo);
				if (refuses(repo).appendOnly) throw new AgentError('exec_failed', 'blob not removed (403)');
				const before = store.snapshots.length;
				store.snapshots = store.snapshots.filter(
					(s) => !ids.some((id) => s.id === id || s.id.startsWith(id))
				);
				opts?.onEvent?.('log', {
					line: `removed ${before - store.snapshots.length} snapshots`
				});
				return { ok: true, removed: before - store.snapshots.length } as OpResult<typeof op>;
			}
			case 'restic.cache':
				return { bytes: 0, cleared: Boolean((params as { clear?: boolean }).clear) } as OpResult<
					typeof op
				>;
			case 'restic.repair':
				opts?.onEvent?.('log', { line: 'the repository was repaired' });
				return { ok: true } as OpResult<typeof op>;
			case 'restic.check':
				opts?.onEvent?.('log', { line: 'no errors were found' });
				return { ok: true, errors: 0, suggestPrune: false, suggestRepairIndex: false } as OpResult<
					typeof op
				>;
			case 'restic.restore': {
				// one file stands for all that came out of the backup
				const { target } = params as OpParams<'restic.restore'>;
				await agent.call('fs.mkdir', { path: target });
				await agent.call('fs.write', {
					path: `${target}/restored.txt`,
					content: 'x'.repeat(3072),
					encoding: 'utf8',
					mode: 0o600,
					createOnly: false
				});
				return { ok: true, filesRestored: 1200, bytesRestored: 50_331_648 } as OpResult<typeof op>;
			}
			case 'restic.dump': {
				const { path, outFile } = params as OpParams<'restic.dump'>;
				if (path === PANEL_COPY()) {
					if (!savedPanel) throw new AgentError('not_found', `${path} is not in the snapshot`);
					// read by the panel itself: a file on the disk
					writeFileSync(outFile, savedPanel);
				} else
					await agent.call('fs.write', {
						path: outFile,
						content: 'fake dump\n',
						encoding: 'utf8',
						mode: 0o600,
						createOnly: false
					});
				return { ok: true, bytes: 3_145_728 } as OpResult<typeof op>;
			}
			case 'restic.stats':
				return {
					totalSize: 50_331_648,
					totalFileCount: 1200,
					snapshotsCount: openStore((params as OpParams<'restic.stats'>).repo).snapshots.length,
					rawSize: 12_582_912
				} as OpResult<typeof op>;
			case 'restic.unlock':
				return { ok: true } as OpResult<typeof op>;
			default:
				throw new AgentError('unknown_op', `no stand-in for ${op}`);
		}
	}
};
