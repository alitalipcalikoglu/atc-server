// What a compose file may not ask for: it is resolved by compose and judged before anything runs.
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import {
	composeRefs,
	parseCompose,
	RAW_MAX_BYTES,
	standsAlone
} from '../../../src/lib/shared/compose-raw.ts';
import { resolveIn } from '../../../src/lib/shared/compose-risk.ts';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { exec, type ExecOptions, type ExecResult } from '../exec.ts';
import { type HeldProject, NotTaken } from './compose-held.ts';
import { api, DOCKER_BIN, json } from './docker-engine.ts';
import { defineOp } from './registry.ts';
import { leavesFolder, type Mount, strayMounts } from './stray-mounts.ts';

/** A published port as `compose config` gives it. */
type Port = Record<string, unknown> & {
	host_ip?: unknown;
	target?: unknown;
	published?: unknown;
	protocol?: unknown;
};
export type Unbound = { service: string; port: string };

/**
 * The published ports of a compose file that name no address, and the second compose file that
 * binds them to 127.0.0.1 (null when there is none). Docker opens a port without an address on every
 * address of the server and lets the connections in before the firewall's rules. The `ip` setting
 * of the daemon covers its own bridge only, and every project gets a network of its own: before: "8080:80"` was open to the internet while the installation said
 * published ports stay inside. Whoever wants a port on every address writes `0.0.0.0:8080:80`.
 * Input: `compose config --format json`.
 */
const written = (v: unknown): string =>
	typeof v === 'string' || typeof v === 'number' ? String(v) : '';
export function bindLoopback(config: unknown): {
	ports: Unbound[];
	override: string | null;
	/** The file itself with those ports bound: what is handed to Compose in place of the two. */
	model: unknown;
} {
	const services =
		(config as { services?: Record<string, Record<string, unknown>> }).services ?? {};
	const unbound = (p: unknown): p is Port =>
		typeof p === 'object' && p !== null && !(p as Port).host_ip;
	const ports: Unbound[] = [];
	const lines = ['services:'];
	const bound: Record<string, Record<string, unknown>> = { ...services };
	for (const [service, svc] of Object.entries(services)) {
		const list: unknown[] = Array.isArray(svc.ports) ? svc.ports : [];
		if (!list.some(unbound)) continue;
		bound[service] = {
			...svc,
			ports: list.map((p) => (unbound(p) ? { ...p, host_ip: '127.0.0.1' } : p))
		};
		// the whole list of the service: `!override` puts it in place of the one in the file
		lines.push(`  ${JSON.stringify(service)}:`, '    ports: !override');
		for (const p of list) {
			if (unbound(p)) {
				const [to, on] = [written(p.target), written(p.published)];
				ports.push({
					service,
					port: `${on || `a free port to ${to}`}/${written(p.protocol) || 'tcp'}`
				});
			}
			const entry = unbound(p) ? { ...p, host_ip: '127.0.0.1' } : p;
			// a `$` would be read as a variable of the file
			lines.push(`      - ${JSON.stringify(entry).replaceAll('$', '$$$$')}`);
		}
	}
	return {
		ports,
		override: ports.length ? `${lines.join('\n')}\n` : null,
		model: ports.length ? { ...(config as object), services: bound } : config
	};
}

/** The most files one stack may be put together from. */
const RAW_MAX_FILES = 50;

/**
 * What a stack's file, and every file of the project it takes in, may not do: read before Compose
 * resolves anything, because resolving is what fetches a remote file and reads the values of
 * another one. Every file is held as it is read here (compose-held.ts): the one judged is the one
 * Compose gets.
 */
export async function rawDangers(
	project: HeldProject,
	/** The file of the stack, and the one its variables are filled from. */
	[file, values]: readonly [string, string],
	/** Filled with the `env_file` entries only the resolved file can place (see `RawRefs.vague`). */
	vague: string[] = []
): Promise<string[]> {
	const { root } = project;
	const dangers: string[] = [];
	const first = `${root}/${file}`;
	dangers.push(...(await takeValues(project, [`${root}/${values}`])));
	const seen = new Set<string>();
	const queue = [{ path: first, base: root }];
	for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
		const { path, base } = next;
		// the same file read from another folder takes in other files
		if (seen.has(`${path}\0${base}`)) continue;
		seen.add(`${path}\0${base}`);
		if (seen.size > RAW_MAX_FILES) {
			dangers.push(`takes in more than ${RAW_MAX_FILES} files`);
			break;
		}
		const shown = path.slice(root.length + 1);
		const data = await project.take(path).catch(notTaken);
		// a file that is not there: Compose says so itself
		if (data === null) continue;
		if (typeof data === 'string') {
			dangers.push(`${shown}: ${data}`);
			continue;
		}
		if (data.length > RAW_MAX_BYTES) {
			dangers.push(`${shown}: not a file that can be read`);
			continue;
		}
		const { docs, error } = parseCompose(data.toString('utf8'));
		if (error !== null) {
			dangers.push(`${shown}: could not be read (${error})`);
			continue;
		}
		for (const doc of docs) {
			const refs = composeRefs(doc, base, root);
			dangers.push(...refs.dangers.map((d) => (path === first ? d : `${shown}: ${d}`)));
			queue.push(...refs.files);
			vague.push(...refs.vague);
			dangers.push(...(await takeValues(project, refs.envFiles)));
		}
	}
	return dangers;
}

