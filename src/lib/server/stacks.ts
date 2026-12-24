// Compose stacks: a named directory under DATA_DIR/stacks with a compose.yaml the admin edits in the
// panel; `docker compose` runs through the agent as a job (up/down/pull/restart), the containers
// show up in the container list under the project label.
import { needRoom } from '#lib/server/room.js';
import { randomBytes } from 'node:crypto';
import { fake } from '#lib/server/fake.js';
import { eq } from 'drizzle-orm';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { config } from '#lib/server/config.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { stack } from '#lib/server/db/schema.js';
import {
	fakeCompose,
	fakeComposeDown,
	fakeComposeUp,
	fakeImagesCurrent
} from '#lib/server/docker.js';
import { followContainers } from '#lib/server/container-sites.js';
import { resolvedImages } from '#lib/server/store/compose-import.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import * as m from '#lib/paraglide/messages.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';

export const STACKS_DIR = () => `${config.DATA_DIR}/stacks`;
/** The agent streams compose output as `{ line }` events; anything else is shown as text. */
const lineOf = (data: unknown): string =>
	typeof data === 'object' && data !== null && 'line' in data ? String(data.line) : String(data);

export const STACK_FILE = 'compose.yaml';
/** Values the compose file reads (store installs); only root reads it. */
export const STACK_ENV = '.env';
export const STACK_JOB = 'docker.stack';
export const MAX_COMPOSE_BYTES = 256 * 1024;
export type StackVerb = 'up' | 'down' | 'update' | 'restart';
export type StackRow = typeof stack.$inferSelect;

export class StackError extends Error {
	constructor(
		public readonly code: 'invalid' | 'exists' | 'not_found' | 'forbidden',
		message: string
	) {
		super(message);
	}
}

export function listStacks(db: Db = getDb()): StackRow[] {
	return db.select().from(stack).orderBy(stack.name).all();
}

export function getStack(name: string): StackRow {
	const row = getDb().select().from(stack).where(eq(stack.name, name)).get();
	if (!row) throw new StackError('not_found', `stack ${name} not found`);
	return row;
}

/** Top-level service names of a compose file; a text scan good enough for summaries and the fake. */
export function composeServices(yaml: string): string[] {
	const out: string[] = [];
	let inServices = false;
	for (const raw of yaml.split('\n')) {
		const line = raw.replace(/\t/g, '  ');
		if (/^services:\s*$/.test(line)) {
			inServices = true;
			continue;
		}
		if (/^\S/.test(line) && line.trim() !== '') inServices = false;
		const m = inServices ? /^ {2}([A-Za-z0-9][A-Za-z0-9_.-]*):\s*$/.exec(line) : null;
		if (m) out.push(m[1]);
	}
	return out;
}

/** The containers of each stack, by project name, from one container list. */
export function groupByProject(containers: DockerContainer[]): Map<string, DockerContainer[]> {
	const out = new Map<string, DockerContainer[]>();
	for (const c of containers) {
		if (!c.composeProject) continue;
		const list = out.get(c.composeProject) ?? [];
		list.push(c);
		out.set(c.composeProject, list);
	}
	return out;
}

export async function readCompose(row: StackRow): Promise<string> {
	if (fake()) return fakeCompose().get(row.name) ?? '';
	const r = await agent.call(
		'fs.read',
		{ path: `${row.dir}/${STACK_FILE}`, maxBytes: MAX_COMPOSE_BYTES },
		{ timeoutMs: 20_000 }
	);
	return r.content;
}

async function writeCompose(
	dir: string,
	yaml: string,
	env?: string,
	via: AgentLike = agent
): Promise<void> {
	if (fake()) return;
	await via
		.call('fs.mkdir', { path: dir, mode: 0o750 }, { timeoutMs: 20_000 })
		.catch(() => undefined);
	if (env !== undefined)
		await via.call(
			'fs.write',
			{
				path: `${dir}/${STACK_ENV}`,
				content: env,
				encoding: 'utf8',
				mode: 0o600,
				createOnly: false
			},
			{ timeoutMs: 20_000 }
		);
	await via.call(
		'fs.write',
		{
			path: `${dir}/${STACK_FILE}`,
			content: yaml,
			encoding: 'utf8',
			mode: 0o640,
			createOnly: false
		},
		{ timeoutMs: 20_000 }
	);
}

