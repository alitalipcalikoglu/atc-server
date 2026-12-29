// Read side of the Updates tab in Settings: turns the update service into the plain view model the
// components render, plus the attention check the panel home shows. Never makes a network call to GitHub.
import { fake } from '#lib/server/fake.js';
import {
	CURRENT_VERSION,
	getSource,
	lastUpdate,
	listReleases,
	peekUpdate,
	updateStatus
} from '#lib/server/panel/updates.js';
import { runningApps } from '#lib/server/apps/app-runtime.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { changelogSection, cleanNotes, type UpdateRunView } from '#lib/updates.js';

export type ReleaseView = {
	version: string;
	tag: string;
	name: string;
	publishedAt: string;
	notes: string;
	prerelease: boolean;
	htmlUrl: string;
};
export type UpdatesData = {
	current: string;
	source: {
		repo: string;
		hasToken: boolean;
		includePrerelease: boolean;
		settled: boolean;
		autoCheck: boolean;
	};
	check: {
		checkedAt: string | null;
		available: boolean;
		latest: ReleaseView | null;
		/** Raw error of the last check (shown through `checkErrorText`). */
		error: string | null;
	};
	/** Installed releases; null when the agent could not be asked. */
	releases: {
		current: string | null;
		/** The one the pm2 daemon runs from; it cannot be deleted. */
		pm2: string | null;
		/** pm2 runs from an older release: its version, the active one's, and the apps it runs. */
		pm2Behind: {
			from: string | null;
			to: string | null;
			/** An app can still end this pm2, and every app with it; the active release's it cannot. */
			unguarded: boolean;
			running: number;
		} | null;
		/** `notes`: the version's section of the CHANGELOG.md that release shipped with. */
		items: {
			path: string;
			version: string;
			installedAt: string;
			notes: string;
			unreadable?: boolean;
		}[];
	} | null;
	/** The run recorded before the panel restarted, with its state read once. */
	last: UpdateRunView | null;
};

const soft = <T>(work: Promise<T>): Promise<T | null> => work.catch(() => null);

/**
 * A release's own notes, read from the CHANGELOG.md in its directory: no network, private
 * repositories and checkout installs included. The fake releases of the tests read this checkout's.
 */
export async function releaseNotes(path: string, version: string): Promise<string> {
	const dir = fake() ? process.cwd() : path;
	try {
		return changelogSection(await readFile(join(dir, 'CHANGELOG.md'), 'utf8'), version);
	} catch {
		return '';
	}
}

export async function loadLastRun(): Promise<UpdateRunView | null> {
	const state = lastUpdate();
	if (!state) return null;
	const st = await soft(updateStatus(state.id));
	// the agent keeps a run's state until the server restarts; after that there is nothing to tell
	if (st?.status === 'unknown') return null;
	return {
		id: state.id,
		status: st?.status ?? 'unknown',
		phase: st?.phase ?? '',
		version: state.version,
		error: st?.error ?? null,
		release: st?.release ?? null,
		log: st?.log ?? []
	};
}

export async function loadUpdates(): Promise<UpdatesData> {
	const source = getSource();
	const peek = peekUpdate();
	const [releases, last] = await Promise.all([soft(listReleases()), loadLastRun()]);
	const pm2At = releases?.pm2 && releases.pm2 !== releases.current ? releases.pm2 : null;
	const guarded = (path: string | null | undefined) =>
		releases?.releases.some((r) => r.path === path && r.pm2Guarded) ?? false;
	const pm2Of = (path: string | null | undefined) =>
		releases?.releases.find((r) => r.path === path)?.pm2Version ?? null;
	return {
		current: CURRENT_VERSION,
		source: {
			repo: source.repo,
			hasToken: source.tokenEnc !== null,
			includePrerelease: source.includePrerelease,
			settled: source.settled,
			autoCheck: source.autoCheck
		},
		check: {
			checkedAt: peek?.checkedAt ?? null,
			available: peek?.updateAvailable ?? false,
			latest: peek?.latest
				? {
						version: peek.latest.version,
						tag: peek.latest.tag,
						name: peek.latest.name,
						publishedAt: peek.latest.publishedAt,
						notes: cleanNotes(peek.latest.notes),
						prerelease: peek.latest.prerelease,
						htmlUrl: peek.latest.htmlUrl
					}
				: null,
			error: peek?.error ?? null
		},
		releases: releases
			? {
					current: releases.current,
					pm2: releases.pm2 ?? null,
					pm2Behind: pm2At
						? {
								from: pm2Of(pm2At),
								to: pm2Of(releases.current),
								unguarded: !guarded(pm2At) && guarded(releases.current),
								running: (await soft(runningApps())) ?? 0
							}
						: null,
					items: await Promise.all(
						releases.releases.map(async (r) => ({
							...r,
							notes: r.unreadable ? '' : await releaseNotes(r.path, r.version)
						}))
					)
				}
			: null,
		last
	};
}

/** Version of a newer release found by the last check, for the panel home (null = nothing to show). */
export function updateAttention(): { version: string } | null {
	const peek = peekUpdate();
	return peek?.updateAvailable && peek.latest ? { version: peek.latest.version } : null;
}
