// What a backup is made for, and what follows from it. Every question of that kind ("does a warning
// fail it", "may older ones go") is answered here and nowhere else.
import type { DatabaseRow } from '#lib/server/databases/types.js';

/**
 * A backup of a part of the server, with the panel's records: one stack before its update, or what
 * a restore is about to replace.
 */
export type BackupScope = {
	/** The stack's name, or `<kind>:<id>` of what is restored (no stack has a colon in its name). */
	name: string;
	folders: readonly string[];
	databases: readonly DatabaseRow[];
	/** Tags of Docker's sources (`stack:<name>`, `container:<name>`). */
	docker: ReadonlySet<string>;
	/** The settings of the server as well; `needed`: without all of them the backup has failed. */
	settings: boolean | 'needed';
};

/** What a backup is for: what the plan names, or a copy of what is to be changed next. */
export type BackupPurpose =
	| { for?: 'plan' }
	/** Only this Docker stack, with the panel's records (whatever the plan includes). */
	| { for: 'update'; stack: string }
	/** Only what a restore is about to replace; what of it is not here is no failure. */
	| { for: 'restore'; scope: BackupScope };

export type BackupPolicy = {
	/** What it saves is changed next: a part that may not be sound fails it. */
	warningsFail: boolean;
	/** Older backups may go once it is made. Not where a restore out of one of them follows. */
	retention: boolean;
	/** Looks for what belongs to the saved things and is in no backup. */
	looksForGaps: boolean;
	/** A stack with a database no dump can be taken of stands still for the copy. */
	pausesLiveData: boolean;
	/** Tells of folders that were not looked through for databases. */
	tellsUnseen: boolean;
	/**
	 * What is no fault of the thing it is made for is told and does not fail it: a file the app
	 * deleted while it was read, a folder that is not covered, a setting of the server.
	 */
	forgivesOthers: boolean;
};

export const POLICIES: Record<NonNullable<BackupPurpose['for']>, BackupPolicy> = {
	plan: {
		warningsFail: false,
		retention: true,
		looksForGaps: true,
		pausesLiveData: false,
		tellsUnseen: false,
		forgivesOthers: false
	},
	update: {
		warningsFail: true,
		retention: true,
		looksForGaps: true,
		pausesLiveData: true,
		tellsUnseen: false,
		forgivesOthers: true
	},
	// it holds what the restore replaces, so nothing is asked of what else there may be
	restore: {
		warningsFail: true,
		retention: false,
		looksForGaps: false,
		pausesLiveData: false,
		tellsUnseen: true,
		forgivesOthers: false
	}
};