const notTaken = (e: unknown): string => {
	if (e instanceof NotTaken) return e.message;
	throw e;
};

/** Holds files whose values are read as they are; what is said of the ones that are refused. */
async function takeValues(project: HeldProject, paths: readonly string[]): Promise<string[]> {
	const out: string[] = [];
	for (const path of paths) {
		const r = await project.take(path).catch(notTaken);
		if (typeof r === 'string') out.push(`${path.slice(project.root.length + 1)}: ${r}`);
	}
	return out;
}

/**
 * Holds the files a service gets its values from as the resolved file names them: a variable in the
 * path is filled in there. One outside the project is refused by `composeDangers`.
 */
export async function takeNamed(project: HeldProject, config: unknown): Promise<string[]> {
	const top = dict(config);
	const paths = [...Object.values(dict(top.services)), ...Object.values(dict(top.jobs))].flatMap(
		(svc) => valueFiles(dict(svc)).map(({ path }) => path)
	);
	const { dir, root } = project;
	return takeValues(
		project,
		paths.flatMap((p) =>
			typeof p === 'string' && p.startsWith(`${dir}/`) ? [root + p.slice(dir.length)] : []
		)
	);
}

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict =>
	typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Dict) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : []);

/** The files a service of the resolved file gets its values and labels from. */
const valueFiles = (svc: Dict): { key: string; path: unknown }[] =>
	['env_file', 'label_file'].flatMap((key) => {
		const v = svc[key];
		return (Array.isArray(v) ? (v as unknown[]) : v === undefined ? [] : [v]).map((f) => ({
			key,
			path: typeof f === 'string' ? f : dict(f).path
		}));
	});

/**
 * The files and folders of the project the resolved file hands to a container or a build, and that
 * are links out of it. `composeDangers` judges the paths by their text alone: a container that has
 * the folder of its stack mounted could put a link to `/etc` in the place of another mount, and the
 * next start gave it the folder of the server.
 */
export async function strayPaths(config: unknown, dir: string): Promise<string[]> {
	const root = await realpath(dir).catch(() => dir.replace(/\/+$/, ''));
	const out: string[] = [];
	const top = dict(config);
	/** `what` is said of a path of the server (no address, no named volume) that leaves the project. */
	const look = async (what: string, path: unknown, base = root): Promise<void> => {
		if (typeof path !== 'string') return;
		if (await leavesFolder(path.startsWith('/') ? path : `${base}/${path}`, root))
			out.push(`${what} is a link out of the project (${path})`);
	};
	for (const [name, raw] of [
		...Object.entries(dict(top.services)),
		...Object.entries(dict(top.jobs))
	]) {
		const svc = dict(raw);
		for (const c of [svc, ...list(svc.pre_start).map(dict)])
			for (const v of list(c.volumes).map(dict))
				if (v.type === 'bind') await look(`${name}: bind mount`, v.source);
		if (svc.build === undefined || svc.build === null) continue;
		const build = typeof svc.build === 'string' ? { context: svc.build } : dict(svc.build);
		const context = typeof build.context === 'string' ? build.context : '.';
		// only a build context can be an address (`https://…`, `service:…`, `docker-image://…`)
		const away = (v: unknown): boolean => typeof v === 'string' && ADDRESS.test(v);
		if (!away(context)) await look(`${name}: build context`, context);
		for (const more of Object.values(dict(build.additional_contexts)))
			if (!away(more)) await look(`${name}: build context`, more);
		if (!away(context))
			await look(`${name}: dockerfile`, build.dockerfile, resolveIn(root, context));
		for (const entry of [...list(build.cache_from), ...list(build.cache_to)]) {
			if (typeof entry !== 'string' || !/(^|,)type=local(,|$)/.test(entry)) continue;
			await look(`${name}: build cache`, /(?:^|,)(?:src|dest)=([^,]*)/.exec(entry)?.[1]);
		}
	}
	for (const [name, raw] of Object.entries(dict(top.volumes))) {
		const opts = dict(dict(raw).driver_opts);
		const type = typeof opts.type === 'string' ? opts.type.toLowerCase() : '';
		const o = typeof opts.o === 'string' ? opts.o : '';
		if (type === 'none' || type === '' || /(^|,)r?bind(,|$)/.test(o))
			await look(`volume ${name}`, opts.device);
	}
	for (const section of ['secrets', 'configs'])
		for (const [name, raw] of Object.entries(dict(top[section])))
			await look(`${section} ${name}: file`, dict(raw).file);
	for (const [name, raw] of [
		...Object.entries(dict(top.services)),
		...Object.entries(dict(top.jobs))
	])
		for (const { key, path } of valueFiles(dict(raw))) await look(`${name}: ${key}`, path);
	return out;
}

