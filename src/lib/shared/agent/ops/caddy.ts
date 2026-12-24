// What the agent can be asked about Caddy. Part of ops.ts, which everything imports.
import { z } from 'zod';
import { nonNeg } from './schemas.ts';

export const caddyOps = {
	// ---- caddy (admin API on the root-only unix socket) ----------------------------------------
	'caddy.status': {
		params: z.object({}).strict(),
		result: z.object({
			running: z.boolean(),
			version: z.string().nullable(),
			configLoaded: z.boolean()
		})
	},
	'caddy.config.get': { params: z.object({}).strict(), result: z.object({ config: z.unknown() }) },
	'caddy.config.load': {
		// Whole-config replace: atomic in Caddy, old config kept on error. Also written to /etc/caddy/atc.json.
		params: z.object({ config: z.record(z.string(), z.unknown()) }).strict(),
		result: z.object({ ok: z.literal(true), warnings: z.array(z.string()) })
	},
	'caddy.upstreams': {
		params: z.object({}).strict(),
		result: z.object({
			upstreams: z.array(z.object({ address: z.string(), numRequests: nonNeg, fails: nonNeg }))
		})
	},
	'caddy.certs': {
		params: z.object({}).strict(),
		result: z.object({
			certs: z.array(
				z.object({
					/** `<issuer directory>/<domain directory>` in Caddy's storage. */
					id: z.string(),
					domain: z.string(),
					issuer: z.string(),
					sans: z.array(z.string()),
					notBefore: z.string(),
					notAfter: z.string(),
					path: z.string()
				})
			)
		})
	},
	/** Sets the certificate of a served domain aside and waits for a new one; the old one comes back on failure. */
	'caddy.cert.renew': {
		params: z
			.object({
				domain: z
					.string()
					.max(253)
					.regex(/^(\*\.)?([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), notAfter: z.string() })
	},
	'caddy.cert.remove': {
		params: z
			.object({
				id: z
					.string()
					.max(400)
					.regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'caddy.certs.sync': {
		// The wildcard certificates the panel got itself: written as <fingerprint>.crt/.key into the
		// directory Caddy loads them from (root:caddy, 0640). `prune: false` leaves every other pair:
		// the panel removes them with `caddy.certs.prune` once the config that no longer names them
		// is loaded and written.
		params: z
			.object({
				files: z
					.array(
						z
							.object({
								name: z.string().regex(/^[a-f0-9]{64}$/),
								cert: z
									.string()
									.min(1)
									.max(64 * 1024),
								key: z
									.string()
									.min(1)
									.max(16 * 1024)
							})
							.strict()
					)
					.max(500),
				prune: z.boolean().optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true), dir: z.string() })
	},
	'caddy.certs.prune': {
		// Removes the pairs of the panel's own that are not in `keep`; refused (conflict) while the
		// config on the disk still names one of them.
		params: z.object({ keep: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(500) }).strict(),
		result: z.object({ ok: z.literal(true), removed: nonNeg })
	},
	'caddy.reload': { params: z.object({}).strict(), result: z.object({ ok: z.literal(true) }) },
	'caddy.authority': {
		// The root certificate of Caddy's own authority (it signs what no public authority does: the
		// panel under an address); null while Caddy has not made one.
		params: z.object({}).strict(),
		result: z.object({ pem: z.string().max(16_384).nullable() })
	}
} as const;
