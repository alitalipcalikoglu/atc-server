// What the record of a backup calls the things that went wrong beside its parts, and how that is read
// back. Both in one place, and `mark` of the writer takes nothing else: six of them were written and
// never read, so an image that was not saved was shown as "some files could not be read".
import type { RunProblemCode } from '#lib/backups.js';

declare const written: unique symbol;
/** A label out of `partLabel`. */
export type MarkLabel = string & { readonly [written]: true };

const DB = (rest: string) => (name: string) => `db ${name}: ${rest}` as MarkLabel;

export const partLabel = {
	notStopped: DB('left running, not stopped again'),
	databaseBusy: DB('busy'),
	databaseWaits: DB('not started, another server may run it'),
	notStarted: (name: string) => `start ${name}` as MarkLabel,
	stopTooLong: () => 'stopped apps' as MarkLabel,
	settings: (count: number) => `server settings (${count} not read now)` as MarkLabel,
	notCovered: (path: string) => `not in the backup: ${path}` as MarkLabel,
	docker: () => 'docker' as MarkLabel,
	volume: (app: string, volume: string) => `docker ${app}: volume ${volume}` as MarkLabel,
	upload: (files: number) =>
		`upload to the remote disk (${files} files still wait on this server)` as MarkLabel,
	image: (app: string) => `docker ${app}: image` as MarkLabel,
	notEvery: (app: string, service: string) =>
		`docker ${app}/${service}: not surely every database` as MarkLabel,
	unseen: (app: string, path: string) => `docker ${app}: ${path} not looked through` as MarkLabel,
	gapsUnread: () => 'what is in no backup (not looked for)' as MarkLabel,
	kindsUnread: () => 'databases in volumes (not looked for)' as MarkLabel,
	partsList: () => 'list of parts' as MarkLabel
} satisfies Partial<Record<RunProblemCode, (...args: never[]) => MarkLabel>>;

export type MarkCode = keyof typeof partLabel;

/** The first group is what the problem is about: a part, a path or a count. */
const READ: Record<MarkCode, RegExp> = {
	notStopped: /^db (.+): left running, not stopped again$/,
	databaseBusy: /^db (.+): busy$/,
	databaseWaits: /^db (.+): not started, another server may run it$/,
	notStarted: /^start (.+)$/,
	stopTooLong: /^(stopped apps)$/,
	settings: /^server settings \((\d+) not read now\)$/,
	notCovered: /^not in the backup: (.+)$/,
	docker: /^(docker)$/,
	volume: /^docker (.+: volume .+)$/,
	upload: /^upload to the remote disk \((\d+) files/,
	image: /^docker (.+): image$/,
	notEvery: /^docker (.+): not surely every database$/,
	unseen: /^docker (.+) not looked through$/,
	gapsUnread: /^(what is in no backup) \(not looked for\)$/,
	kindsUnread: /^(databases in volumes) \(not looked for\)$/,
	partsList: /^(list of parts)$/
};

export function readMark(label: string): { code: MarkCode; name: string } | null {
	for (const [code, known] of Object.entries(READ) as [MarkCode, RegExp][]) {
		const name = known.exec(label)?.[1];
		if (name) return { code, name };
	}
	return null;
}
