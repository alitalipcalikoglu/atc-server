// Sources the agent follows without a program of its own: Docker's events from the engine's socket
// and the new lines of a log file. Each `docker events` and `tail -F` was a process that lived as
// long as a page was open, and one that lived on when the agent restarted (audit 2026-12-23).
import http from 'node:http';
import { open, stat } from 'node:fs/promises';
import { watch, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';
import { LINE_PARSED, Lines } from './lines.ts';

const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
/** A source that ran this long starts over quickly; one that keeps failing waits longer. */
const STEADY_MS = 60_000;

/** Lifecycle actions that change what a container list shows; exec and attach noise is not. */
const CONTAINER_ACTIONS = new Set([
	'create',
	'start',
	'restart',
	'stop',
	'die',
	'kill',
	'oom',
	'pause',
	'unpause',
	'destroy',
	'rename',
	'health_status'
]);

export type ContainerChange = { id: string; name: string; action: string; project: string | null };

/** One event of the engine (a line of JSON), when it changes a container's state. */
export function containerChange(line: string): ContainerChange | null {
	try {
		const e = JSON.parse(line) as {
			Type?: string;
			Action?: string;
			Actor?: { ID?: string; Attributes?: Record<string, string> };
		};
		if (e.Type !== 'container' || typeof e.Action !== 'string') return null;
		// "health_status: healthy" → "health_status"
		const action = (e.Action.split(':')[0] ?? '').trim();
		if (!CONTAINER_ACTIONS.has(action)) return null;
		const attrs = e.Actor?.Attributes ?? {};
		return {
			id: e.Actor?.ID ?? '',
			name: attrs.name ?? '',
			action: action === 'health_status' ? e.Action.replace(/\s+/g, ' ').trim() : action,
			project: attrs['com.docker.compose.project'] ?? null
		};
	} catch {
		return null;
	}
}

type Backoff = { backoffMs?: [number, number]; steadyMs?: number; appearMs?: number };

/**
 * The container events of the engine at `socketPath`, until `signal` ends it. `onOpen` each time
 * the stream opens: what happened while it was away was not told, so the listener reads the whole
 * state once. No Docker, or one that stopped: tried again with a growing wait.
 */
export function followContainerEvents(
	socketPath: string,
	onChange: (change: ContainerChange) => void,
	signal: AbortSignal,
	o: Backoff & { onOpen?: () => void } = {}
): void {
	const [first, max] = o.backoffMs ?? [BACKOFF_START_MS, BACKOFF_MAX_MS];
	let wait = first;
	let timer: NodeJS.Timeout | undefined;
	let req: http.ClientRequest | null = null;
	let appears: FSWatcher | null = null;
	const stopLooking = (): void => {
		appears?.close();
		appears = null;
	};
	/**
	 * No Docker on this server yet: its socket is watched for, so that one installed while a page
	 * is open is followed as it starts and not up to half a minute later (audit 2026-12-23). The
	 * growing wait goes on beside it, for a folder that cannot be watched.
	 */
	const lookForSocket = (): void => {
		if (appears || signal.aborted) return;
		try {
			appears = watch(dirname(socketPath), (_event, name) => {
				if (name !== basename(socketPath) || signal.aborted) return;
				stopLooking();
				clearTimeout(timer);
				wait = first;
				// the engine makes its socket a moment before it listens on it
				timer = setTimeout(connect, o.appearMs ?? 500);
				timer.unref();
			});
			appears.on('error', stopLooking);
		} catch {
			appears = null;
		}
	};
	const connect = (): void => {
		if (signal.aborted) return;
		const started = Date.now();
		let over = false;
		const again = (): void => {
			if (over) return;
			over = true;
			req = null;
			if (signal.aborted) return;
			wait = Date.now() - started > (o.steadyMs ?? STEADY_MS) ? first : Math.min(wait * 2, max);
			timer = setTimeout(connect, wait);
			timer.unref();
		};
		const filters = encodeURIComponent(JSON.stringify({ type: ['container'] }));
		req = http.request({ socketPath, path: `/events?filters=${filters}`, method: 'GET' }, (res) => {
			if (res.statusCode !== 200) {
				res.resume();
				res.on('end', again);
				res.on('error', again);
				return;
			}
			// a line longer than the bound is not one of ours: it comes in pieces that say nothing
			const lines = new Lines(
				(line) => {
					const change = containerChange(line);
					if (change && !signal.aborted) onChange(change);
				},
				{ max: LINE_PARSED }
			);
			res.on('data', (chunk: Buffer) => lines.pushBytes(chunk));
			res.on('close', again);
			res.on('error', again);
			stopLooking();
			o.onOpen?.();
		});
		req.on('error', (err: NodeJS.ErrnoException) => {
			if (err.code === 'ENOENT') lookForSocket();
			again();
		});
		req.end();
	};
	signal.addEventListener(
		'abort',
		() => {
			clearTimeout(timer);
			stopLooking();
			req?.destroy();
		},
		{ once: true }
	);
	connect();
}

/**
 * The lines added to `path` from now on, until `signal` ends it: the folder is watched (a file
 * that is rotated or made later is a new entry of it), and what was added is read from where the
 * last read ended. A file that got shorter is read from its start.
 */
export function followFile(
	path: string,
	onLine: (line: string) => void,
	signal: AbortSignal,
	o: { settleMs?: number; retryMs?: number } = {}
): void {
	const name = basename(path);
	const lines = new Lines(onLine, { max: LINE_PARSED });
	let at: number | null = null;
	let reading = false;
	let again = false;
	let watcher: FSWatcher | null = null;
	let timer: NodeJS.Timeout | undefined;
	const read = async (): Promise<void> => {
		if (reading) {
			again = true;
			return;
		}
		reading = true;
		try {
			do {
				again = false;
				const size = await stat(path).then(
					(s) => s.size,
					() => null
				);
				// not there (yet): its first lines are new ones
				if (size === null) {
					at = 0;
					continue;
				}
				// the first look: only what comes after it is told
				if (at === null) {
					at = size;
					continue;
				}
				if (size < at) at = 0;
				if (size === at) continue;
				const fd = await open(path, 'r');
				try {
					const piece = Buffer.alloc(Math.min(size - at, 1024 * 1024));
					while (at < size && !signal.aborted) {
						const { bytesRead } = await fd.read(piece, 0, Math.min(piece.length, size - at), at);
						if (bytesRead === 0) break;
						at += bytesRead;
						lines.pushBytes(piece.subarray(0, bytesRead));
					}
				} finally {
					await fd.close();
				}
			} while (again && !signal.aborted);
		} catch {
			// unreadable for a moment (rotated between the look and the read): the next change reads on
		} finally {
			reading = false;
		}
	};
	const start = (): void => {
		if (signal.aborted) return;
		try {
			watcher = watch(dirname(path), (_event, changed) => {
				if (changed === null || changed === name) void read();
			});
			watcher.on('error', () => {
				watcher?.close();
				watcher = null;
				timer = setTimeout(start, o.retryMs ?? BACKOFF_MAX_MS);
				timer.unref();
			});
			void read();
		} catch {
			// the folder is not there yet (no app was ever started)
			timer = setTimeout(start, o.retryMs ?? BACKOFF_MAX_MS);
			timer.unref();
		}
	};
	signal.addEventListener(
		'abort',
		() => {
			clearTimeout(timer);
			watcher?.close();
		},
		{ once: true }
	);
	start();
}
