// Compose stacks: a named directory under DATA_DIR/stacks with a compose.yaml the admin edits in the
// panel; `docker compose` runs through the agent as a job (up/down/pull/restart), the containers
// show up in the container list under the project label.
import { errMessage } from '#lib/shared/error-message.js';
import { needRoom } from '#lib/server/platform/room.js';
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
} from '#lib/server/docker/docker-fake.js';
import { followContainers } from '#lib/server/sites/container-sites.js';
import { resolvedImages } from '#lib/server/store/compose-import.js';
import { cancelJob, noStopFromHere, startJob, type Job } from '#lib/server/platform/jobs.js';
import { JOB_STOPPED } from '#lib/jobs.js';
import { setTimeout as sleep } from 'node:timers/promises';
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

/**
 * Writes the `.env` (when given) and the compose file. `createOnly`: a file that is there already
 * is somebody's and is not written over; the call ends with `conflict`. `wrote` gets every file
 * that was written.
 */
async function writeCompose(
	dir: string,
	yaml: string,
	env?: string,
	via: AgentLike = agent,
	createOnly = false,
	wrote: string[] = []
): Promise<void> {
	if (fake()) return;
	await via
		.call('fs.mkdir', { path: dir, mode: 0o750 }, { timeoutMs: 20_000 })
		.catch(() => undefined);
	const write = async (name: string, content: string, mode: number): Promise<void> => {
		const path = `${dir}/${name}`;
		await via.call(
			'fs.write',
			{ path, content, encoding: 'utf8', mode, createOnly },
			{ timeoutMs: 20_000 }
		);
		wrote.push(path);
	};
	if (env !== undefined) await write(STACK_ENV, env, 0o600);
	await write(STACK_FILE, yaml, 0o640);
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
 * afterwards. A file the agent refuses leaves nothing behind. The name is taken before anything is
 * written, and nothing that is there is written over: of two installs under one name sent at the
 * same moment, the second replaced the `.env` of the first with passwords of its own and then
 * failed, so the containers were made with passwords the panel never recorded (audit 2026-12-23).
 */
export async function createStack(
	name: string,
	yaml: string,
	env?: string,
	via: AgentLike = agent
): Promise<StackRow> {
	const db = getDb();
	if (db.select().from(stack).where(eq(stack.name, name)).get())
		throw new StackError('exists', `stack ${name} exists`);
	const dir = `${STACKS_DIR()}/${name}`;
	const now = new Date().toISOString();
	const row: StackRow = { name, dir, createdAt: now, updatedAt: now };
	// in the same turn as the look above: no other request comes between the two
	db.insert(stack).values(row).run();
	// a folder that was there before this call is somebody's: it is not removed with a refused file
	let made = false;
	const wrote: string[] = [];
	try {
		made =
			!fake() &&
			(await via.call('fs.stat', { path: dir }, { timeoutMs: 20_000 }).then(
				() => false,
				(e: unknown) => (e as { code?: string }).code === 'not_found'
			));
		await writeCompose(dir, yaml, env, via, true, wrote).catch((e: unknown) => {
			if ((e as { code?: string }).code === 'conflict')
				throw new StackError('exists', `stack ${name}: its folder has a compose file already`);
			throw e;
		});
		await validateCompose({ name, dir }, yaml, { via });
	} catch (e) {
		db.delete(stack).where(eq(stack.name, name)).run();
		// with or without an `.env`: the panel's own form gives none, and every refused stack left
		// its folder behind (audit 2026-12-23)
		await dropFiles(dir, made, wrote, via);
		throw e;
	}
	if (fake()) fakeCompose().set(name, yaml);
	madeFolders.add(dir);
	if (!made) madeFolders.delete(dir);
	return row;
}

/** The folders this panel made for a stack since it started: `dropStack` removes those whole. */
const madeFolders = new Set<string>();
async function dropFiles(
	dir: string,
	whole: boolean,
	files: string[],
	via: AgentLike
): Promise<void> {
	if (fake()) return;
	const paths = whole ? [dir] : files;
	if (paths.length)
		await via
			.call('fs.delete', { paths, recursive: whole }, { timeoutMs: 60_000 })
			.catch(() => undefined);
}

/**
 * Takes back a stack that was made and never started: its files and its record, without a job.
 * For a caller whose next step failed (the site of a store app, a job that could not start).
 */
export async function dropStack(row: StackRow, via: AgentLike = agent): Promise<void> {
	await dropFiles(
		row.dir,
		madeFolders.delete(row.dir),
		[`${row.dir}/${STACK_FILE}`, `${row.dir}/${STACK_ENV}`],
		via
	);
	if (fake()) fakeCompose().delete(row.name);
	getDb().delete(stack).where(eq(stack.name, row.name)).run();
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
				{ path: temps[0], content: yaml, encoding: 'utf8', mode: 0o640, createOnly: true },
				{ timeoutMs: 20_000 }
			);
			if (envFile && env !== undefined)
				await via.call(
					'fs.write',
					{ path: temps[1], content: env, encoding: 'utf8', mode: 0o600, createOnly: true },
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

/** The copies of the files an update of a store app replaced, beside them. */
export const PREVIOUS = '.previous';
export async function keepPrevious(
	row: StackRow,
	yaml: string,
	env: string,
	via: AgentLike = agent
): Promise<void> {
	if (fake()) return;
	for (const [name, content, mode] of [
		[STACK_FILE, yaml, 0o640],
		[STACK_ENV, env, 0o600]
	] as const)
		await via.call(
			'fs.write',
			{
				path: `${row.dir}/${name}${PREVIOUS}`,
				content,
				encoding: 'utf8',
				mode,
				createOnly: false
			},
			{ timeoutMs: 20_000 }
		);
}

/**
 * Judges a file a stack is about to get and brings and builds its images, while the stack runs on
 * with the file it has: what takes the time, and can be given up, is done before anything changes.
 */
export async function prepareStack(
	row: StackRow,
	yaml: string,
	env: string,
	emit: (line: string) => void,
	signal: AbortSignal,
	via: AgentLike = agent
): Promise<void> {
	if (fake()) return validateCompose(row, yaml);
	const mark = randomBytes(6).toString('hex');
	const file = `.compose-new-${mark}.yaml`;
	const envFile = `.env-new-${mark}`;
	const temps = [file, envFile].map((f) => `${row.dir}/${f}`);
	try {
		await via.call(
			'fs.write',
			{ path: temps[0], content: yaml, encoding: 'utf8', mode: 0o640, createOnly: true },
			{ timeoutMs: 20_000 }
		);
		await via.call(
			'fs.write',
			{ path: temps[1], content: env, encoding: 'utf8', mode: 0o600, createOnly: true },
			{ timeoutMs: 20_000 }
		);
		await validateCompose(row, yaml, { via, file, envFile });
		await needRoom(...(await dockerFolders(via)));
		for (const verb of ['pull', 'build'] as const) {
			emit(`docker compose -p ${row.name} ${verb}`);
			await via.call(
				'docker.compose',
				{ project: row.name, dir: row.dir, file, envFile, verb, removeVolumes: false },
				{ idleMs: STACK_IDLE_MS, signal, onEvent: (_event, data) => emit(lineOf(data)) }
			);
		}
	} finally {
		await via
			.call('fs.delete', { paths: temps, recursive: false }, { timeoutMs: 20_000 })
			.catch(() => undefined);
	}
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

/**
 * How long the panel waits for a word from a Compose command. The agent ends one that wrote nothing
 * for a quarter of an hour and says so; this is for an agent that does not answer at all.
 */
const STACK_IDLE_MS = 16 * 60_000;

/**
 * Runs one compose verb as a job whose lines are the compose output. The job can be stopped while
 * it waits in the line and while it brings and builds images; from the moment containers change it
 * cannot (audit 2026-12-23: a slow pull held its place for half an hour and nobody could end it).
 * `within`: the signal of the job this one is a step of; stopping that one stops this one.
 */
export function stackJob(
	row: StackRow,
	verb: StackVerb,
	removeVolumes = false,
	via: AgentLike = agent,
	within?: AbortSignal
): Job {
	const job = startJob(
		`${STACK_JOB}:${row.name}`,
		(emit, signal) =>
			runStack(row, verb, removeVolumes, emit, via, signal, within).finally(followContainers),
		{ exclusive: true, cancellable: true }
	);
	within?.addEventListener('abort', () => cancelJob(job.id), { once: true });
	return job;
}

async function runStack(
	row: StackRow,
	verb: StackVerb,
	removeVolumes: boolean,
	emit: (line: string) => void,
	via: AgentLike,
	signal: AbortSignal,
	within?: AbortSignal
): Promise<{ ok: true }> {
	const noStop = (): void => {
		noStopFromHere(signal);
		if (within) noStopFromHere(within);
	};
	const compose = async (
		step: 'pull' | 'build' | 'up' | 'down' | 'restart',
		more: { missing?: boolean } = {}
	): Promise<void> => {
		emit(`docker compose -p ${row.name} ${step}${removeVolumes ? ' -v' : ''}`);
		await via.call(
			'docker.compose',
			{ project: row.name, dir: row.dir, file: STACK_FILE, verb: step, removeVolumes, ...more },
			{ idleMs: STACK_IDLE_MS, signal, onEvent: (_event, data) => emit(lineOf(data)) }
		);
	};
	const starts = verb === 'update' || verb === 'up';
	if (fake() || !starts) noStop();
	if (fake()) {
		// the same steps the real run writes down
		for (const step of starts ? ['pull', 'build', 'up'] : [verb])
			emit(`docker compose -p ${row.name} ${step}${removeVolumes ? ' -v' : ''}`);
		fakeStack(row.name, verb, emit, removeVolumes);
		return { ok: true };
	}
	if (!starts) {
		await compose(verb);
		return { ok: true };
	}
	await needRoom(...(await dockerFolders(via)));
	// The images first, as steps of their own: they take the time, they can be given up, and a start
	// that had to bring them was cut half way with some services new and some old. An update brings
	// every image again; a start only those that are not here.
	await compose('pull', { missing: verb === 'up' });
	await compose('build');
	if (signal.aborted) throw new Error(JOB_STOPPED);
	noStop();
	// new images only take effect once the containers are recreated; `up` touches just the changed ones
	await compose('up');
	await watchServices(row, emit, via);
	return { ok: true };
}

/** How long the services are watched after a start, and how long a health check may take to settle. */
export const stackWatch = { ms: 10_000, healthMs: 120_000, everyMs: 1000 };

type ServiceState = NonNullable<
	Awaited<ReturnType<typeof agent.call<'docker.compose'>>>['services']
>[number];
/** Why a container of a stack did not come up; null: it runs, or has done its work. */
export function serviceFailure(now: ServiceState, restartsAtFirst: number): string | null {
	const { service } = now;
	if (now.state === 'restarting' || now.restarts > restartsAtFirst)
		return m.stacks_error_service_restarts({ service });
	if ((now.state === 'exited' || now.state === 'dead') && now.exitCode !== 0)
		return m.stacks_error_service_exit({ service, code: now.exitCode });
	if (now.health === 'unhealthy') return m.stacks_error_service_unhealthy({ service });
	return null;
}

/**
 * `up -d` ends when the containers are started, not when their programs run: a new version that
 * ends a moment later left the job "done", the update recorded and the way back unused (audit
 * 2026-12-23). The services are watched for a while: one that is started over and over, ends with
 * an error or is found unhealthy fails the job. One that ends with success has done its work.
 */
async function watchServices(
	row: StackRow,
	emit: (line: string) => void,
	via: AgentLike
): Promise<void> {
	const first = new Map<string, number>();
	const began = Date.now();
	for (;;) {
		const services = await via
			.call(
				'docker.compose',
				{ project: row.name, dir: row.dir, file: STACK_FILE, verb: 'ps', removeVolumes: false },
				{ timeoutMs: 60_000 }
			)
			.then(
				(r) => r.services ?? null,
				(e: unknown) => {
					emit(`-- the state of the services could not be read: ${errMessage(e)}`);
					return null;
				}
			);
		// nothing to watch: no container, or nothing known about them
		if (services === null || services.length === 0) return;
		for (const s of services) {
			if (!first.has(s.name)) first.set(s.name, s.restarts);
			const why = serviceFailure(s, first.get(s.name) ?? s.restarts);
			if (!why) continue;
			const { lines } = await via
				.call('docker.logs', { id: s.name, tail: 20 }, { timeoutMs: 20_000 })
				.catch(() => ({ lines: [] }));
			for (const l of lines) emit(l.line);
			throw new Error(why);
		}
		const waited = Date.now() - began;
		const settling = services.filter((s) => s.state === 'running' && s.health === 'starting');
		if (waited >= stackWatch.ms && (settling.length === 0 || waited >= stackWatch.healthMs)) {
			for (const s of settling)
				emit(`-- ${s.service}: its health check has not said yet whether it is well`);
			return;
		}
		await sleep(stackWatch.everyMs);
	}
}

function fakeStack(
	name: string,
	verb: StackVerb,
	emit: (line: string) => void,
	removeVolumes = false
): void {
	const services = composeServices(fakeCompose().get(name) ?? '');
	if (verb === 'down') fakeComposeDown(name, removeVolumes);
	if (verb === 'restart') fakeComposeDown(name);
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
		async (emit, signal) => {
			// given up while it waited in the line, or not at all
			noStopFromHere(signal);
			emit(`docker compose -p ${row.name} down${removeVolumes ? ' -v' : ''}`);
			if (fake()) {
				fakeComposeDown(row.name, removeVolumes);
				fakeCompose().delete(row.name);
			} else {
				await via
					.call(
						'docker.compose',
						{ project: row.name, dir: row.dir, file: STACK_FILE, verb: 'down', removeVolumes },
						{ timeoutMs: 30 * 60_000, onEvent: (_event, data) => emit(lineOf(data)) }
					)
					.catch((e: unknown) => {
						const why = errMessage(e);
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
		{ exclusive: true, cancellable: true }
	);
}
