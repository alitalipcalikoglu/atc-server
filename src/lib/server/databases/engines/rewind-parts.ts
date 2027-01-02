// What the three engines that can go back to a chosen moment have in common.

/** In the container of the database: its log of changes. */
export const LOG_DIR = '/atc-log';
/** In the container of a recovery: the copies. */
export const BASE_DIR = '/atc-base';

/** A container that waits for commands and ends at once when it is told to. */
export const WAITING = ['sh', '-c', 'trap "exit 0" TERM; while :; do sleep 3600 & wait $!; done'];

/** `2027-01-02 03:04:05` in UTC; the engines do not take the `T` and the `Z`. */
export const utcSecond = (at: Date): string => at.toISOString().slice(0, 19).replace('T', ' ');

/** A script for bash, in which a pipe fails with any of its commands. */
export const bash = (script: string, ...args: string[]): string[] => [
	...['bash', '-o', 'pipefail', '-c', script, 'rewind'],
	...args
];