const ADDRESS = /^([a-z][a-z0-9+.-]*:|[^/]+@[^/]+:)/i;

export const refuse = (dangers: string[]): never => {
	throw new AgentError('forbidden', `compose file not allowed: ${dangers.join('; ')}`, {
		dangers
	});
};

/** Refuses when a mount of the project's containers has come to lead out of its folder. */
export async function projectStaysIn(project: string, dir: string): Promise<void> {
	const filters = encodeURIComponent(
		JSON.stringify({ label: [`com.docker.compose.project=${project}`] })
	);
	const res = await api('GET', `/containers/json?all=1&filters=${filters}`, undefined, 20_000);
	const mounts = json<{ Mounts?: Mount[] }[]>(res).flatMap((c) => c.Mounts ?? []);
	const dangers = await strayMounts(mounts, dir);
	if (dangers.length) refuse(dangers);
}

export type Docker = (args: string[], opts: ExecOptions) => Promise<ExecResult>;

/** `docker compose config` as JSON, with the `env_file` entries left as they are where it can. */
export async function resolvedConfig(
	args: string[],
	dir: string,
	/** Runs Docker with these arguments; the held files of an installed stack are given here. */
	docker: Docker = (a, opts) => exec(DOCKER_BIN, a, opts)
): Promise<{ stdout: string; kept: boolean }> {
	// with the `env_file` entries left as they are: resolved, their content is in `environment` and
	// nothing says which file it came from. A Compose that does not know the flag reads them as
	// before; `kept` says which it was.
	const read = (flags: string[]) =>
		docker([...args, 'config', '--format', 'json', ...flags], {
			timeoutMs: 60_000,
			cwd: dir
		}).then((r) => ({ stdout: r.stdout, kept: flags.length > 0 }));
	return read(['--no-env-resolution'])
		.catch((e: unknown) => {
			const said =
				e instanceof AgentError ? (e.detail as { stderr?: string } | undefined) : undefined;
			if (/unknown flag/i.test(said?.stderr ?? '')) return read([]);
			throw e;
		})
		.catch((e: unknown) => {
			throw new AgentError('bad_request', `compose config: ${errMessage(e)}`);
		});
}

/**
 * A Compose file that is not installed yet, as Compose resolves it: what the panel shows before an
 * app of the store is installed. Read in a folder of its own that is removed again; nothing is
 * started, brought or built. A file that takes in other files is not resolved at all: a template is
 * one file, and resolving is what would fetch the others.
 */
defineOp('docker.compose.review', async ({ yaml, env }) => {
	const raw: string[] = [];
	const { docs, error } = parseCompose(yaml);
	if (error !== null) return { resolved: null, dir: '', raw, error };
	for (const doc of docs) {
		if (!standsAlone(doc)) raw.push('takes in other files (include, or extends with a file)');
		// the files a service is given its values from: named in the file itself, whatever Compose
		// leaves of them when it resolves it
		else raw.push(...composeRefs(doc, '/project', '/project').dangers);
	}
	if (raw.length) return { resolved: null, dir: '', raw, error: null };
	const dir = await mkdtemp(join(tmpdir(), 'atc-review-'));
	try {
		await writeFile(join(dir, 'compose.yaml'), yaml, { mode: 0o600 });
		await writeFile(join(dir, '.env'), env, { mode: 0o600 });
		const cfg = await resolvedConfig(
			['compose', '-p', 'atc-review', '--project-directory', dir, '-f', join(dir, 'compose.yaml')],
			dir
		).then(
			(r) => ({ resolved: r.stdout.slice(0, 1024 * 1024), error: null }),
			(e: unknown) => ({
				resolved: null,
				error: errMessage(e).slice(0, 2000)
			})
		);
		return { ...cfg, dir, raw };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
