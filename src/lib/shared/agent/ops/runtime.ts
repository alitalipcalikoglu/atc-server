// What the agent can be asked about Node runtimes. Part of ops.ts, which everything imports.
import { z } from 'zod';
import { PHP_VERSION_IDS } from '../../php.ts';

const phpVersion = z.enum(PHP_VERSION_IDS);
export const runtimeOps = {
	// ---- node runtimes for hosted apps (/opt/atc-server/runtimes) ------------------------------
	'runtime.list': {
		params: z.object({}).strict(),
		result: z.object({
			runtimes: z.array(z.object({ version: z.string(), path: z.string(), bin: z.string() }))
		})
	},
	'runtime.install': {
		// Streams `progress` { phase, pct }. Checksum-verified official tarball.
		params: z.object({ version: z.string().regex(/^v\d+\.\d+\.\d+$/) }).strict(),
		result: z.object({ ok: z.literal(true), path: z.string(), bin: z.string() })
	},
	'runtime.remove': {
		params: z.object({ version: z.string().regex(/^v\d+\.\d+\.\d+$/) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'runtime.resolve': {
		// The release to install for a range (`pickNodeRelease`: nearest supported LTS, else the newest
		// stable one with lts null), from nodejs.org/dist/index.json, cached 1 h.
		params: z.object({ range: z.string().max(64) }).strict(),
		result: z.object({ version: z.string().nullable(), lts: z.string().nullable() })
	},
	// ---- PHP versions of hosted apps (packages of the system) ----------------------------------
	'php.list': {
		params: z.object({}).strict(),
		result: z.object({ versions: z.array(z.object({ version: phpVersion, release: z.string() })) })
	},
	'php.install': {
		// Streams the lines of the package manager; an installed version is answered at once.
		params: z.object({ version: phpVersion }).strict(),
		result: z.object({ ok: z.literal(true), release: z.string() })
	},
	'php.remove': {
		params: z.object({ version: phpVersion }).strict(),
		result: z.object({ ok: z.literal(true) })
	}
} as const;
