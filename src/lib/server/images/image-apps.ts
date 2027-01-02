// Apps built from the Dockerfile of a repository: each is a stack of one service whose image is made
// on this server. The stack is what runs (docker/stacks.ts); this keeps where its image comes from
// and how the container is started, and writes the compose file from it.
import { noteReach } from '#lib/server/walls/limits.js';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AgentLike } from '#lib/server/agent/client.js';
import { type AppSource, sourceSchema } from '#lib/server/apps/source.js';
import { sharedPath } from '#lib/server/apps/release-path.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { imageApp, stack } from '#lib/server/db/schema.js';
import { STACKS_DIR } from '#lib/server/docker/stacks.js';
import {
	accountName,
	type BuildAccount,
	ensureBuildAccount
} from '#lib/server/host/build-account.js';
import { STACK_NAME } from '#lib/docker.js';
import { baseImages, dockerName } from '#lib/shared/agent/ops/schemas.js';

export type ImageAppRow = typeof imageApp.$inferSelect;
export type GitSource = Extract<AppSource, { kind: 'git' }>;

export const IMAGES_DIR = '/srv/image-builds';
export const imageHome = (name: string): string => `${IMAGES_DIR}/${name}`;
/** The account that fetches the repository. No file of the repository is ever run by it. */
export const builderOf = (name: string): BuildAccount => ({
	name: accountName('img-', name),
	home: imageHome(name)
});
export const mirrorId = (name: string): string => `image.${name}`;

/** A folder inside the container. */
const insidePath = z
	.string()
	.max(200)
	.regex(/^(\/[A-Za-z0-9._-]+)+$/)
	.refine((p) => !p.split('/').some((s) => s === '.' || s === '..'));

export const OWN_NETWORKS: readonly string[] = ['host', 'none', 'bridge'];
export const settingsSchema = z.object({
	folder: z.union([z.literal(''), sharedPath]).default(''),
	dockerfile: sharedPath.default('Dockerfile'),
	port: z.coerce.number().int().min(1).max(65535),
	env: z
		.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(8192))
		.refine((e) => Object.keys(e).length <= 200)
		.default({}),
	volumes: z.array(insidePath).max(20).default([]),
	// Docker's own three are no networks a stack can join
	networks: z
		.array(dockerName.refine((n) => !OWN_NETWORKS.includes(n)))
		.max(20)
		.default([]),
	memoryMb: z.number().int().min(16).max(1_048_576).nullable().default(null),
	healthPath: z
		.union([
			z.literal(''),
			z
				.string()
				.max(300)
				.regex(/^\/[\x21-\x7e]*$/)
		])
		.default(''),
	saveImage: z.boolean().default(false)
});
export type ImageSettings = z.output<typeof settingsSchema>;

export const getImageApp = (name: string, db: Db = getDb()): ImageAppRow | undefined =>
	db.select().from(imageApp).where(eq(imageApp.stack, name)).get();

export const imageSource = (row: Pick<ImageAppRow, 'source'>): GitSource =>
	sourceSchema.parse(JSON.parse(row.source)) as GitSource;

export function imageSettings(row: ImageAppRow): ImageSettings {
	const read = (text: string): unknown => JSON.parse(text);
	return settingsSchema.parse({
		folder: row.folder,
		dockerfile: row.dockerfile,
		port: row.port,
		env: read(decryptSecret(row.envEnc)),
		volumes: read(row.volumes),
		networks: read(row.networks),
		memoryMb: row.memoryMb,
		healthPath: row.healthPath,
		saveImage: row.saveImage
	});
}

const columns = (s: ImageSettings) => ({
	folder: s.folder,
	dockerfile: s.dockerfile,
	port: s.port,
	envEnc: encryptSecret(JSON.stringify(s.env)),
	volumes: JSON.stringify(s.volumes),
	networks: JSON.stringify(s.networks),
	memoryMb: s.memoryMb,
	healthPath: s.healthPath,
	saveImage: s.saveImage
});

export function saveSettings(name: string, s: ImageSettings, db: Db = getDb()): void {
	db.update(imageApp)
		.set({ ...columns(s), updatedAt: new Date().toISOString() })
		.where(eq(imageApp.stack, name))
		.run();
	noteReach(name, Object.values(s.env), db);
}
export function saveSource(name: string, source: GitSource, db: Db = getDb()): void {
	db.update(imageApp)
		.set({ source: JSON.stringify(source), updatedAt: new Date().toISOString() })
		.where(eq(imageApp.stack, name))
		.run();
}

export const freeName = (name: string, db: Db = getDb()): boolean =>
	STACK_NAME.test(name) && !db.select().from(stack).where(eq(stack.name, name)).get();

