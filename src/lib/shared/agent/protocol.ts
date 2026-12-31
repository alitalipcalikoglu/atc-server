// Wire protocol between the panel (client) and the root agent (server).
// Transport: Unix domain socket, newline-delimited JSON, one frame per line.
import { z } from 'zod';

/**
 * Raised with a change that the other side of before it cannot read. The installer and the update
 * compare it with the version (`deepHealth`): a release whose two halves differ is not kept.
 */
export const PROTOCOL_VERSION = 1;

/**
 * For work that may take as long as it needs (a first backup, a copy to a slow disk): it runs in the
 * background and can be stopped, so no clock ends it. Two weeks only clean up what never ends.
 */
export const UNLIMITED_MS = 14 * 86_400_000;

export const agentErrorCode = z.enum([
	'bad_request', // malformed frame or params failed validation
	'unknown_op',
	'forbidden',
	'not_found',
	'conflict',
	'timeout',
	'cancelled', // the caller aborted (agent.cancel or connection loss)
	'no_space', // the disk has no room for work that fills it
	'no_memory', // the server has too little memory left to begin this work
	'unavailable', // Docker does not answer on its socket: nothing is known of what was asked for
	'busy', // too much heavy work is already waiting
	'exec_failed', // a child process exited non-zero
	'internal'
]);
export type AgentErrorCode = z.infer<typeof agentErrorCode>;

export const requestFrame = z
	.object({
		id: z.string().min(1).max(64),
		op: z.string().min(1).max(64),
		params: z.unknown().optional()
	})
	.strict();

export const responseFrame = z.discriminatedUnion('ok', [
	z.object({ id: z.string(), ok: z.literal(true), result: z.unknown() }).strict(),
	z
		.object({
			id: z.string(),
			ok: z.literal(false),
			error: z.object({ code: agentErrorCode, message: z.string(), detail: z.unknown().optional() })
		})
		.strict()
]);
export type ResponseFrame = z.infer<typeof responseFrame>;

// Streamed events for long-running ops (jobs); the final response frame closes the stream.
export const eventFrame = z
	.object({
		id: z.string(),
		event: z.enum(['log', 'progress']),
		data: z.unknown()
	})
	.strict();

export const serverFrame = z.union([responseFrame, eventFrame]);
export type ServerFrame = z.infer<typeof serverFrame>;

export class AgentError extends Error {
	constructor(
		public readonly code: AgentErrorCode,
		message: string,
		public readonly detail?: unknown
	) {
		super(message);
		this.name = 'AgentError';
	}
}

/** The agent says that what it was asked about is not there. */
export const notThere = (e: unknown): e is AgentError =>
	e instanceof AgentError && e.code === 'not_found';

export const MAX_FRAME_BYTES = 1024 * 1024;

/**
 * Cuts what a socket delivers into frames, one line each. `push` answers false when a frame is
 * longer than one may be: the connection is of no use any more and the caller closes it.
 *
 * Complete frames are handed on before the rest is measured. Each reader used to measure everything
 * that had arrived first: a frame near the limit that came together with the start of the next one
 * counted as one frame too long, and the connection was closed over it with all that ran on it.
 */
export class FrameReader {
	private buffer = '';
	/** Inside a frame that is too long: what arrives is left out up to the end of its line. */
	private skipping = false;
	/**
	 * With `tooLong` the reader goes on after a frame that is too long instead of giving up: the
	 * frame is left out, `tooLong` gets its first characters (enough for its id), and `push` never
	 * answers false. The panel reads the agent this way: one answer too long must not cost the
	 * backups and deploys that run on the same connection.
	 */
	constructor(private readonly tooLong?: (start: string) => void) {}
	push(chunk: string, each: (line: string) => void): boolean {
		if (this.skipping) {
			const end = chunk.indexOf('\n');
			if (end < 0) return true;
			this.skipping = false;
			chunk = chunk.slice(end + 1);
		}
		this.buffer += chunk;
		let nl: number;
		while ((nl = this.buffer.indexOf('\n')) >= 0) {
			if (nl > MAX_FRAME_BYTES && !this.tooLong) return false;
			const line = this.buffer.slice(0, nl);
			this.buffer = this.buffer.slice(nl + 1);
			if (nl > MAX_FRAME_BYTES) this.tooLong?.(line.slice(0, FRAME_START_CHARS));
			else if (line.trim()) each(line);
		}
		if (this.buffer.length <= MAX_FRAME_BYTES) return true;
		if (!this.tooLong) return false;
		this.tooLong(this.buffer.slice(0, FRAME_START_CHARS));
		this.buffer = '';
		this.skipping = true;
		return true;
	}
}

/** How much of a frame that is too long its reader is told: its id is at the start. */
const FRAME_START_CHARS = 200;
/** The id of a frame from its first characters, null when they do not start as a frame does. */
export const frameIdOf = (start: string): string | null =>
	/^\s*\{"id":"([^"\\]{1,100})"/.exec(start)?.[1] ?? null;

/**
 * The line a frame of the agent travels as. One longer than a frame may be would make the panel
 * close the connection, and with it everything else it had running there: an event that long is
 * left out (null), an answer becomes the error that says so. `tooLong` hears of either.
 */
export function frameLine(
	frame: ServerFrame,
	tooLong: () => void = () => undefined
): string | null {
	const text = JSON.stringify(frame);
	// three bytes at most for each unit of a string
	if (text.length * 3 < MAX_FRAME_BYTES || Buffer.byteLength(text) < MAX_FRAME_BYTES)
		return text + '\n';
	tooLong();
	if ('event' in frame) return null;
	const error = { code: 'internal' as const, message: 'the answer is longer than a frame may be' };
	return JSON.stringify({ id: frame.id, ok: false, error }) + '\n';
}

/**
 * How much of a file one `fs.uploadChunk` carries. It travels as base64 inside one frame, so it is
 * four thirds of this on the wire and has to stay under the frame limit with room for the rest of
 * the frame. Before: 1 MiB chunks made 1.4 MB frames; the agent closed the connection on each, and
 * with it everything else the panel had running.
 */
export const UPLOAD_CHUNK_BYTES = 512 * 1024;
export const UPLOAD_CHUNK_CHARS = Math.ceil(UPLOAD_CHUNK_BYTES / 3) * 4;
