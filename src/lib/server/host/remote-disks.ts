// Remote disks: the specifications live encrypted in the database, the mounts with the agent. A disk
// is stored only after the agent connected and mounted it.
import { eq } from 'drizzle-orm';
import { agent } from '#lib/server/agent/client.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { remoteDisk as table } from '#lib/server/db/schema.js';
import { startJob, type Job } from '#lib/server/platform/jobs.js';
import { log } from '#lib/server/log.js';
import { diskMount, diskTarget, diskToForm, type RemoteDiskView } from '#lib/remote-disks.js';
import { remoteDisk, type RemoteDisk, type RemoteDiskStatus } from '#lib/shared/agent/ops.js';

export const DISK_JOB = 'remotedisk.apply';
export const RCLONE_JOB = 'rclone.install';

function parse(configEnc: string): RemoteDisk | null {
	try {
		return remoteDisk.parse(JSON.parse(decryptSecret(configEnc)));
	} catch (e) {
		log.error({ err: e }, 'remote disk setting unreadable');
		return null;
	}
}
export function getRemoteDisk(name: string, db: Db = getDb()): RemoteDisk | null {
	const row = db.select().from(table).where(eq(table.name, name)).get();
	return row ? parse(row.configEnc) : null;
}
export const remoteDisks = (db: Db = getDb()): RemoteDisk[] =>
	db
		.select()
		.from(table)
		.orderBy(table.name)
		.all()
		.flatMap((r) => parse(r.configEnc) ?? []);

export function saveRemoteDisk(d: RemoteDisk, db: Db = getDb()): void {
	const now = new Date().toISOString();
	const configEnc = encryptSecret(JSON.stringify(d));
	db.insert(table)
		.values({ name: d.name, configEnc, createdAt: now, updatedAt: now })
		.onConflictDoUpdate({ target: table.name, set: { configEnc, updatedAt: now } })
		.run();
}

export function toView(d: RemoteDisk, status: RemoteDiskStatus | undefined): RemoteDiskView {
	return {
		totalBytes: null,
		usedBytes: null,
		availableBytes: null,
		pending: 0,
		error: null,
		...status,
		name: d.name,
		state: status?.state ?? 'unknown',
		kind: d.kind,
		mount: diskMount(d.name),
		target: diskTarget(d),
		readOnly: d.readOnly,
		...diskToForm(d)
	};
}
/**
 * `pending: false` for a caller that only needs the state and the sizes (the alert rules, every
 * minute): counting the files that wait to be sent searches the whole cache of each disk.
 */
export async function listRemoteDisks({ pending = true }: { pending?: boolean } = {}): Promise<
	RemoteDiskView[]
> {
	const disks = remoteDisks();
	if (disks.length === 0) return [];
	const status = await agent
		.call('remotedisk.status', { names: disks.map((d) => d.name), pending }, { timeoutMs: 20_000 })
		.then((r) => r.disks)
		.catch((err) => {
			log.warn({ err }, 'remote disk status failed');
			return [];
		});
	return disks.map((d) =>
		toView(
			d,
			status.find((s) => s.name === d.name)
		)
	);
}

/** The rules' reading of the disks holds this long. */
const WATCH_KEEP_MS = 30_000;
let watchedDisks: { at: number; disks: Promise<RemoteDiskView[]> } | null = null;
/**
 * The state and the sizes of the disks for the alert rules: one reading for the rules of a minute.
 * The minute's rule and the five-minute one each asked on their own, and every answer costs a
 * connection to the disk's server and four programs per disk (audit 2026-12-23).
 */
export function watchedRemoteDisks(
	now = Date.now(),
	read: () => Promise<RemoteDiskView[]> = () => listRemoteDisks({ pending: false })
): Promise<RemoteDiskView[]> {
	if (!watchedDisks || now - watchedDisks.at >= WATCH_KEEP_MS || now < watchedDisks.at)
		watchedDisks = { at: now, disks: read() };
	return watchedDisks.disks;
}
/** A disk was added, changed or removed, or the tests start over. */
export const forgetWatchedDisks = (): void => void (watchedDisks = null);

const toLines = (emit: (line: string) => void) => (event: string, data: unknown) => {
	if (event === 'log') emit(String((data as { line?: string }).line ?? ''));
	else if (event === 'progress') emit(`download ${(data as { pct: number }).pct}%`);
};

/** Connects, mounts and then stores the disk; a failure changes nothing. */
export function applyRemoteDisk(disk: RemoteDisk, create: boolean): Job {
	return startJob(
		`${DISK_JOB}:${disk.name}`,
		async (emit) => {
			// the first disk of a kind may install packages
			const r = await agent.call(
				'remotedisk.apply',
				{ disk, create },
				{ timeoutMs: 20 * 60_000, onEvent: toLines(emit) }
			);
			saveRemoteDisk(disk);
			return { ok: true, ...(r.warnings?.length ? { warnings: r.warnings } : {}) };
		},
		{ exclusive: true }
	);
}
export async function reconnectRemoteDisk(name: string): Promise<void> {
	await agent.call('remotedisk.reconnect', { name }, { timeoutMs: 120_000 });
}
export async function removeRemoteDisk(name: string, db: Db = getDb()): Promise<void> {
	await agent.call('remotedisk.remove', { name }, { timeoutMs: 180_000 });
	db.delete(table).where(eq(table.name, name)).run();
}

export function installRclone(): Job {
	return startJob(
		RCLONE_JOB,
		(emit) => agent.call('rclone.install', {}, { timeoutMs: 600_000, onEvent: toLines(emit) }),
		{ exclusive: true }
	);
}
