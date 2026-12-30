// Compose stacks: a named directory under DATA_DIR/stacks with a compose.yaml the admin edits in the
// panel; `docker compose` runs through the agent as a job (up/down/pull/restart), the containers
// show up in the container list under the project label.
import { parseCompose } from '#lib/shared/compose-raw.js';
import { errMessage } from '#lib/shared/error-message.js';
import { needRoom } from '#lib/server/platform/room.js';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { config } from '#lib/server/config.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { imageApp, stack } from '#lib/server/db/schema.js';
import { followContainers } from '#lib/server/sites/container-sites.js';
import { resolvedImages } from '#lib/server/store/compose-import.js';
import {
	cancelJob,
	JobConflictError,
	noStopFromHere,
	runningJob,
	startJob,
	type Job
} from '#lib/server/platform/jobs.js';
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

/** The names of the services of a compose file, however it is written (JSON is YAML too); null: it cannot be read. */
export function readServices(yaml: string): string[] | null {
	const { docs, error } = parseCompose(yaml);
	if (error !== null) return null;
	const services = docs.flatMap((d) => {
		const own = typeof d === 'object' && d !== null && 'services' in d ? d.services : null;
		return typeof own === 'object' && own !== null && !Array.isArray(own) ? Object.keys(own) : [];
	});
	return [...new Set(services)];
}
export const composeServices = (yaml: string): string[] => readServices(yaml) ?? [];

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

