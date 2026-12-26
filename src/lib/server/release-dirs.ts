// The release directories an app keeps on disk (`<app dir>/releases/<name>`): every deploy attempt
// creates one, so the Releases tab lists them with their size and lets the user remove the ones no
// longer needed. Pure helpers here are shared with the actions that delete them.
import { agent } from '#lib/server/agent/client.js';
import type { DeployRow } from '#lib/server/apps.js';
import { keptStandbys } from '#lib/server/standby.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

export type ReleaseDir = {
	name: string;
	path: string;
	/** Null while the size could not be measured (the agent refused or timed out). */
	bytes: number | null;
	/** A part of the folder could not be read: `bytes` is a lower bound. */
	partial?: boolean;
	mtime: string;
};

export const releasesRoot = (appDir: string): string => `${appDir}/releases`;

/** True for `<app dir>/releases/<one segment>`: the only paths the release actions may remove. */
export function isReleaseDir(appDir: string, path: string): boolean {
	const prefix = `${releasesRoot(appDir)}/`;
	if (!path.startsWith(prefix)) return false;
	const name = path.slice(prefix.length);
	return name.length > 0 && !name.includes('/') && name !== '.' && name !== '..';
}

/** Every directory under `releases/`, newest first, each with its disk usage. */
export async function listReleaseDirs(appDir: string): Promise<ReleaseDir[]> {
	let entries: Awaited<ReturnType<typeof listDir>>;
	try {
		entries = await listDir(releasesRoot(appDir));
	} catch (err) {
		if (err instanceof AgentError && err.code === 'not_found') return [];
		throw err;
	}
	const dirs = entries.filter((e) => e.type === 'dir');
	// a release with node_modules takes `du` a while: no file count, and more than the default 15 s
	const sizes = await Promise.all(
		dirs.map((d) =>
			agent
				.call('fs.du', { path: d.path, files: false }, { timeoutMs: 120_000 })
				.then((r) => ({ bytes: r.bytes, partial: r.incomplete === true }))
				.catch(() => null)
		)
	);
	return dirs
		.map((d, i) => ({
			name: d.name,
			path: d.path,
			bytes: sizes[i]?.bytes ?? null,
			...(sizes[i]?.partial ? { partial: true } : {}),
			mtime: d.mtime
		}))
		.sort((a, b) => b.name.localeCompare(a.name));
}
const listDir = async (path: string) =>
	(await agent.call('fs.list', { path, hidden: true })).entries;

/** Directories no deploy record points at and that are not live: leftovers of interrupted runs. */
export function orphanDirs(
	dirs: readonly ReleaseDir[],
	deploys: readonly Pick<DeployRow, 'releaseDir'>[],
	current: string | null
): ReleaseDir[] {
	const known = new Set(deploys.map((d) => d.releaseDir));
	return dirs.filter((d) => !known.has(d.path) && d.path !== current);
}

/** Sum of the measured sizes of the given directories (unmeasured ones count as zero). */
export function totalBytes(dirs: readonly ReleaseDir[], paths?: ReadonlySet<string>): number {
	return dirs.reduce((a, d) => a + (paths && !paths.has(d.path) ? 0 : (d.bytes ?? 0)), 0);
}

/** Removes the directories; one that is already gone is not an error. */
export async function removeReleaseDirs(all: readonly string[]): Promise<number> {
	// one a stand-in runs from has the visitors of its app
	const live = new Set(Object.values(keptStandbys()).map((s) => s.dir));
	const paths = all.filter((p) => !live.has(p));
	let removed = 0;
	for (const path of paths) {
		try {
			await agent.call('fs.delete', { paths: [path], recursive: true });
			removed++;
		} catch (err) {
			if (!(err instanceof AgentError && err.code === 'not_found')) throw err;
		}
	}
	return removed;
}
