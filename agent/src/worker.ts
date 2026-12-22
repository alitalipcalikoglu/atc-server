// Heavy work runs as a background worker: its own cgroup with a low share of CPU and disk, a memory
// limit and the first place in the kernel's out-of-memory list. Whatever the panel is told to do and
// however long it takes, the hosted sites, databases, SSH and the panel itself come first.
// All workers share WORKER_SLICE, so the memory limit holds for their sum. The slice sits inside
// system.slice because weights only count between neighbours: next to the services, not above them.
import { availableParallelism, totalmem } from 'node:os';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

export const WORKER_SLICE = 'system-atcworker.slice';
const MB = 1024 * 1024;

/** Work on files: what it reads must not push the memory of the running services out of the cache. */
export const quietMemory = (total = totalmem()): number =>
	Math.round(Math.max(512 * MB, total * 0.25));
/** Half of the processors, at least one. */
export const workerCpus = (cpus = availableParallelism()): number =>
	Math.max(1, Math.floor(cpus / 2));

export const sliceFile =
	(): string => `# Written by ATC Server at every start; changes are overwritten.
[Unit]
Description=ATC Server background work

[Slice]
CPUWeight=10
IOWeight=10
MemoryMax=75%
`;

export type WorkerOptions = {
	/** Keep the memory, page cache included, small: copies, archives, backups. Builds need more. */
	quiet?: boolean;
	uid?: number;
	gid?: number;
};

/**
 * Newer versions of systemd-run (259 on Ubuntu 26.04) replace every `${…}` in the arguments with the
 * variables of the environment: a script handed to bash arrived with holes in it. The option that
 * stops this is unknown to versions before 254, so prepareWorkers tries it and says here.
 */
let expandOption: readonly string[] = [];

/** The command that runs `cmd` as a worker. Every step replaces itself, so one pid is enough. */
export function workerCommand(
	cmd: string,
	args: readonly string[],
	{ quiet = true, uid, gid }: WorkerOptions = {}
): { cmd: string; args: string[] } {
	return {
		cmd: 'systemd-run',
		args: [
			'--scope',
			'--quiet',
			'--collect',
			...expandOption,
			`--slice=${WORKER_SLICE}`,
			'--nice=19',
			...(quiet ? ['-p', `MemoryHigh=${quietMemory()}`] : []),
			'--',
			'ionice',
			'-c3',
			'choom',
			'-n',
			'800',
			'--',
			// after the steps that need root; the environment stays as the caller made it
			...(uid === undefined
				? []
				: ['setpriv', `--reuid=${uid}`, `--regid=${gid ?? uid}`, '--clear-groups', '--']),
			cmd,
			...args
		]
	};
}

let ready = false;
/** Workers need systemd and root: a test or a development run starts the command as it is. */
export const enableWorkers = (): void => void (ready = true);
/** What this systemd-run needs to leave the arguments as they are. */
export const keepArguments = (option: readonly string[]): void => void (expandOption = option);

let held = false;
/**
 * While workers of an agent that is gone still run, nothing heavy starts: this agent's locks know
 * nothing of them, so the same folder, disk or repository could be worked on twice.
 */
export const holdWorkers = (hold: boolean): void => void (held = hold);

/** `cmd` as a worker where that is possible. */
export const asWorker = (
	cmd: string,
	args: readonly string[],
	opts?: WorkerOptions
): { cmd: string; args: readonly string[] } => {
	if (held)
		throw new AgentError('busy', 'work of the previous agent has not ended yet', {
			leftover: true
		});
	return ready ? workerCommand(cmd, args, opts) : { cmd, args };
};
