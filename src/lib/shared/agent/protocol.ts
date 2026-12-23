// Wire protocol between the panel (client) and the root agent (server).
// Transport: Unix domain socket, newline-delimited JSON, one frame per line.
import { z } from 'zod';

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
export type RequestFrame = z.infer<typeof requestFrame>;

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
export type EventFrame = z.infer<typeof eventFrame>;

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

export const MAX_FRAME_BYTES = 1024 * 1024;

/**
 * How much of a file one `fs.uploadChunk` carries. It travels as base64 inside one frame, so it is
 * four thirds of this on the wire and has to stay under the frame limit with room for the rest of
 * the frame. Review: 1 MiB chunks made 1.4 MB frames; the agent closed the connection on each, and
 * with it everything else the panel had running.
 */
export const UPLOAD_CHUNK_BYTES = 512 * 1024;
export const UPLOAD_CHUNK_CHARS = Math.ceil(UPLOAD_CHUNK_BYTES / 3) * 4;
