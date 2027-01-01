// The two kinds of update of an installed application: a newer version of its template, which brings
// other files, and newer images of the version that is installed. What they do not share is here.
import * as m from '#lib/paraglide/messages.js';
import { encryptSecret } from '#lib/server/crypto.js';
import type { Db } from '#lib/server/db/index.js';
import { follow, noStopFromHere } from '#lib/server/platform/jobs.js';
import { envOfVersion, panelValues } from '#lib/server/store/answers.js';
import {
	fileHash,
	type InstallRow,
	readValues,
	siteAddress,
	siteDomain,
	siteHttps
} from '#lib/server/store/store.js';
import type { UpdateJournal } from '#lib/server/store/update-journal.js';
import type { UpdateSteps } from '#lib/server/store/update-steps.js';
import { plannedMove, shapeOf, type WebMove } from '#lib/server/store/web-target.js';
import type { StoreTemplate } from '#lib/store.js';

/** One update as it stands before anything is touched. */
export type Update = {
	row: InstallRow;
	t: StoreTemplate;
	s: UpdateSteps;
	db: Db;
	values: Record<string, string>;
	/** The keys that were answered for this update. */
	told: string[];
	/** The files on the server now, and the compose file without the pins of a failed update. */
	current: { compose: string; env: string };
	bare: string;
	/** Somebody changed the compose file by hand; `overwrite`: and was told that it goes. */
	edited: boolean;
	overwrite: boolean;
	/** The way back; `cut`: it was written down by an update that did not end. */
	journal: UpdateJournal;
	cut: UpdateJournal | null;
	emit: (line: string) => void;
	signal: AbortSignal;
	/** Ends the job when it was asked to stop. */
	stopped: () => void;
};

export type UpdateKind = {
	/** Everything that can be done while the app runs on; gives back where its page moves to. */
	prepare: () => Promise<WebMove | undefined>;
	/** Changes the app. */
	change: () => Promise<void>;
	/** The change was given up before a container changed: takes back what it had touched. */
	giveUp: (() => Promise<void>) | null;
	/** Where the page of the app is once this has run. */
	page: StoreTemplate['web'];
	/** What the record of the app says from here on, beside what every update writes. */
	record: () => Partial<InstallRow>;
};

/** Other files. They change right after `prepare`, so nothing is given up from its end on. */
export const newVersion = (u: Update): UpdateKind => {
	const { row, t, s, db, emit, signal } = u;
	// (the file of before an update that did not end, not the one that update wrote)
	const env = envOfVersion(
		u.journal.env,
		t,
		{ values: u.values, recorded: readValues(row), told: u.told },
		panelValues(row.stack, siteDomain(row, db), siteHttps(row, db))
	);
	return {
		prepare: async () => {
			if (u.edited && !u.overwrite) throw new Error(m.store_error_edited());
			// asked before anything is brought: a version without the page its sites lead to is refused
			plannedMove(row, u.journal.compose, t, db);
			emit(`== ${t.name} ${row.version} → ${t.version}`);
			await s.prepare(t.compose, env, emit, signal);
			u.stopped();
			// Said before the way back is written down: a stop that came while it was written was heard
			// after the files had changed, and taken for one that changed nothing
			noStopFromHere(signal);
			u.stopped();
			// (sites an update that did not end had moved already are taken back first)
			if (u.cut?.web) await s.move?.(u.cut.web, true);
			return plannedMove(row, u.journal.compose, t, db) ?? undefined;
		},
		change: async () => {
			await s.keep(u.current.compose, u.current.env);
			await s.write(t.compose, env);
			await follow(s.run('up'), emit);
		},
		giveUp: null,
		page: t.web,
		record: () => ({
			valuesEnc: encryptSecret(JSON.stringify(u.values)),
			fileHash: fileHash(t.compose),
			siteUrl: siteAddress(row, db),
			shape: shapeOf(t)
		})
	};
};

/** The same files, edits included; it can be given up until the containers change. */
export const newImages = (u: Update, page: StoreTemplate['web']): UpdateKind => {
	const { row, t, s, emit, signal, bare, current } = u;
	const wasPinned = bare !== current.compose;
	return {
		prepare: () => {
			emit(`== ${t.name} ${row.version} → ${t.version}`);
			u.stopped();
			return Promise.resolve(undefined);
		},
		change: async () => {
			if (wasPinned) {
				emit('-- the images a failed update had pinned follow their tags again');
				await s.write(bare, current.env);
			}
			await follow(s.run('update', signal), emit);
		},
		giveUp: async () => {
			if (wasPinned) await s.write(current.compose, current.env);
		},
		page,
		record: () => (wasPinned && !u.edited ? { fileHash: fileHash(bare) } : {})
	};
};
