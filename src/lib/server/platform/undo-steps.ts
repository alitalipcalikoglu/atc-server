// What a step that takes a restore back does, as data: a restore cut short by the panel's end is
// taken back at the next start from these, and a failed one in the same process runs the same
// steps. One schema for the journal setting and the code that writes it.
import { z } from 'zod';

const row = z.record(z.string(), z.unknown());
const hashes = z.record(z.string(), z.string());
const base = { label: z.string(), done: z.boolean().optional() };

export const journalStep = z.discriminatedUnion('op', [
	z.object({
		...base,
		op: z.literal('rename'),
		from: z.string(),
		to: z.string(),
		/** The folders on the way are themselves: a link put there since is refused. */
		real: z.literal(true).optional()
	}),
	z.object({
		...base,
		op: z.literal('remove'),
		path: z.string(),
		/** `dev:ino` of what the restore put there: anything else at the path is left alone. */
		id: z.string().optional(),
		/** Paths of data kept nowhere else: while one of them is there, nothing is removed. */
		keepWhile: z.array(z.string()).optional(),
		real: z.literal(true).optional()
	}),
	z.object({
		...base,
		op: z.literal('row'),
		table: z.enum(['site', 'app', 'database']),
		id: z.string(),
		before: row.nullable(),
		/** A hash per column of what the restore wrote: a column changed since keeps its value. */
		wrote: hashes.nullable().optional()
	}),
	z.object({ ...base, op: z.literal('caddy') }),
	/**
	 * The records and settings of a part of the panel the restore wrote, as they were: `before` null
	 * for one it added. Only those: a record another admin added meanwhile stays.
	 */
	z.object({
		...base,
		op: z.literal('panel'),
		part: z.string(),
		rows: z
			.array(
				z.object({
					table: z.number().int().min(0),
					key: z.string(),
					before: row.nullable(),
					wrote: hashes.nullable().optional()
				})
			)
			.optional(),
		changed: z
			.array(
				z.object({ key: z.string(), before: row.nullable(), wrote: hashes.nullable().optional() })
			)
			.optional(),
		/** Written before 1.46.0: the whole part as it was. */
		tables: z.array(z.array(row)).optional(),
		settings: z.array(row).optional()
	}),
	/** A record the restore added. */
	z.object({
		...base,
		op: z.literal('delete'),
		table: z.enum(['stack', 'storeInstall', 'storeTemplate', 'imageApp', 'deployHook']),
		key: z.string()
	}),
	/** A database's container made again from its record (after the record is the old one). */
	z.object({ ...base, op: z.literal('db-provision'), id: z.string() }),
	/** A database's container that was set aside under `aside` while the restore runs. */
	z.object({
		...base,
		op: z.literal('db-back'),
		id: z.string(),
		name: z.string(),
		aside: z.string()
	}),
	/** A container the restore made, with the volume made for it. */
	z.object({
		...base,
		op: z.literal('container-remove'),
		name: z.string(),
		volume: z.string().optional()
	}),
	/** The containers of a stack the restore started. */
	z.object({ ...base, op: z.literal('compose-down'), project: z.string(), dir: z.string() }),
	/** Running containers that use a folder the restore replaces: started again on the one there. */
	z.object({ ...base, op: z.literal('containers-restart'), names: z.array(z.string()) }),
	/** The processes of an app the restore started. */
	z.object({ ...base, op: z.literal('pm2-remove'), app: z.string() }),
	/** The release records of an app or site, set aside under `aside` while the restore runs. */
	z.object({
		...base,
		op: z.literal('deploys'),
		kind: z.enum(['app', 'site']),
		id: z.string(),
		aside: z.string()
	}),
	/** An app started again on the release it ran before the restore. */
	z.object({
		...base,
		op: z.literal('app-start'),
		app: z.string(),
		release: z.string(),
		/** It did not run when the restore began: it is left stopped. */
		stopped: z.boolean().optional()
	}),
	/**
	 * The containers of a stack or a container as they were: the new volumes go, the old ones come
	 * back from where they were set aside (`aside`, named before anything moved), and the old
	 * containers are made and started again.
	 */
	z.object({
		...base,
		op: z.literal('docker-back'),
		name: z.string(),
		volumes: z.array(z.string()),
		before: z.record(z.string(), z.string()),
		aside: z.record(z.string(), z.string()),
		/** The ones that carried the label of the stack, made again with it (since 1.68.14). */
		labelled: z.array(z.string()).optional(),
		old: z
			.discriminatedUnion('kind', [
				z.object({
					kind: z.literal('stack'),
					name: z.string(),
					dir: z.string(),
					/** The image each service ran, by digest (or id when built here), since 1.48.0. */
					images: z.record(z.string(), z.string()).optional(),
					/** The services that were running (1.51.0 only; before, all were started again). */
					running: z.array(z.string()).optional(),
					/** The containers that were running, by name (each replica its own), since 1.52.0. */
					runningContainers: z.array(z.string()).optional()
				}),
				z.object({
					kind: z.literal('container'),
					name: z.string(),
					spec: row,
					/** The image it ran, by id: made again with that one when it is still here. */
					imageId: z.string().optional(),
					/** The same image by digest (`repo@sha256:…`): brought from the registry when gone. */
					imageRef: z.string().optional(),
					/** Its variables, encrypted with the panel's key (`spec.env` is empty then). */
					envEnc: z.string().optional(),
					/** Whether it was running (since 1.51.0; before, it was started again). */
					running: z.boolean().optional()
				})
			])
			.nullable()
	}),
	/** Written before 1.46.0 for what could not be taken back as data: named to the admin. */
	z.object({ ...base, op: z.literal('note') })
]);
export type JournalStep = z.infer<typeof journalStep>;
/** A step without the journal's own fields. */
export type UndoStep = JournalStep extends infer S
	? S extends JournalStep
		? Omit<S, 'label' | 'done'>
		: never
	: never;
