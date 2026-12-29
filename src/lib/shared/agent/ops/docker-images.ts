// What the agent can be asked about the images of Docker. Part of ops.ts, which everything imports.
import { z } from 'zod';
import { nonNeg, absPath, baseImages } from './schemas.ts';
import { BUILT_IMAGE } from '../../built-image.ts';

export const dockerImageOps = {
	'docker.image.pull': {
		// Job: streams `progress` { status, id?, current?, total? } from the engine.
		params: z.object({ image: z.string().min(1).max(200) }).strict(),
		result: z.object({ ok: z.literal(true), image: z.string() })
	},
	'docker.image.build': {
		// Job: `docker build` of a folder. `log` { line }. The commands of the Dockerfile run in
		// containers held to the limits of background work.
		params: z
			.object({
				context: absPath,
				/** The Dockerfile, from the context. */
				dockerfile: z
					.string()
					.min(1)
					.max(300)
					.refine((p) => !p.startsWith('/') && !p.split('/').includes('..'), 'inside the context'),
				/** Only a name no registry is asked for. */
				tag: z.string().regex(BUILT_IMAGE),
				/** Asks the registries for newer base images. */
				pull: z.boolean().default(true),
				/** The images of an earlier build of it, to begin with those again; fails where it cannot. */
				bases: baseImages.optional()
			})
			.strict(),
		/** `bases`: the images it began with; missing where the builder does not tell. */
		result: z.object({ ok: z.literal(true), image: z.string(), bases: baseImages.optional() })
	},
	'docker.image.saved': {
		// The image a file of `docker save` holds, read to its end and not loaded. `tag`: null for a
		// file that would not be loaded. `content`: what the image is (agent/src/image-content.ts);
		// null with a `problem` when a layer is missing or damaged.
		params: z.object({ path: absPath }).strict(),
		result: z.object({
			tag: z.string().nullable(),
			content: z.string().nullable(),
			problem: z.string().nullable()
		})
	},
	'docker.image.load': {
		// Job: an image out of a file of `docker save`, under the name it was saved with; under `as`
		// when another image has that name here. `image`: the name it got.
		params: z
			.object({
				path: absPath,
				tag: z.string().regex(BUILT_IMAGE),
				as: z.string().regex(BUILT_IMAGE).optional(),
				/** What it has to be; another image in the file is not loaded. */
				content: z.string().optional(),
				/**
				 * Only to see that the engine takes it: nothing stays of what was not here before. Refused
				 * (`conflict`) while another image has the name.
				 */
				trial: z.boolean().optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true), image: z.string() })
	},
	'docker.images': {
		/** `shared`: also how much of each other images use too, which the engine has to work out. */
		params: z.object({ shared: z.boolean().optional() }).strict(),
		result: z.object({
			images: z.array(
				z.object({
					id: z.string(),
					tags: z.array(z.string()),
					/** `repo@sha256:…` references. */
					digests: z.array(z.string()).optional(),
					size: nonNeg,
					/** Of `size`: the layers another image has as well. They stay when this one goes. */
					shared: nonNeg.optional(),
					created: z.string(),
					dangling: z.boolean()
				})
			)
		})
	},
	'docker.image.remove': {
		// Removes one image by (short) id or reference; refuses while a container uses it.
		params: z.object({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,199}$/) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.image.tags': {
		// Docker Hub tags of one repository, newest first; "nginx" means library/nginx.
		params: z
			.object({ name: z.string().min(1).max(200), limit: nonNeg.max(100).default(50) })
			.strict(),
		result: z.object({
			tags: z.array(z.object({ name: z.string(), updatedAt: z.string().nullable() }))
		})
	},
	'docker.image.updates': {
		// Whether the registry has a newer image for each tag than the one pulled here (HEAD requests).
		params: z.object({ images: z.array(z.string().min(1).max(200)).max(50) }).strict(),
		result: z.object({
			images: z.array(
				z.object({
					image: z.string(),
					local: z.string().nullable(),
					remote: z.string().nullable(),
					update: z.boolean(),
					error: z.string().nullable()
				})
			)
		})
	},
	'docker.image.config': {
		// Config of an image read from its registry without pulling it; a local copy is the fallback.
		// `local`: only the copy that is here, the one a container would be created from.
		params: z.object({ image: z.string().min(1).max(200), local: z.boolean().optional() }).strict(),
		result: z.object({
			/** Environment defaults of the image; only with `local`. */
			env: z.array(z.string()).optional(),
			/** Id of the copy that is here; only with `local`. */
			id: z.string().optional(),
			/** What it is, whatever it is called (agent/src/image-content.ts); only with `local`. */
			content: z.string().optional(),
			supported: z.boolean(),
			architectures: z.array(z.string()),
			shellOnly: z.boolean(),
			ports: z.array(z.object({ port: nonNeg, proto: z.enum(['tcp', 'udp']) })),
			volumes: z.array(z.string())
		})
	},
	'docker.image.search': {
		// Docker Hub search through the engine; `term` as typed, up to `limit` results.
		params: z
			.object({ term: z.string().min(1).max(200), limit: nonNeg.max(50).default(15) })
			.strict(),
		result: z.object({
			images: z.array(
				z.object({
					name: z.string(),
					description: z.string(),
					stars: nonNeg,
					official: z.boolean()
				})
			)
		})
	}
} as const;
