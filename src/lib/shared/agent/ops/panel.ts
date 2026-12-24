// What the agent can be asked about the panel itself: its settings and updates. Part of ops.ts, which everything imports.
import { HOST_NAME } from '../../domain.ts';
import { z } from 'zod';

export const panelOps = {
	// ---- panel (its own env file; the panel cannot write /etc/atc-server itself) ----------------
	'panel.config.get': {
		params: z.object({}).strict(),
		result: z.object({ origin: z.string(), domain: z.string().nullable(), tls: z.boolean() })
	},
	'panel.config.set': {
		// Rewrites ORIGIN/DOMAIN/SESSION_SECURE in panel.env (atomic, other keys kept).
		params: z
			.object({
				domain: z.string().regex(HOST_NAME).nullable(),
				tls: z.boolean(),
				/** Host used in ORIGIN when there is no domain (the primary IP). */
				// a host name or an address, with a port at most
				fallbackHost: z
					.string()
					.min(1)
					.max(253)
					.regex(/^[A-Za-z0-9.:[\]-]+$/)
					.optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true), origin: z.string() })
	},
	'panel.restart': {
		// Restarts atc-panel.service after `delayMs` so the caller's response gets out first.
		params: z.object({ delayMs: z.number().int().min(0).max(60_000).default(1500) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'panel.update.start': {
		// Starts install/update.sh as a transient systemd unit and returns at once; poll `panel.update.status`.
		params: z
			.object({
				source: z.discriminatedUnion('kind', [
					z.object({
						kind: z.literal('url'),
						url: z.url().max(2000),
						sha256: z.string().regex(/^[0-9a-f]{64}$/),
						/** The archive's signature; update.sh checks it with the running release's key. */
						signatureUrl: z.url().max(2000),
						/** Sent as `Authorization: Bearer` from a root-only file, never on argv. */
						token: z.string().max(500).optional(),
						/**
						 * Where the releases in between are listed: a server that missed signing-key
						 * rotations installs them one by one until it trusts the target's key.
						 */
						chain: z
							.object({
								repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
								version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
								includePrerelease: z.boolean()
							})
							.strict()
							.optional()
					}),
					// an installed release, by its own folder: nothing else is switched to
					z.object({
						kind: z.literal('release'),
						path: z
							.string()
							.regex(/^\/opt\/atc-server\/releases\/[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/)
					})
				])
			})
			.strict(),
		result: z.object({ ok: z.literal(true), id: z.string() })
	},
	'panel.update.status': {
		params: z.object({ id: z.string().regex(/^[0-9a-z-]{1,40}$/) }).strict(),
		result: z.object({
			id: z.string(),
			status: z.enum(['running', 'done', 'failed', 'rolled_back', 'unknown']),
			phase: z.string(),
			previous: z.string().nullable(),
			release: z.string().nullable(),
			error: z.string().nullable(),
			at: z.string().nullable(),
			log: z.array(z.string())
		})
	},
	'panel.releases': {
		params: z.object({}).strict(),
		result: z.object({
			current: z.string().nullable(),
			/** The release the pm2 daemon runs from; it cannot be removed either. */
			pm2: z.string().nullable().optional(),
			releases: z.array(
				z.object({
					path: z.string(),
					version: z.string(),
					installedAt: z.string(),
					/** The pm2 this release brings along. */
					pm2Version: z.string().nullable().optional(),
					/** Its package.json is broken: `version` is the folder's name; only removable. */
					unreadable: z.boolean().optional()
				})
			)
		})
	},
	'panel.release.remove': {
		// Deletes one installed release directory; the active one, the one
		// pm2 runs from and paths outside releases/ are refused.
		params: z.object({ path: z.string().min(1).max(500) }).strict(),
		result: z.object({ ok: z.literal(true) })
	}
} as const;
