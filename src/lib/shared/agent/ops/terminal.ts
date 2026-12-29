// What the agent can be asked about terminals. Part of ops.ts, which everything imports.
import { z } from 'zod';
import { absPath, unixName, dockerId } from './schemas.ts';

export const terminalOps = {
	// ---- terminal (root pty) ---------------------------------------------------------------------
	'terminal.open': {
		params: z
			.object({
				cols: z.number().int().min(10).max(500),
				rows: z.number().int().min(3).max(200),
				cwd: absPath.optional(),
				/** The unix account the shell runs as; root when left out. */
				user: unixName.optional(),
				/** A shell inside this Docker container (`docker exec -it`) instead of a host shell. */
				container: dockerId.optional(),
				/** The panel account that opens it. */
				by: z.string().max(64).optional(),
				/** Variables for the shell, and folders that come first in its PATH. */
				env: z
					.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(8192))
					.optional(),
				path: z.array(absPath).max(10).optional()
			})
			.strict(),
		result: z.object({ id: z.string() })
	},
	'terminal.attach': {
		// Long-lived: replays the scrollback then streams `log` events { data: base64 } until the pty exits or the caller aborts.
		params: z.object({ id: z.string().min(1).max(64) }).strict(),
		// `moved`: another caller attached to the shell and goes on with it; the shell runs on
		result: z.object({ exitCode: z.number().int().nullable(), moved: z.boolean().optional() })
	},
	'terminal.input': {
		params: z.object({ id: z.string().min(1).max(64), data: z.string().max(1_000_000) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'terminal.resize': {
		params: z
			.object({
				id: z.string().min(1).max(64),
				cols: z.number().int().min(10).max(500),
				rows: z.number().int().min(3).max(200)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'terminal.close': {
		params: z.object({ id: z.string().min(1).max(64) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'terminal.list': {
		params: z.object({}).strict(),
		result: z.object({
			sessions: z.array(
				z.object({
					id: z.string(),
					startedAt: z.string(),
					attached: z.boolean(),
					cwd: z.string(),
					user: z.string(),
					/** The panel account that opened it; null: an agent that did not ask. */
					by: z.string().nullable().default(null)
				})
			)
		})
	}
} as const;
