// What an engine has to answer. A new one is a file that answers all of it and a line in `index.ts`;
// the compiler names what is missing. The label, image, port and folder an engine has on the page as
// well are in `$lib/databases.ts`.
import type { OpParams } from '#lib/shared/agent/ops.js';
import type { DatabaseRow, DbStep } from '#lib/server/databases/types.js';

/** The names inside the server; null for an engine without users. */
export type Names = Pick<DatabaseRow, 'dbName' | 'dbUser'>;
export type Secrets = { password: string; rootPassword: string | null };
/** One command run inside the container; secrets go in `env`, never in `cmd`. */
export type Command = { cmd: string[]; env: string[] };
export type ContainerSpec = {
	env: Record<string, string>;
	cmd?: string[];
	/** Folders the image wants a volume for and the panel keeps nothing in. */
	scratch?: string[];
	healthcheck: NonNullable<OpParams<'docker.container.create'>['healthcheck']>;
};

/** What a recovery works with. Every command runs in a container of its own, on the new volume. */
export type RewindWork = {
	/** The names and secrets the database had when the copy was taken. */
	row: Names;
	secrets: Secrets;
	/** The file of the copy in `BASE_DIR`. */
	base: string;
	/** The last second that is to be there. */
	until: Date;
	/** Runs a command and gives the lines it wrote; `stdin`: reads the unpacked copy. Throws when it fails. */
	run: (label: string, command: Command, stdin?: 'base') => Promise<string[]>;
	/** Waits until the server in the container answers. */
	ready: () => Promise<void>;
	/** Everything until the moment is in the log for certain: one that ends earlier is whole. */
	complete: boolean;
	/** Where the replay of MySQL's logs ends (agent/src/ops/rewind.ts). */
	binlogEnd: (from: string) => Promise<{ file: string; position: number }>;
	emit: (line: string) => void;
};

/**
 * Keeps every change of a database and puts it back to a chosen moment: a copy of the whole from
 * before that moment, and the log of changes played on it. The log is written to `LOG_DIR` in the
 * container (`rewind-files.ts`).
 */
export type DatabaseRewind = {
	/** Ends with an error when the image lacks a program it takes. */
	able: string[];
	/** What the server is started with so that it writes its log. */
	args: string[];
	/** Everything done until now is in the log once it ends; also run before a copy. */
	mark(row: Names, secrets: Secrets): Command;
	/** Ends with an error when the log is not being written; not there: the server itself stops then. */
	watch?: (row: Names, secrets: Secrets) => Command;
	/**
	 * What `watch` ends with when the server goes on without its log: what was changed then is
	 * nowhere. Any other failure (a server that starts) says nothing about the log.
	 */
	logGap?: number;
	/** Writes a packed copy of the whole server to its standard output. */
	base(row: Names, secrets: Secrets): Command & { ext: string };
	/** Removes the logs that ended before this moment, in the running container. */
	purge(before: Date, secrets: Secrets, now?: Date): Command;
	/** What the container runs the copy is put into. */
	helper: string[];
	/** Puts the copy on the new volume and plays the log until the moment; no server runs at its end. */
	recover(work: RewindWork): Promise<void>;
};

/** A copy on another server that follows every change, read from the same log. */
export type DatabaseStandby = {
	/** Puts the copy from its standard input on the new volume, in a container that runs `helper`. */
	unpack: Command;
	helper: string[];
	/** What the container of the copy runs. */
	server: string[];
	/**
	 * One line: `still following | how far it is | the oldest piece of the log it may ask for`.
	 * `db`: the database asked in; one that is not there (yet) is an error.
	 */
	status(row: Names, db?: string): Command;
	/** Ends the following: from then on it takes changes of its own. */
	promote(row: Names): Command;
};

export type DatabaseEngine = {
	/** The scheme of its connection address. */
	scheme: string;
	/** What its connection address ends with, after the `?`. */
	urlOptions?: string;
	/** Whether it runs on a processor described by this `/proc/cpuinfo`; not there: on any. */
	runsOn?(cpuinfo: string): boolean;
	/** Has an account of its own for the server, beside the app's. */
	rootAccount: boolean;
	/** The files of one major cannot be read by another: a new one gets them through a dump. */
	filesOfMajor: boolean;
	/** The user and database an app signs in with, also for a record that does not say. */
	names(row: Names): { user: string | null; dbName: string | null };
	/** Environment and command for the official image (init variables apply once). */
	container(
		row: Names & { memoryMb?: number | null; replicaSet?: boolean },
		secrets: Secrets,
		/**
		 * `appendonly: false` starts a key/value store without AOF so it reads dump.rdb. `log`: every
		 * change is written down (`rewind`).
		 */
		opts?: { appendonly?: boolean; log?: boolean }
	): ContainerSpec;
	/** Writes the dump to its standard output. */
	dump(row: Names, secrets: Secrets): Command & { ext: string };
	/**
	 * Reads a dump from its standard input; null for a key/value store, which reads a file only when
	 * it starts (`load.ts`). `foreign`: the file is not one the panel wrote.
	 */
	load(row: Names, secrets: Secrets, foreign?: boolean): Command | null;
	/**
	 * Steps that rename the database and/or the user inside the running container, in order. Each can
	 * be run again: a step whose work is done already does nothing. A run that failed half way left
	 * the temporary role behind and the user renamed, and the second try stopped at both.
	 */
	rename(row: Names, next: Names, secrets: Secrets, tempPassword: string): DbStep[];
	/** Sets the password of the app's user; none when the password is part of the container. */
	setPassword(row: Names, secrets: Secrets, newPassword: string): DbStep[];
	/**
	 * A login over TCP with the user an app uses, so a wrong password fails as it would for the app.
	 */
	signIn(row: Names, secrets: Pick<Secrets, 'password'>): Command;
	/** Not there: it goes back to its dumps only. */
	rewind?: DatabaseRewind;
	/** Not there: no other server can keep a copy that follows. */
	standby?: DatabaseStandby;
	/** What every data directory of it has, below the volume; null when it can be empty. */
	dataMark(path: string, major: string | null): string | null;
};