/** `docker compose config`: the agent rejects root-equivalent settings; the message names them. */
/** The image of each service of a stack's file as compose resolves it (null in the fake mode). */
export async function stackImages(
	row: Pick<StackRow, 'name' | 'dir'>
): Promise<Record<string, string | null> | null> {
	if (fake()) return null;
	const r = await agent.call(
		'docker.compose',
		{ project: row.name, dir: row.dir, file: STACK_FILE, verb: 'config', removeVolumes: false },
		{ timeoutMs: 60_000 }
	);
	return resolvedImages(r.output);
}

export async function validateCompose(
	row: Pick<StackRow, 'name' | 'dir'>,
	yaml: string,
	/** `file`, `envFile`: the files in the folder to judge, when not the ones in use. */
	opts: { via?: AgentLike; file?: string; envFile?: string } = {}
): Promise<void> {
	if (composeServices(yaml).length === 0)
		throw new StackError('invalid', 'the file defines no services');
	if (fake()) {
		if (/privileged:\s*true/.test(yaml))
			throw new StackError('forbidden', 'compose file not allowed: privileged');
		return;
	}
	try {
		await (opts.via ?? agent).call(
			'docker.compose',
			{
				project: row.name,
				dir: row.dir,
				file: opts.file ?? STACK_FILE,
				verb: 'config',
				removeVolumes: false,
				...(opts.envFile ? { envFile: opts.envFile } : {})
			},
			{ timeoutMs: 60_000 }
		);
	} catch (e) {
		const err = e as { code?: string; message?: string };
		throw new StackError(
			err.code === 'forbidden' ? 'forbidden' : 'invalid',
			err.message ?? 'compose file rejected'
		);
	}
}

/**
 * Creates the directory and file (and the `.env` when given); the caller starts `up` as a job
 * afterwards. A file the agent refuses leaves no directory behind.
 */
export async function createStack(
	name: string,
	yaml: string,
	env?: string,
	via: AgentLike = agent
): Promise<StackRow> {
	if (getDb().select().from(stack).where(eq(stack.name, name)).get())
		throw new StackError('exists', `stack ${name} exists`);
	const dir = `${STACKS_DIR()}/${name}`;
	// a folder that was there before this call is somebody's: it is not removed with a refused file
	const made =
		!fake() &&
		(await via.call('fs.stat', { path: dir }, { timeoutMs: 20_000 }).then(
			() => false,
			(e: unknown) => (e as { code?: string }).code === 'not_found'
		));
	try {
		await writeCompose(dir, yaml, env, via);
		await validateCompose({ name, dir }, yaml, { via });
	} catch (e) {
		// with or without an `.env`: the panel's own form gives none, and every refused stack left
		// its folder behind (audit 2026-12-23)
		if (made)
			await via
				.call('fs.delete', { paths: [dir], recursive: true }, { timeoutMs: 60_000 })
				.catch(() => undefined);
		throw e;
	}
	if (fake()) fakeCompose().set(name, yaml);
	const now = new Date().toISOString();
	const row: StackRow = { name, dir, createdAt: now, updatedAt: now };
	getDb().insert(stack).values(row).run();
	return row;
}

/** Rewrites the file (and the `.env` when given) after validating it; the caller starts `up`. */
export async function updateStack(
	row: StackRow,
	yaml: string,
	env?: string,
	via: AgentLike = agent
): Promise<void> {
	if (fake()) {
		await validateCompose(row, yaml);
		fakeCompose().set(row.name, yaml);
	} else {
		// validate against a temp copy so a broken edit never replaces the running file
		// a name of its own: a file of the user's is never written over
		const mark = randomBytes(6).toString('hex');
		const file = `.compose-new-${mark}.yaml`;
		// The new file is judged with the new values, not with those of the `.env` in use: a file
		// that needs a variable the update brings was refused, and one that only passed with the old
		// values replaced the running file (audit 2026-12-23).
		const envFile = env === undefined ? undefined : `.env-new-${mark}`;
		const temps = [file, ...(envFile ? [envFile] : [])].map((f) => `${row.dir}/${f}`);
		try {
			await via.call(
				'fs.write',
				{ path: temps[0]!, content: yaml, encoding: 'utf8', mode: 0o640, createOnly: true },
				{ timeoutMs: 20_000 }
			);
			if (envFile && env !== undefined)
				await via.call(
					'fs.write',
					{ path: temps[1]!, content: env, encoding: 'utf8', mode: 0o600, createOnly: true },
					{ timeoutMs: 20_000 }
				);
			await validateCompose(row, yaml, { via, file, envFile });
		} finally {
			await via
				.call('fs.delete', { paths: temps, recursive: false }, { timeoutMs: 20_000 })
				.catch(() => undefined);
		}
		await writeCompose(row.dir, yaml, env, via);
	}
	getDb()
		.update(stack)
		.set({ updatedAt: new Date().toISOString() })
		.where(eq(stack.name, row.name))
		.run();
}