/** The records only: the files of the stack come with the first deploy. */
export function insertImageApp(
	name: string,
	source: GitSource,
	settings: ImageSettings,
	db: Db = getDb()
): ImageAppRow {
	const at = { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
	return db.transaction((tx) => {
		tx.insert(stack)
			.values({ name, dir: `${STACKS_DIR()}/${name}`, reach: '[]', ...at })
			.run();
		noteReach(name, Object.values(settings.env), tx);
		return tx
			.insert(imageApp)
			.values({ stack: name, source: JSON.stringify(source), ...columns(settings), ...at })
			.returning()
			.get();
	});
}

/** The account that fetches the repository, with the folders a deploy works in. */
export async function prepareHome(name: string, agent: AgentLike): Promise<BuildAccount> {
	const account = builderOf(name);
	await ensureBuildAccount(account, IMAGES_DIR, agent);
	const folders = ['releases', 'shared', 'shared/.ssh'].map((f) => `${account.home}/${f}`);
	for (const path of folders) {
		await agent.call('fs.mkdir', { path }).catch(() => undefined);
		await agent.call('fs.chown', {
			path,
			user: account.name,
			group: account.name,
			recursive: false
		});
	}
	await agent.call('fs.chmod', { path: folders[2], mode: 0o700, recursive: false });
	return account;
}

/** The volume of a kept folder: the same one for the same path, whatever else is on the list. */
export const volumeName = (path: string): string =>
	`data-${path
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '')
		.slice(0, 40)}-${createHash('sha256').update(path).digest('hex').slice(0, 6)}`;

/**
 * The compose file (JSON is YAML). The values go in as they are: a `$` would be read as a variable.
 * The service has the name of the stack: others reach it by that name on a network they share.
 * `made`: what the image was made from, so that a backup of the file can say it.
 */
export function composeOf(
	name: string,
	s: ImageSettings,
	image: string,
	made: Partial<Made> = {}
): string {
	const plain = (text: string): string => text.replaceAll('$', '$$$$');
	const env = { ...s.env, PORT: String(s.port) };
	const model = {
		[NOTES]: {
			commit: null,
			dockerfile: s.dockerfile,
			folder: s.folder,
			...made,
			port: s.port,
			healthPath: s.healthPath
		} satisfies BuildNotes,
		services: {
			[name]: {
				image,
				// made here: no registry has it
				pull_policy: 'never',
				restart: 'unless-stopped',
				environment: Object.fromEntries(Object.entries(env).map(([k, v]) => [k, plain(v)])),
				expose: [String(s.port)],
				...(s.memoryMb ? { mem_limit: `${s.memoryMb}m` } : {}),
				...(s.volumes.length ? { volumes: s.volumes.map((p) => `${volumeName(p)}:${p}`) } : {}),
				networks: ['default', ...s.networks]
			}
		},
		...(s.volumes.length
			? { volumes: Object.fromEntries(s.volumes.map((p) => [volumeName(p), {}])) }
			: {}),
		...(s.networks.length
			? { networks: Object.fromEntries(s.networks.map((n) => [n, { external: true }])) }
			: {})
	};
	return `${JSON.stringify(model, null, 2)}\n`;
}
/** What the file says about its image, where Compose does not look; it goes into the backup with it. */
const NOTES = 'x-atc';
const notesSchema = z.object({
	commit: z
		.string()
		.regex(/^[0-9a-f]{40,64}$/)
		.nullable()
		.catch(null),
	/** Where in the repository, and on which images: a file of before these were kept has neither. */
	dockerfile: sharedPath.optional().catch(undefined),
	folder: z
		.union([z.literal(''), sharedPath])
		.optional()
		.catch(undefined),
	bases: baseImages.optional().catch(undefined),
	/** The Dockerfile the panel made, for a repository without one. */
	written: z.string().max(20_000).optional().catch(undefined),
	port: z.number().int(),
	healthPath: z.string()
});
export type BuildNotes = z.infer<typeof notesSchema>;
export type Made = Pick<BuildNotes, 'commit' | 'dockerfile' | 'folder' | 'bases' | 'written'>;
/**
 * The file with another image in it, and what that one was made from; without `made` it is the image
 * the file named, under another name.
 */
export function withImage(name: string, compose: string, image: string, made?: Made): string {
	const model = JSON.parse(compose) as {
		[NOTES]?: object;
		services: Record<string, object>;
	};
	// what is not known of this one is not what was known of the other
	if (made) model[NOTES] = { ...model[NOTES], ...made, bases: made.bases, written: made.written };
	model.services[name] = { ...model.services[name], image };
	return `${JSON.stringify(model, null, 2)}\n`;
}
/** Null for a file of before these were written, and for one that is not ours. */
export function notesIn(compose: string): BuildNotes | null {
	try {
		const notes = (JSON.parse(compose) as Record<string, unknown>)[NOTES];
		return notesSchema.safeParse(notes).data ?? null;
	} catch {
		return null;
	}
}
/** The image a compose file of ours starts; null for one that is not. */
export function imageIn(name: string, compose: string): string | null {
	try {
		const { services } = JSON.parse(compose) as {
			services?: Record<string, { image?: unknown } | undefined>;
		};
		const image = services?.[name]?.image;
		return typeof image === 'string' ? image : null;
	} catch {
		return null;
	}
}
