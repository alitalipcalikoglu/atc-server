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
/** The beginning of a dump file, as the agent reads it. */
export type DumpHead = { binary: boolean; content: string };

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
		row: Names & { memoryMb?: number | null },
		secrets: Secrets,
		/** `appendonly: false` starts a key/value store without AOF so it reads dump.rdb. */
		opts?: { appendonly?: boolean }
	): ContainerSpec;
	/** Writes the dump to its standard output. */
	dump(row: Names, secrets: Secrets): Command & { ext: string };
	/**
	 * Reads a dump from its standard input; null for a key/value store, which reads a file only when
	 * it starts (`load.ts`). `foreign`: the file is not one the panel wrote.
	 */
	load(row: Names, secrets: Secrets, foreign?: boolean): Command | null;
	/**
	 * Whether a dump loads all or nothing, so that a load that fails leaves the database as it was.
	 */
	loadsWhole(head: () => Promise<DumpHead>): Promise<boolean>;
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
	/** What every data directory of it has, below the volume; null when it can be empty. */
	dataMark(path: string, major: string | null): string | null;
};
