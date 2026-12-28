// What the agent can be asked about Caddy. Part of ops.ts, which everything imports.
import { z } from 'zod';
import { DOMAIN } from '../../domain.ts';
import { nonNeg } from './schemas.ts';

const staged = z
	.string()
	.regex(/^[a-f0-9]{16}$/)
	.optional();

/** The id of a site, as in src/lib/server/caddy/site-schema.ts. */
const siteId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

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
	'caddy.config.load': {
		// Whole-config replace: atomic in Caddy, old config kept on error. Also written to /etc/caddy/atc.json.
		// `staged`: a config too large for one message, handed over before with `caddy.config.part`.
		params: z.object({ config: z.record(z.string(), z.unknown()).optional(), staged }).strict(),
		result: z.object({ ok: z.literal(true), warnings: z.array(z.string()) })
	},
	'caddy.config.part': {
		// One piece of a config's JSON text, in order from `seq` 0. Kept in memory for two minutes,
		// 32 MiB at most, one config at a time; `caddy.config.load` or `.check` takes it.
		params: z
			.object({
				id: z.string().regex(/^[a-f0-9]{16}$/),
				seq: z.number().int().min(0).max(1000),
				text: z
					.string()
					.min(1)
					.max(600 * 1024)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), bytes: nonNeg })
	},
	'caddy.config.check': {
		// Caddy's own `validate` of a config; nothing is loaded or written.
		params: z.object({ config: z.record(z.string(), z.unknown()).optional(), staged }).strict(),
		result: z.object({ ok: z.boolean(), error: z.string().optional() })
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
				domain: z.string().max(253).regex(DOMAIN)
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
	'caddy.authority': {
		// The root certificate of Caddy's own authority (it signs what no public authority does: the
		// panel under an address); null while Caddy has not made one.
		params: z.object({}).strict(),
		result: z.object({ pem: z.string().max(16_384).nullable() })
	},
	// ---- the panel's own build of Caddy (src/lib/shared/caddy-filter.ts) ------------------------
	'caddy.filter.status': {
		// `active`: the version that runs and has both handlers; null: it does not. `broken`: why the
		// build the unit names does not run, or would not start again.
		params: z.object({}).strict(),
		result: z.object({ active: z.string().nullable(), broken: z.string().nullable() })
	},
	'caddy.filter.install': {
		// Downloads the pinned build and restarts Caddy with it; the one before comes back when it
		// does not start.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true), version: z.string() })
	},
	'caddy.filter.remove': {
		// Back to the packaged Caddy; the config it runs must not name the two handlers any more.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	// ---- the visits of a site ------------------------------------------------------------------
	'caddy.access.read': {
		// The newest visits first. `status`: the first digit of the answer's code; `q`: part of the
		// address, the visitor's address, the browser or the page they came from.
		params: z
			.object({
				site: siteId,
				status: z.enum(['2', '3', '4', '5']).optional(),
				q: z.string().min(1).max(200).optional(),
				/** Only visits the web application firewall found something in. */
				found: z.boolean().optional(),
				limit: z.number().int().min(1).max(500)
			})
			.strict(),
		result: z.object({
			rows: z.array(
				z.object({
					at: z.number(),
					ip: z.string(),
					method: z.string(),
					host: z.string(),
					uri: z.string(),
					status: z.number(),
					size: nonNeg,
					ms: z.number(),
					agent: z.string(),
					referer: z.string(),
					/** What the firewall found in it: the rule and what the rule says. */
					findings: z.array(z.object({ rule: z.number(), text: z.string() })),
					/** The firewall refused it. */
					blocked: z.boolean()
				})
			),
			/** The look ended before it had gone through every record. */
			cut: z.boolean()
		})
	},
	'caddy.logs.age': {
		// Turns over the logs of requests that hold a record older than a day and throws away the
		// copies past their time. `failed`: files that could not be, each with its reason.
		params: z.object({}).strict(),
		result: z.object({ turned: nonNeg, removed: nonNeg, failed: z.array(z.string()) })
	},
	'caddy.access.clear': {
		// With what the firewall wrote down about these visits. `gone`: Caddy no longer writes to the
		// file (the log is off, the site is removed). Fails with the names of the files that are left.
		params: z.object({ site: siteId, gone: z.boolean().optional() }).strict(),
		result: z.object({ ok: z.literal(true) })
	}
} as const;
