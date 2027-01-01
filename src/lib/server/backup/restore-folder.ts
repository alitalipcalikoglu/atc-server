// A folder that was added to the plan (backup-selection.ts `extraPaths`) out of an opened backup. It
// belongs to no app, site or stack, so nothing else brings it back.
import { normalize } from 'node:path';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Archive } from '#lib/server/backup/archive.js';
import { inside, mountTable } from '#lib/server/backup/backup-gaps.js';
import { getPlan } from '#lib/server/backup/backup-plan.js';
import { SQLITE_COPIES } from '#lib/server/backup/backup-selection.js';
import { inspectAll } from '#lib/server/backup/docker-sources.js';
import { bringFolder, exists, type RestoreContext } from '#lib/server/backup/restore-context.js';
import { config } from '#lib/server/config.js';
import { listContainers, listVolumes } from '#lib/server/docker/docker.js';
import { realPathsBy } from '#lib/server/host/files.js';
import { SITES_DIR } from '#lib/server/sites/sites.js';
import { APPS_DIR } from '#lib/shared/paths.js';
import { notThere } from '#lib/shared/agent/protocol.js';
import { mountsWithin } from '#lib/shared/node/disk-ask.js';
import { isProtected, isSystem } from '#lib/shared/node/protected-paths.js';
import * as m from '#lib/paraglide/messages.js';

/** Folders of the panel that come back in another way: no folder that holds one is replaced. */
const OWN = (): string[] => [APPS_DIR, SITES_DIR, config.DATA_DIR, '/etc/atc-server', '/etc/caddy'];

/**
 * The added folders of a backup that come back by themselves. One in the folder of an app, a site or
 * a stack the backup holds comes with that, one in another added folder with this one.
 */
export function savedFolders(archive: Pick<Archive, 'db'>): string[] {
	const plan = getPlan(archive.db);
	const covered = [
		...(plan.includeApps ? [APPS_DIR] : []),
		...(plan.includeSites ? [SITES_DIR] : []),
		...(plan.includeData || plan.includeDocker ? [`${config.DATA_DIR}/stacks`] : []),
		'/etc/atc-server',
		'/etc/caddy'
	];
	const all = [
		...new Set(plan.extraPaths.map((p) => normalize(p).replace(/(.)\/+$/, '$1')))
	].filter((p) => !covered.some((dir) => inside(p, dir)));
	return all.filter((p) => !all.some((other) => other !== p && inside(p, other))).sort();
}

/** Where the folder is here: what it leads to when the path is a link, or goes through one. */
const placeOf = async (a: AgentLike, path: string): Promise<{ at: string; loose: boolean }> => {
	const { paths, loose = [] } = await a.call('fs.realpath', { paths: [path], ways: true });
	return { at: paths[0] ?? path, loose: loose.includes(path) };
};

/**
 * Where a folder of the backup goes, or why it cannot take its place by itself (its files are in the
 * opened backup). The path is looked up once: what was judged is what is worked on.
 */
async function targetOf(
	archive: Pick<Archive, 'root'>,
	path: string,
	a: AgentLike
): Promise<{ at: string } | { blocked: string }> {
	const from = `${archive.root}${path}`;
	const saved = await a
		.call('fs.stat', { path: from }, { timeoutMs: 20_000 })
		.catch((e: unknown) => {
			if (notThere(e)) return null;
			throw e;
		});
	if (!saved) return { blocked: m.restore_error_no_data() };
	// made before 1.95.0: the link was saved and not what it leads to
	if (saved.type === 'symlink')
		return { blocked: m.restore_folder_link({ target: saved.target ?? '?' }) };
	const { at, loose } = await placeOf(a, path);
	// whoever can change a link on the way would choose what root replaces
	if (at !== path && loose) return { blocked: m.restore_folder_loose({ at, from }) };
	if (at !== path && isSystem(at)) return { blocked: m.restore_folder_system({ from }) };
	if (isProtected(at) || OWN().some((dir) => inside(dir, at)))
		return { blocked: m.restore_folder_system({ from }) };
	const points = (await mountTable()).map((x) => x.point);
	if (mountsWithin(points, at).length > 0) return { blocked: m.restore_folder_disk({ from }) };
	// Docker has to know of a volume before its folder is filled
	if (/\/volumes\/[^/]+\/_data$/.test(at) && !(await exists(a, at)))
		return { blocked: m.restore_folder_volume({ from }) };
	return { at };
}

export async function folderBlocked(
	archive: Pick<Archive, 'root'>,
	path: string,
	a: AgentLike
): Promise<string | null> {
	const target = await targetOf(archive, path, a);
	return 'blocked' in target ? target.blocked : null;
}

