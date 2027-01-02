// Heavy work runs as a background worker: its own cgroup with a low share of CPU and disk, a memory
// limit and the first place in the kernel's out-of-memory list. Whatever the panel is told to do and
// however long it takes, the hosted sites, databases, SSH and the panel itself come first.
// All workers share WORKER_SLICE, so the memory limit holds for their sum. The slice sits inside
// system.slice because weights only count between neighbours: next to the services, not above them.
import { availableParallelism } from 'node:os';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { setAndRun } from './account-env.ts';
import { totalMemory } from './os/memory.ts';

export const WORKER_SLICE = 'system-atcworker.slice';
/**
 * Where the scheduled tasks of the server's owner run: the same limits, a slice of their own. They
 * used to share the workers' slice, which a starting agent clears of what the last agent left: a
 * task that had nothing to do with the agent ended with every update of the panel.
 */
export const TASK_SLICE = 'system-atctask.slice';
const MB = 1024 * 1024;

/** Work on files: what it reads must not push the memory of the running services out of the cache. */
export const quietMemory = (total = totalMemory()): number =>
	Math.round(Math.max(512 * MB, total * 0.25));
/** Half of the processors, at least one. */
export const workerCpus = (cpus = availableParallelism()): number =>
	Math.max(1, Math.floor(cpus / 2));

export const sliceFile = (
	what = 'background work'
): string => `# Written by ATC Server at every start; changes are overwritten.
[Unit]
Description=ATC Server ${what}

[Slice]
CPUWeight=10
IOWeight=10
MemoryMax=75%
`;

/**
 * In the environment of a worker outside the slice, and of all it starts: the agent's service leaves
 * its children running when it stops, and the next agent finds them by this. The value
 * is this server's since its last start (worker-leftovers.ts).
 */
export const WORKER_MARK = 'ATC_BACKGROUND_WORKER';
let mark = '';
export const markWorkers = (value: string): void => void (mark = value);

export type WorkerOptions = {
	/** Keep the memory, page cache included, small: copies, archives, backups. Builds need more. */
	quiet?: boolean;
	uid?: number;
	gid?: number;
	/**
	 * The variables of the command (account-env.ts): the steps in front of it are root and get
	 * none of them. The caller starts the whole with ROOT_ENV.
	 */
	envFile?: string;
	/**
	 * The name of the worker's scope (`….scope`), for a caller that ends what the command left
	 * running. Without it systemd makes one up.
	 */
	unit?: string;
};

/**
 * Newer versions of systemd-run (259 on Ubuntu 26.04) replace every `${…}` in the arguments with the
 * variables of the environment: a script handed to bash arrived with holes in it. The option that
 * stops this is unknown to versions before 254, so prepareWorkers tries it and says here.
 */
let expandOption: readonly string[] = [];

/**
 * A /proc of its own, where an account sees its own processes only: in the arguments of the others
 * may stand a password. A scope takes no such option of systemd, so the step does it itself.
 */
export const OWN_PROCESSES = [
	...['unshare', '--mount', '--propagation', 'slave', '--'],
	...['sh', '-c', 'mount -t proc -o hidepid=2 proc /proc && exec "$@"', 'sh']
];
let hidden = false;
/** Whether this system lets root do that (not in every container); worker-process.ts tries it. */
export const hideProcesses = (on: boolean): void => void (hidden = on);

/** Last in the queues for the processor and the disk, first to go when memory runs out. */
const lastInLine = (
	cmd: string,
	args: readonly string[],
	{ uid, gid, envFile }: WorkerOptions
): string[] => [
	'ionice',
	'-c3',
	'choom',
	'-n',
	'800',
	'--',
	// after the steps that need root; the environment stays as the caller made it
	...(uid === undefined
		? []
		: [
				...(hidden ? OWN_PROCESSES : []),
				'setpriv',
				`--reuid=${uid}`,
				`--regid=${gid ?? uid}`,
				'--clear-groups',
				'--'
			]),
	...(envFile === undefined ? [cmd, ...args] : setAndRun(envFile, cmd, args))
];

/** The command that runs `cmd` as a worker. Every step replaces itself, so one pid is enough. */
export function workerCommand(
	cmd: string,
	args: readonly string[],
	opts: WorkerOptions = {}
): { cmd: string; args: string[] } {
	return {
		cmd: 'systemd-run',
		args: [
			'--scope',
			'--quiet',
			'--collect',
			...expandOption,
			`--slice=${WORKER_SLICE}`,
			...(opts.unit ? [`--unit=${opts.unit}`] : []),
			'--nice=19',
			...((opts.quiet ?? true) ? ['-p', `MemoryHigh=${quietMemory()}`] : []),
			'--',
			...lastInLine(cmd, args, opts)
		]
	};
}

/**
 * `scope`: a worker in the slice, with its limits. `nice`: where systemd-run does not work, the last
 * place in every queue but no memory limit; the panel tells the admin. `plain`: a test or a
 * development run (no systemd, no root), the command as it is.
 */
type Mode = 'scope' | 'nice' | 'plain';
let mode: Mode = 'plain';
export const enableWorkers = (as: Mode = 'scope'): void => void (mode = as);
/** Whether a worker gets a scope of its own in the slice. */
export const scopesWorkers = (): boolean => mode === 'scope';
/** Whether programs of root stand in front of a worker's command. */
export const wrapsWorkers = (): boolean => mode !== 'plain';
/** What a worker's own environment must hold besides what the caller gives it. */
export const markEnv = (): Record<string, string> =>
	mode === 'nice' ? { [WORKER_MARK]: mark } : {};
/** What this systemd-run needs to leave the arguments as they are. */
export const keepArguments = (option: readonly string[]): void => void (expandOption = option);

let held = false;
/**
 * While workers of an agent that is gone still run, nothing heavy starts: this agent's locks know
 * nothing of them, so the same folder, disk or repository could be worked on twice.
 */
export const holdWorkers = (hold: boolean): void => void (held = hold);
/** Refuses while workers of an agent that is gone still run. */
export function assertNoLeftovers(): void {
	if (held)
		throw new AgentError('busy', 'work of the previous agent has not ended yet', {
			leftover: true
		});
}
/** How heavy work runs now, for the panel. */
export const workerState = (): 'limited' | 'unlimited' | 'waiting' | undefined =>
	held ? 'waiting' : mode === 'plain' ? undefined : mode === 'scope' ? 'limited' : 'unlimited';

/** `cmd` as a worker where that is possible. */
export const asWorker = (
	cmd: string,
	args: readonly string[],
	opts?: WorkerOptions
): { cmd: string; args: readonly string[] } => {
	assertNoLeftovers();
	if (mode === 'plain') return { cmd, args };
	if (mode === 'scope') return workerCommand(cmd, args, opts);
	return {
		cmd: 'nice',
		args: ['-n', '19', 'env', `${WORKER_MARK}=${mark}`, ...lastInLine(cmd, args, opts ?? {})]
	};
};