/**
 * The folders images and containers fill. Docker's own is asked from Docker: with `data-root` on
 * another disk the room was looked for on the wrong one, so a stack was refused for a full system
 * disk it does not write to, or started without a word on a full data disk (audit 2026-12-23).
 */
export async function dockerFolders(via: AgentLike = agent): Promise<string[]> {
	const root = await via.call('docker.status', {}, { timeoutMs: 20_000 }).then(
		(s) => s.dataRoot,
		() => undefined
	);
	return [root ?? '/var/lib/docker', '/var/lib/containerd'];
}

/** Runs one compose verb as a job whose lines are the compose output. */
export function stackJob(
	row: StackRow,
	verb: StackVerb,
	removeVolumes = false,
	via: AgentLike = agent
): Job {
	return startJob(
		`${STACK_JOB}:${row.name}`,
		(emit) => runStack(row, verb, removeVolumes, emit, via).finally(followContainers),
		{ exclusive: true }
	);
}

async function runStack(
	row: StackRow,
	verb: StackVerb,
	removeVolumes: boolean,
	emit: (line: string) => void,
	via: AgentLike
): Promise<{ ok: true }> {
	// new images only take effect once the containers are recreated; `up` touches just the changed ones
	const steps = verb === 'update' ? (['pull', 'up'] as const) : ([verb] as const);
	// `up` brings and builds images too
	if ((verb === 'update' || verb === 'up') && !fake())
		await needRoom(...(await dockerFolders(via)));
	for (const step of steps) {
		emit(`docker compose -p ${row.name} ${step}${removeVolumes ? ' -v' : ''}`);
		if (!fake())
			await via.call(
				'docker.compose',
				{ project: row.name, dir: row.dir, file: STACK_FILE, verb: step, removeVolumes },
				{ timeoutMs: 30 * 60_000, onEvent: (_event, data) => emit(lineOf(data)) }
			);
	}
	if (fake()) fakeStack(row.name, verb, emit);
	return { ok: true };
}

function fakeStack(name: string, verb: StackVerb, emit: (line: string) => void): void {
	const services = composeServices(fakeCompose().get(name) ?? '');
	if (verb === 'down' || verb === 'restart') fakeComposeDown(name);
	if (verb === 'up' || verb === 'restart') fakeComposeUp(name, services);
	if (verb === 'update') fakeImagesCurrent(name);
	const done = { up: 'Started', restart: 'Started', down: 'Removed', update: 'Pulled' }[verb];
	for (const s of services) emit(`Container ${name}-${s}-1 ${done}`);
}

/**
 * `down` (optionally with volumes), then the directory and the row go. When `down` fails the stack
 * stays in the list, or its containers would run on with nothing to manage them by; `forget` gives
 * it up all the same. `removed` runs once the containers are gone, before the record is.
 */
export function deleteStack(
	row: StackRow,
	removeVolumes: boolean,
	opts: { forget?: boolean; via?: AgentLike; removed?: () => void | Promise<void> } = {}
): Job {
	const via = opts.via ?? agent;
	return startJob(
		`${STACK_JOB}:${row.name}`,
		async (emit) => {
			emit(`docker compose -p ${row.name} down${removeVolumes ? ' -v' : ''}`);
			if (fake()) {
				fakeComposeDown(row.name);
				fakeCompose().delete(row.name);
			} else {
				await via
					.call(
						'docker.compose',
						{ project: row.name, dir: row.dir, file: STACK_FILE, verb: 'down', removeVolumes },
						{ timeoutMs: 30 * 60_000, onEvent: (_event, data) => emit(lineOf(data)) }
					)
					.catch((e: unknown) => {
						const why = e instanceof Error ? e.message : String(e);
						emit(`down failed: ${why}`);
						if (!opts.forget) throw new Error(m.stacks_error_down({ why }));
					});
				await via.call('fs.delete', { paths: [row.dir], recursive: true }, { timeoutMs: 60_000 });
			}
			await opts.removed?.();
			getDb().delete(stack).where(eq(stack.name, row.name)).run();
			emit(`Removed ${row.name}`);
			await followContainers();
			return { ok: true };
		},
		{ exclusive: true }
	);
}