export async function readCompose(row: StackRow, via: AgentLike = agent): Promise<string> {
	const r = await via.call(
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
export async function writeCompose(
	dir: string,
	yaml: string,
	env?: string,
	via: AgentLike = agent,
	createOnly = false,
	wrote: string[] = []
): Promise<void> {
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

/** The file of a stack as compose resolves it, in JSON. */
export async function resolvedCompose(row: Pick<StackRow, 'name' | 'dir'>): Promise<string> {
	const r = await agent.call(
		'docker.compose',
		{ project: row.name, dir: row.dir, file: STACK_FILE, verb: 'config', removeVolumes: false },
		{ timeoutMs: 60_000 }
	);
	return r.output;
}
/** The image of each service of a stack's file as compose resolves it. */
export const stackImages = async (
	row: Pick<StackRow, 'name' | 'dir'>
): Promise<Record<string, string | null>> => resolvedImages(await resolvedCompose(row));

/** `docker compose config`: the agent rejects root-equivalent settings; the message names them. */
export async function validateCompose(
	row: Pick<StackRow, 'name' | 'dir'>,
	yaml: string,
	/** `file`, `envFile`: the files in the folder to judge, when not the ones in use. */
	opts: { via?: AgentLike; file?: string; envFile?: string } = {}
): Promise<void> {
	// a file with a mistake in it goes on to Compose, which names the line
	if (readServices(yaml)?.length === 0)
		throw new StackError('invalid', m.docker_stack_no_services());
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
 * failed, so the containers were made with passwords the panel never recorded.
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
		made = await via.call('fs.stat', { path: dir }, { timeoutMs: 20_000 }).then(
			() => false,
			(e: unknown) => (e as { code?: string }).code === 'not_found'
		);
		await writeCompose(dir, yaml, env, via, true, wrote).catch((e: unknown) => {
			if ((e as { code?: string }).code === 'conflict')
				throw new StackError('exists', `stack ${name}: its folder has a compose file already`);
			throw e;
		});
		await validateCompose({ name, dir }, yaml, { via });
	} catch (e) {
		db.delete(stack).where(eq(stack.name, name)).run();
		// with or without an `.env`: the panel's own form gives none, and every refused stack left
		// its folder behind
		await dropFiles(dir, made, wrote, via);
		throw e;
	}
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
	getDb().delete(stack).where(eq(stack.name, row.name)).run();
}

/**
 * Runs `work` with the new files beside those in use, once Compose accepted them, and removes them
 * whatever happens: the values of an `.env` may be passwords. Their names are their own, so a file
 * of the user's is never written over. The new file is judged with the new values, not with those
 * of the `.env` in use: a file that needs a variable the update brings was refused, and one that
 * only passed with the old values replaced the running file.
 */
async function withNewFiles(
	row: StackRow,
	yaml: string,
	env: string | undefined,
	via: AgentLike,
	work: (names: { file: string; envFile?: string }) => Promise<void>
): Promise<void> {
	const mark = randomBytes(6).toString('hex');
	const file = `.compose-new-${mark}.yaml`;
	const envFile = env === undefined ? undefined : `.env-new-${mark}`;
	const write = (name: string, content: string, mode: number) =>
		via.call(
			'fs.write',
			{ path: `${row.dir}/${name}`, content, encoding: 'utf8', mode, createOnly: true },
			{ timeoutMs: 20_000 }
		);
	const paths = [file, ...(envFile ? [envFile] : [])].map((f) => `${row.dir}/${f}`);
	try {
		await write(file, yaml, 0o640);
		if (envFile && env !== undefined) await write(envFile, env, 0o600);
		await validateCompose(row, yaml, { via, file, envFile });
		await work({ file, envFile });
	} finally {
		await via
			.call('fs.delete', { paths, recursive: false }, { timeoutMs: 20_000 })
			.catch(() => undefined);
	}
}

/** Rewrites the file (and the `.env` when given) after validating it; the caller starts `up`. */
export async function updateStack(
	row: StackRow,
	yaml: string,
	env?: string,
	via: AgentLike = agent
): Promise<void> {
	// validate against a temp copy so a broken edit never replaces the running file
	await withNewFiles(row, yaml, env, via, () => Promise.resolve());
	await writeCompose(row.dir, yaml, env, via);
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
	await withNewFiles(row, yaml, env, via, async ({ file, envFile }) => {
		await needRoom(...(await dockerFolders(via)));
		for (const verb of ['pull', 'build'] as const) {
			emit(`docker compose -p ${row.name} ${verb}`);
			await via.call(
				'docker.compose',
				{ project: row.name, dir: row.dir, file, envFile, verb, removeVolumes: false },
				{ idleMs: STACK_IDLE_MS, signal, onEvent: (_event, data) => emit(lineOf(data)) }
			);
		}
	});
}

/**
 * The folders images and containers fill. Docker's own is asked from Docker: with `data-root` on
 * another disk the room was looked for on the wrong one, so a stack was refused for a full system
 * disk it does not write to, or started without a word on a full data disk.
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
 * cannot (before: a slow pull held its place for half an hour and nobody could end it).
 * `within`: the signal of the job this one is a step of; stopping that one stops this one.
 */
export function stackJob(
	row: StackRow,
	verb: StackVerb,
	removeVolumes = false,
	via: AgentLike = agent,
	within?: AbortSignal
): Job {
	needNoDeploy(row.name);
	const job = startJob(
		`${STACK_JOB}:${row.name}`,
		(emit, signal) =>
			runStack(row, verb, removeVolumes, emit, via, signal, within).finally(followContainers),
		{ exclusive: true, cancellable: true }
	);
	within?.addEventListener('abort', () => cancelJob(job.id), { once: true });
	return job;
}

/**
 * What images/ adds for the stacks whose image is made here: it brings a missing image before a
 * start, and removes what is its own with the stack. It loads this file, not the other way round.
 */
export const stackHooks: {
	beforeUp: (
		row: StackRow,
		emit: (line: string) => void,
		via: AgentLike,
		signal: AbortSignal
	) => Promise<void>;
	/**
	 * Before a restore stops anything: the image the compose file of the backup names is here. The
	 * file to start instead when another image had to stand in for it.
	 */
	beforeRestore: (
		app: typeof imageApp.$inferSelect,
		compose: string,
		emit: (line: string) => void,
		via: AgentLike,
		o: {
			/** The newest commit may stand in for one that cannot be had. */
			newer: boolean;
			/** What the image was that ran when the backup was made; null when it does not say. */
			content: string | null;
		}
	) => Promise<string | null>;
	removed: (name: string, emit: (line: string) => void, via: AgentLike) => Promise<void>;
} = {
	beforeUp: () => Promise.resolve(),
	beforeRestore: () => Promise.resolve(null),
	removed: () => Promise.resolve()
};

/** Whether the panel writes the compose file of a stack from the settings of its app. */
export const isBuilt = (name: string, db: Db = getDb()): boolean =>
	db.select({ s: imageApp.stack }).from(imageApp).where(eq(imageApp.stack, name)).get() !==
	undefined;

/** Starts the services with images that are here, and watches them; a step of another job. */
export async function startServices(
	row: StackRow,
	emit: (line: string) => void,
	via: AgentLike = agent
): Promise<void> {
	emit(`docker compose -p ${row.name} up`);
	await via.call(
		'docker.compose',
		{ project: row.name, dir: row.dir, file: STACK_FILE, verb: 'up', removeVolumes: false },
		{ idleMs: STACK_IDLE_MS, onEvent: (_event, data) => emit(lineOf(data)) }
	);
	await watchServices(row, emit, via);
}

/** Throws while the stack is being deployed: its containers are not touched by hand meanwhile. */
function needNoDeploy(name: string): void {
	const kind = `deploy:stack:${name}`;
	const running = runningJob(kind);
	if (running) throw new JobConflictError(kind, running.id);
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
	if (!starts) noStop();
	if (!starts) {
		await compose(verb);
		return { ok: true };
	}
	await needRoom(...(await dockerFolders(via)));
	// The images first, as steps of their own: they take the time, they can be given up, and a start
	// that had to bring them was cut half way with some services new and some old. An update brings
	// every image again; a start only those that are not here.
	await stackHooks.beforeUp(row, emit, via, signal);
	await compose('pull', { missing: verb === 'up' });
	await compose('build');
	if (signal.aborted) throw new Error(JOB_STOPPED);
	noStop();
	// new images only take effect once the containers are recreated; `up` touches just the changed ones
	await compose('up');
	await watchServices(row, emit, via);
	return { ok: true };
}

/**
 * How long the services must stay up after a start, how long one that ends and is started again may
 * take to get there, and how long a health check may take to settle.
 */
export const stackWatch = {
	ms: 10_000,
	againMs: 45_000,
	healthMs: 120_000,
	/** How long the state of the services may stay unreadable. */
	blindMs: 60_000,
	everyMs: 1000
};

type ServiceState = NonNullable<
	Awaited<ReturnType<typeof agent.call<'docker.compose'>>>['services']
>[number];
/** Why a container of a stack did not come up; null: it runs, is started again, or has done its work. */
export function serviceFailure(now: ServiceState): string | null {
	const { service } = now;
	if ((now.state === 'exited' || now.state === 'dead') && now.exitCode !== 0)
		return m.stacks_error_service_exit({ service, code: now.exitCode });
	if (now.health === 'unhealthy') return m.stacks_error_service_unhealthy({ service });
	return null;
}

/**
 * `up -d` ends when the containers are started, not when their programs run: a new version that
 * ends a moment later left the job "done", the update recorded and the way back unused.
 * The services are watched for a while: one that ends with an error, is found unhealthy or does not
 * stay up fails the job. One that ends with success has done its work. Ending a few times is no
 * failure yet: some programs do after each step of changing their data for a new version, or while
 * their database is not up, and run from then on.
 */
async function watchServices(
	row: StackRow,
	emit: (line: string) => void,
	via: AgentLike
): Promise<void> {
	const restarts = new Map<string, number>();
	const began = Date.now();
	/** Since when every service is up without a new start, and when one was first started again. */
	let steady = began;
	let again: number | null = null;
	let blind: { since: number; why: string } | null = null;
	for (;;) {
		const services = await via
			.call(
				'docker.compose',
				{ project: row.name, dir: row.dir, file: STACK_FILE, verb: 'ps', removeVolumes: false },
				{ timeoutMs: 60_000 }
			)
			.then(
				(r) => r.services,
				(e: unknown) => ({ error: errMessage(e) })
			);
		const now = Date.now();
		// (an answer without a list: only from a test's stand-in)
		if (!services) return;
		if (!Array.isArray(services)) {
			const why = services.error;
			if (!blind) emit(`-- the state of the services could not be read, asked again: ${why}`);
			blind ??= { since: now, why };
			// not known is not "they run": a new version that had ended was recorded as installed
			if (now - blind.since >= stackWatch.blindMs) throw new Error(m.stacks_error_unread({ why }));
			await sleep(stackWatch.everyMs);
			continue;
		}
		blind = null;
		// `up` said that it started them: a list without any is not "they run"
		if (services.length === 0) {
			if (now - began >= stackWatch.againMs) throw new Error(m.stacks_error_no_container());
			await sleep(stackWatch.everyMs);
			continue;
		}
		for (const s of services) {
			const restarted =
				s.state === 'restarting' || s.restarts > (restarts.get(s.name) ?? s.restarts);
			restarts.set(s.name, s.restarts);
			if (restarted) {
				if (again === null)
					emit(`-- ${s.service}: it ended and is started again; watched until it stays up`);
				again ??= now;
				steady = now;
			}
			const why =
				serviceFailure(s) ??
				(restarted && again !== null && now - again >= stackWatch.againMs
					? m.stacks_error_service_restarts({ service: s.service })
					: null);
			if (!why) continue;
			const { lines } = await via
				.call('docker.logs', { id: s.name, tail: 20 }, { timeoutMs: 20_000 })
				.catch(() => ({ lines: [] }));
			for (const l of lines) emit(l.line);
			throw new Error(why);
		}
		const settling = services.filter((s) => s.state === 'running' && s.health === 'starting');
		if (
			now - steady >= stackWatch.ms &&
			(settling.length === 0 || now - began >= stackWatch.healthMs)
		) {
			for (const s of settling)
				emit(`-- ${s.service}: its health check has not said yet whether it is well`);
			return;
		}
		await sleep(stackWatch.everyMs);
	}
}

/** The panel's own files in the folder of a stack, with those an update or a check left there. */
const OURS =
	/^(?:compose\.yaml|\.env)(?:\.previous)?$|^\.(?:compose|env)-new-[0-9a-f]+(?:\.yaml)?$/;

/** What is in the folder of a stack besides the panel's own files: the data of `./data:/…`. */
export async function stackData(row: StackRow, via: AgentLike = agent): Promise<string[]> {
	return (await folderOf(row, via)).filter((name) => !OURS.test(name));
}
const folderOf = async (row: StackRow, via: AgentLike): Promise<string[]> =>
	via.call('fs.list', { path: row.dir, hidden: true }, { timeoutMs: 20_000 }).then(
		(r) => r.entries.map((e) => e.name),
		(e: unknown) => {
			if ((e as { code?: string }).code === 'not_found') return [];
			throw e;
		}
	);

/** The panel's files go, and the folder with them unless it holds data that is to stay. */
async function removeFolder(
	row: StackRow,
	data: boolean,
	ours: readonly string[],
	emit: (line: string) => void,
	via: AgentLike
): Promise<void> {
	const names = data ? [] : await folderOf(row, via);
	const own = names.filter((name) => OURS.test(name) || ours.includes(name));
	const kept = names.filter((name) => !own.includes(name));
	const paths = kept.length ? own.map((name) => `${row.dir}/${name}`) : [row.dir];
	if (paths.length) await via.call('fs.delete', { paths, recursive: true }, { timeoutMs: 60_000 });
	if (kept.length) emit(`Kept in ${row.dir}: ${kept.join(', ')}`);
}

/**
 * `down`, then the panel's files and the row go. The data goes only with `removeData`: the volumes,
 * and what the containers wrote into the folder of the stack (before: the folder always went whole). When `down` fails the stack
 * stays in the list, or its containers would run on with nothing to manage them by; `forget` gives
 * it up all the same. `removed` runs once the containers are gone, before the record is.
 */
export function deleteStack(
	row: StackRow,
	removeData: boolean,
	opts: {
		forget?: boolean;
		via?: AgentLike;
		removed?: () => void | Promise<void>;
		/** Names in the folder that a caller wrote itself: no data. */
		ours?: readonly string[];
	} = {}
): Job {
	needNoDeploy(row.name);
	const via = opts.via ?? agent;
	return startJob(
		`${STACK_JOB}:${row.name}`,
		async (emit, signal) => {
			// given up while it waited in the line, or not at all
			noStopFromHere(signal);
			emit(`docker compose -p ${row.name} down${removeData ? ' -v' : ''}`);
			await via
				.call(
					'docker.compose',
					{
						project: row.name,
						dir: row.dir,
						file: STACK_FILE,
						verb: 'down',
						removeVolumes: removeData
					},
					{ timeoutMs: 30 * 60_000, onEvent: (_event, data) => emit(lineOf(data)) }
				)
				.catch((e: unknown) => {
					const why = errMessage(e);
					emit(`down failed: ${why}`);
					if (!opts.forget) throw new Error(m.stacks_error_down({ why }));
				});
			await removeFolder(row, removeData, opts.ours ?? [], emit, via);
			await opts.removed?.();
			await stackHooks.removed(row.name, emit, via);
			getDb().delete(stack).where(eq(stack.name, row.name)).run();
			emit(`Removed ${row.name}`);
			await followContainers();
			return { ok: true };
		},
		{ exclusive: true, cancellable: true }
	);
}
