// Read side of the Updates tab in Settings: turns the update service into the plain view model the
// components render, plus the attention check the panel home shows. Never makes a network call to GitHub.
import {
	CURRENT_VERSION,
	getSource,
	lastUpdate,
	listReleases,
	peekUpdate,
	updateStatus
} from '#lib/server/updates.js';
import { cleanNotes, type UpdateRunView } from '#lib/updates.js';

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
	source: { repo: string; hasToken: boolean; includePrerelease: boolean; autoCheck: boolean };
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
		items: { path: string; version: string; installedAt: string }[];
	} | null;
	/** The run recorded before the panel restarted, with its state read once. */
	last: UpdateRunView | null;
};

const soft = <T>(work: Promise<T>): Promise<T | null> => work.catch(() => null);

export async function loadLastRun(): Promise<UpdateRunView | null> {
	const state = lastUpdate();
	if (!state) return null;
	const st = await soft(updateStatus(state.id));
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
	return {
		current: CURRENT_VERSION,
		source: {
			repo: source.repo,
			hasToken: source.tokenEnc !== null,
			includePrerelease: source.includePrerelease,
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
		releases: releases ? { current: releases.current, items: releases.releases } : null,
		last
	};
}

/** Version of a newer release found by the last check, for the panel home (null = nothing to show). */
export function updateAttention(): { version: string } | null {
	const peek = peekUpdate();
	return peek?.updateAvailable && peek.latest ? { version: peek.latest.version } : null;
}