/**
 * The containers that have the folder, or a part of it, mounted while they run. Refused with one
 * that Docker deletes when it stops: it would not come back.
 */
async function usersOf(a: AgentLike, at: string): Promise<string[]> {
	const running = (await listContainers(true)).filter((c) => c.state === 'running');
	if (running.length === 0) return [];
	const [details, volumes] = [await inspectAll(running), await listVolumes()];
	const volumePath = new Map(volumes.map((v) => [v.name, v.mountpoint]));
	const used = running.flatMap((c) =>
		(details.get(c.name)?.mounts ?? []).flatMap((x) => {
			const path = x.type === 'volume' ? volumePath.get(x.source) : x.source;
			return path?.startsWith('/') ? [{ name: c.name, path }] : [];
		})
	);
	if (used.length === 0) return [];
	const paths = [...new Set(used.map((u) => u.path))];
	const real = new Map<string, string>();
	// (the agent takes so many at once)
	for (let i = 0; i < paths.length; i += 1000) {
		const part = paths.slice(i, i + 1000);
		const found = await realPathsBy(a)(part);
		part.forEach((p, n) => real.set(p, found[n] ?? p));
	}
	const touches = (path: string) => inside(path, at) || (path !== '/' && inside(at, path));
	const users = [
		...new Set(used.filter((u) => touches(real.get(u.path) ?? u.path)).map((u) => u.name))
	];
	const once = users.filter((name) => details.get(name)?.autoRemove);
	if (once.length > 0) throw new Error(m.restore_folder_once({ names: once.join(', ') }));
	return users;
}

const containerDo = (a: AgentLike, id: string, action: 'start' | 'stop' | 'restart') =>
	a.call('docker.container.action', { id, action, timeoutSec: 60 }, { timeoutMs: 120_000 });

/** The journal's step: the containers run on the folder that is in its place now. */
export async function startAgain(a: AgentLike, names: readonly string[]): Promise<void> {
	for (const name of names)
		// one that runs by now would go on in the folder that was taken away
		await containerDo(a, name, 'restart').catch((e: unknown) => {
			if (!notThere(e)) throw e;
		});
}

export async function restoreFolder(ctx: RestoreContext, path: string): Promise<void> {
	const { archive, a, undo, emit } = ctx;
	if (!savedFolders(archive).includes(path)) throw new Error(m.restore_error_gone());
	const target = await targetOf(archive, path, a);
	if ('blocked' in target) throw new Error(target.blocked);
	const { at } = target;
	if (at !== path) emit(`-- ${path} → ${at}`);
	// a single file that is a database: the whole copy of it, not the one read while it was written to
	const copy = `${SQLITE_COPIES()}${path}`;
	const one = (await a.call('fs.stat', { path: `${archive.root}${path}` })).type === 'file';
	const source = one && (await exists(a, `${archive.root}${copy}`)) ? copy : path;
	const parent = at.slice(0, at.lastIndexOf('/')) || '/';
	if (!(await exists(a, parent))) await a.call('fs.mkdir', { path: parent, mode: 0o755 });
	// refused before the long copy, and looked at again after it
	await usersOf(a, at);
	const folder = await bringFolder(ctx, path, { to: at, source, real: true });
	// A container holds on to the folder it was started with: moved aside under it, it would go on
	// writing into the old one until that is deleted.
	const users = await usersOf(a, at);
	if (users.length > 0) {
		await undo.add('containers that use it', { op: 'containers-restart', names: users });
		for (const name of users) {
			emit(`-- stop ${name}`);
			await containerDo(a, name, 'stop');
		}
	}
	await folder.put();
	for (const name of users) {
		emit(`-- start ${name}`);
		await containerDo(a, name, 'start');
	}
}

/**
 * Folders of the plan these containers use that are in the backup and did not come back with them:
 * the volumes are of the day of the backup, the folder is as it was here, or empty.
 */
export async function foldersLeft(
	ctx: Pick<RestoreContext, 'archive' | 'a' | 'folders'>,
	mounts: readonly { type: string; source: string }[]
): Promise<string[]> {
	const binds = mounts.filter((x) => x.type === 'bind').map((x) => x.source);
	const saved = savedFolders(ctx.archive).filter((p) => !ctx.folders.has(p));
	if (binds.length === 0 || saved.length === 0) return [];
	const real = await realPathsBy(ctx.a)([...saved, ...binds].slice(0, 1000));
	const used = real.slice(saved.length);
	return saved.filter((_, i) => used.some((u) => inside(u, real[i]) || inside(real[i], u)));
}
