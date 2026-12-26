// Compose projects and what a compose file may not ask for. Part of docker.ts, which everything imports.
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { composeEnv } from '../registry-accounts.ts';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { composeDangers, resolveIn } from '../../../src/lib/shared/compose-risk.ts';
import {
	composeRefs,
	parseCompose,
	RAW_MAX_BYTES,
	standsAlone
} from '../../../src/lib/shared/compose-raw.ts';
import { mkdtemp, readFile, readlink, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { basename, dirname, join } from 'node:path';
import { api, DOCKER_BIN, json } from './docker-engine.ts';
import { PASSING, pullAgain, pullPause } from './pull-retry.ts';
import { stream } from './stream.ts';

export { composeDangers };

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
 * of the daemon covers its own bridge only, and every project gets a network of its own: audit
 * 2026-12-23, a stack with `ports: "8080:80"` was open to the internet while the installation said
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

// ---- the file as it is written ---------------------------------------------------------------------
/** The most files one stack may be put together from. */
const RAW_MAX_FILES = 50;

/**
 * What a stack's file, and every file of the project it takes in, may not do: read before Compose
 * resolves anything, because resolving is what fetches a remote file and reads the values of
 * another one. A file that is a link out of the project is one outside it.
 */
export async function rawDangers(
	dir: string,
	files: string[],
	/** Filled with the `env_file` entries only the resolved file can place (see `RawRefs.vague`). */
	vague: string[] = []
): Promise<string[]> {
	const root = await realpath(dir).catch(() => dir.replace(/\/+$/, ''));
	const at = (path: string): string => `${root}/${path}`;
	const shown = (path: string): string =>
		path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
	/** The real place of a file of the project; null: it is not there. A string: why it is refused. */
	const place = async (path: string): Promise<{ real: string } | { why: string } | null> => {
		const real = await realpath(path).catch(() => null);
		if (real === null) return null;
		return real === root || real.startsWith(`${root}/`)
			? { real }
			: { why: `${shown(path)}: a link out of the project` };
	};
	const dangers: string[] = [];
	const [first, ...values] = files.map(at);
	// what Compose fills the variables of the file from
	for (const path of values) {
		const p = await place(path);
		if (p && 'why' in p) dangers.push(p.why);
	}
	const seen = new Set<string>();
	const queue = first ? [first] : [];
	for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
		if (seen.has(path)) continue;
		seen.add(path);
		if (seen.size > RAW_MAX_FILES) {
			dangers.push(`takes in more than ${RAW_MAX_FILES} files`);
			break;
		}
		const p = await place(path);
		// a file that is not there: Compose says so itself
		if (p === null) continue;
		if ('why' in p) {
			dangers.push(p.why);
			continue;
		}
		const size = await stat(p.real).then(
			(s) => (s.isFile() ? s.size : -1),
			() => -1
		);
		if (size < 0 || size > RAW_MAX_BYTES) {
			dangers.push(`${shown(path)}: not a file that can be read`);
			continue;
		}
		const { docs, error } = parseCompose(await readFile(p.real, 'utf8'));
		if (error !== null) {
			dangers.push(`${shown(path)}: could not be read (${error})`);
			continue;
		}
		for (const doc of docs) {
			const refs = composeRefs(doc, dirname(path), root);
			dangers.push(...refs.dangers.map((d) => (path === first ? d : `${shown(path)}: ${d}`)));
			queue.push(...refs.files);
			vague.push(...refs.vague);
			for (const env of refs.envFiles) {
				const e = await place(env);
				if (e && 'why' in e) dangers.push(e.why);
			}
		}
	}
	return dangers;
}

/**
 * Where a path leads once every link in it is followed. What is not there yet counts from its
 * nearest folder that is: Docker makes a missing folder of a mount itself, as root, behind whatever
 * link stands on the way. Null: a link that leads round in a circle.
 */
async function leadsTo(path: string, links = 40): Promise<string | null> {
	const real = await realpath(path).catch(() => null);
	if (real !== null) return real;
	if (links === 0) return null;
	const target = await readlink(path).catch(() => null);
	if (target !== null) return leadsTo(resolveIn(dirname(path), target), links - 1);
	const up = dirname(path);
	if (up === path) return path;
	const parent = await leadsTo(up, links);
	return parent === null ? null : join(parent, basename(path));
}

/**
 * The files and folders of the project the resolved file hands to a container or a build, and that
 * are links out of it. `composeDangers` judges the paths by their text alone: a container that has
 * the folder of its stack mounted could put a link to `/etc` in the place of another mount, and the
 * next start gave it the folder of the server (audit 2026-12-26).
 */
export async function strayPaths(config: unknown, dir: string): Promise<string[]> {
	const root = await realpath(dir).catch(() => dir.replace(/\/+$/, ''));
	const out: string[] = [];
	type Dict = Record<string, unknown>;
	const dict = (v: unknown): Dict =>
		typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Dict) : {};
	const list = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : []);
	const top = dict(config);
	/** `what` is said of a path of the server (no address, no named volume) that leaves the project. */
	const look = async (what: string, path: unknown, base = root): Promise<void> => {
		if (typeof path !== 'string') return;
		const real = await leadsTo(resolveIn(base, path));
		if (real === null || (real !== root && !real.startsWith(`${root}/`)))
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
	]) {
		const svc = dict(raw);
		for (const key of ['env_file', 'label_file']) {
			const v = svc[key];
			for (const f of Array.isArray(v) ? (v as unknown[]) : v === undefined ? [] : [v])
				await look(`${name}: ${key}`, typeof f === 'string' ? f : dict(f).path);
		}
	}
	return out;
}

const ADDRESS = /^([a-z][a-z0-9+.-]*:|[^/]+@[^/]+:)/i;

/**
 * The bind mounts of a project's containers that lead out of its folder by now. Docker follows the
 * links of a mount at every start of a container, so a restart needs the same look as a start. A
 * mount that never was in the folder is what the file asked for and was judged with it.
 */
export async function strayMounts(
	mounts: readonly { Type?: string; Source?: string }[],
	dir: string
): Promise<string[]> {
	const root = await realpath(dir).catch(() => dir.replace(/\/+$/, ''));
	const out = new Set<string>();
	for (const { Type, Source } of mounts) {
		if (Type !== 'bind' || !Source) continue;
		if (![dir, root].some((d) => Source === d || Source.startsWith(`${d}/`))) continue;
		const real = await leadsTo(Source);
		if (real === null || (real !== root && !real.startsWith(`${root}/`)))
			out.add(`bind mount is a link out of the project (${Source})`);
	}
	return [...out];
}

const refuse = (dangers: string[]): never => {
	throw new AgentError('forbidden', `compose file not allowed: ${dangers.join('; ')}`, {
		dangers
	});
};

/** `docker compose config` as JSON, with the `env_file` entries left as they are where it can. */
async function resolvedConfig(
	args: string[],
	dir: string,
	env?: Record<string, string>
): Promise<{ stdout: string; kept: boolean }> {
	// with the `env_file` entries left as they are: resolved, their content is in `environment` and
	// nothing says which file it came from. A Compose that does not know the flag reads them as
	// before; `kept` says which it was.
	const read = (flags: string[]) =>
		exec(DOCKER_BIN, [...args, 'config', '--format', 'json', ...flags], {
			timeoutMs: 60_000,
			cwd: dir,
			...(env ? { env } : {})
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

// ---- compose -----------------------------------------------------------------------------------
/** `docker compose ps --format json` (one object per line, or one array on older versions). */
export function composeStates(text: string): {
	service: string;
	name: string;
	state: string;
	exitCode: number;
	id: string;
	health: string | null;
}[] {
	const rows: unknown[] = [];
	const t = text.trim();
	if (!t) return [];
	try {
		const v = JSON.parse(t) as unknown;
		rows.push(...(Array.isArray(v) ? (v as unknown[]) : [v]));
	} catch {
		for (const line of t.split('\n'))
			try {
				rows.push(JSON.parse(line));
			} catch {
				// not a row
			}
	}
	return rows.flatMap((r) => {
		const o = r as {
			Service?: unknown;
			State?: unknown;
			ExitCode?: unknown;
			ID?: unknown;
			Health?: unknown;
			Name?: unknown;
		};
		return typeof o.Service === 'string'
			? [
					{
						service: o.Service,
						name: typeof o.Name === 'string' ? o.Name : o.Service,
						state: typeof o.State === 'string' ? o.State : 'unknown',
						exitCode: typeof o.ExitCode === 'number' ? o.ExitCode : 0,
						id: typeof o.ID === 'string' ? o.ID : '',
						health: typeof o.Health === 'string' && o.Health ? o.Health : null
					}
				]
			: [];
	});
}

defineOp('docker.compose', async (params, ctx) => {
	const { project, dir, file, verb, removeVolumes, envFile, missing } = params;
	const head = [
		'compose',
		'-p',
		project,
		'--project-directory',
		dir,
		...(envFile ? ['--env-file', `${dir}/${envFile}`] : [])
	];
	const plain = ['--progress', 'plain'];
	const base = [...head, '-f', `${dir}/${file}`, ...plain];
	/** `only`: the file comes on the standard input. `more`: a second file follows there. */
	const files = (input: 'only' | 'more') =>
		input === 'only'
			? [...head, '-f', '-', ...plain]
			: [...head, '-f', `${dir}/${file}`, '-f', '-', ...plain];
	const byName = ['compose', '-p', project, ...plain];
	// What makes no container reads no file: Compose finds the containers, networks and volumes of
	// the project by their labels. The file was read and judged before these too, so a stack whose
	// file had come to be refused (rules made stricter by an update, an edit by hand, a file that no
	// longer parses) could not be stopped or removed any more (audit 2026-12-23). With the project
	// named and no file given, Compose reads none, not even one in the folder it is started in.
	if (verb === 'down' || verb === 'restart' || verb === 'ps') {
		if (verb === 'ps') {
			const r = await exec(DOCKER_BIN, [...byName, 'ps', '--all', '--format', 'json'], {
				timeoutMs: 60_000,
				cwd: '/'
			});
			// how often the engine started each one again: a service that ends and is started over
			// and over is "running" most of the times it is looked at
			const services = await Promise.all(
				composeStates(r.stdout)
					.slice(0, 500)
					.map(async ({ id, ...sv }) => ({
						...sv,
						restarts: !id
							? 0
							: await api('GET', `/containers/${id}/json`, undefined, 20_000).then(
									(res) => json<{ RestartCount?: number }>(res).RestartCount ?? 0,
									() => 0
								)
					}))
			);
			return { ok: true as const, output: r.stdout.slice(0, 256 * 1024), services };
		}
		if (verb === 'restart') {
			const filters = encodeURIComponent(
				JSON.stringify({ label: [`com.docker.compose.project=${project}`] })
			);
			const res = await api('GET', `/containers/json?all=1&filters=${filters}`, undefined, 20_000);
			const mounts = json<{ Mounts?: { Type?: string; Source?: string }[] }[]>(res).flatMap(
				(c) => c.Mounts ?? []
			);
			const dangers = await strayMounts(mounts, dir);
			if (dangers.length) refuse(dangers);
		}
		const args = verb === 'down' ? ['down', ...(removeVolumes ? ['-v'] : [])] : ['restart'];
		const code = await stream(DOCKER_BIN, [...byName, ...args], ctx, 30 * 60_000);
		if (code !== 0)
			throw new AgentError('exec_failed', `docker compose ${verb} exited with ${code}`, { code });
		return { ok: true as const, output: '' };
	}
	const env = await composeEnv();
	// before Compose resolves anything: what the file takes in, and from where
	const vague: string[] = [];
	const raw = await rawDangers(dir, [file, envFile ?? '.env'], vague);
	if (raw.length) refuse(raw);
	const cfg = await resolvedConfig(base, dir, env);
	// this Compose resolved the `env_file` entries away: where a variable names the file, nothing
	// is left that says which file was read as root
	if (!cfg.kept && vague.length)
		refuse(
			[...new Set(vague)].map(
				(v) =>
					`${v}: has a variable in it, and this Docker Compose does not say which file it reads`
			)
		);
	let parsed: unknown;
	try {
		parsed = JSON.parse(cfg.stdout);
	} catch {
		throw new AgentError('bad_request', 'compose config is not JSON');
	}
	const dangers = [...composeDangers(parsed, dir), ...(await strayPaths(parsed, dir))];
	if (dangers.length) refuse(dangers);
	const bind = bindLoopback(parsed);
	const named = bind.ports.map((p) => `${p.service} ${p.port}`).slice(0, 2000);
	if (verb === 'config')
		return {
			ok: true as const,
			output: cfg.stdout.slice(0, 256 * 1024),
			...(named.length ? { loopback: named } : {})
		};
	// Nothing a build would do: the step is asked for before every start, most stacks have none
	const builds = Object.values(
		(parsed as { services?: Record<string, { build?: unknown }> }).services ?? {}
	).some((svc) => svc.build !== undefined && svc.build !== null);
	if (verb === 'build' && !builds) return { ok: true as const, output: '' };

	// What is started is what was judged: the resolved file itself, handed to Compose on its
	// standard input. Compose used to read the file a second time for the start, so a container that
	// has the folder of its stack mounted could put another file there between the two readings
	// (audit 2026-12-23). A Compose that does not read its own resolved file back to the same
	// services (the hashes tell) is given the file as before.
	const hashes = (args: string[], input?: string) =>
		exec(DOCKER_BIN, [...args, 'config', '--hash', '*'], {
			timeoutMs: 60_000,
			cwd: dir,
			env,
			...(input === undefined ? {} : { input })
		}).then(
			(r) => r.stdout.trim().split('\n').sort().join('\n'),
			() => null
		);
	const [ofFile, ofModel] = await Promise.all([
		hashes(base),
		hashes(files('only'), JSON.stringify(parsed))
	]);
	const whole = ofFile !== null && ofFile !== '' && ofFile === ofModel;
	const makes = verb === 'up' || verb === 'create';
	let input: string | undefined;
	let from = base;
	let left: { open?: string[]; loopback?: string[] } = {};
	if (whole) {
		// with the ports that name no address bound in it: nothing is left to a second file
		input = JSON.stringify(bind.model);
		from = files('only');
		if (makes && named.length) {
			left = { loopback: named };
			for (const p of bind.ports)
				ctx.emit('log', {
					line: `${p.service}: port ${p.port} names no address and is bound to 127.0.0.1; write 0.0.0.0: before it to open it on every address`
				});
		}
	} else {
		ctx.emit('log', {
			line: 'this Docker Compose does not read its own resolved file back the same way: started from the file as it is'
		});
		if (bind.override && makes) {
			// What Compose makes of the two files together is asked first: one that does not know
			// `!override` (it is newer than the oldest Compose still in use) puts the two lists one
			// after the other, and every port would be published twice.
			const together = await exec(DOCKER_BIN, [...files('more'), 'config', '--format', 'json'], {
				timeoutMs: 60_000,
				cwd: dir,
				env,
				input: bind.override
			}).then(
				(r) => JSON.parse(r.stdout) as unknown,
				() => null
			);
			if (together !== null && bindLoopback(together).ports.length === 0) {
				input = bind.override;
				from = files('more');
				left = { loopback: named };
				for (const p of bind.ports)
					ctx.emit('log', {
						line: `${p.service}: port ${p.port} names no address and is bound to 127.0.0.1; write 0.0.0.0: before it to open it on every address`
					});
			} else {
				left = { open: named };
				for (const p of bind.ports)
					ctx.emit('log', {
						line: `!! ${p.service}: port ${p.port} names no address and is open on every address of the server, past the firewall. This Docker Compose is too old to bind it: write 127.0.0.1: before the port, or update Docker Compose`
					});
			}
		}
	}
	const run = (args: string[], to = ctx) =>
		stream(DOCKER_BIN, [...from, ...args], to, COMPOSE_LIMIT_MS, env, input, COMPOSE_IDLE_MS);
	let code: number;
	if (verb === 'pull') {
		// flags an older Compose does not know are left out: it says which ones it has
		const known = await exec(DOCKER_BIN, ['compose', 'pull', '--help'], { timeoutMs: 20_000 }).then(
			(r) => r.stdout + r.stderr,
			() => ''
		);
		// only what is missing, when the stack is merely started; one that cannot be told so brings
		// nothing here, and the start brings what is missing by itself
		if (missing && !known.includes('--policy')) return { ok: true as const, output: '' };
		const said: string[] = [];
		const heard: typeof ctx = {
			...ctx,
			emit: (event, data) => {
				const line = (data as { line?: unknown } | undefined)?.line;
				if (typeof line === 'string' && said.push(line) > 20) said.shift();
				ctx.emit(event, data);
			}
		};
		for (let turn = 0; ; turn++) {
			said.length = 0;
			code = await run(
				[
					'pull',
					// what is built here is in no registry
					...(known.includes('--ignore-buildable') ? ['--ignore-buildable'] : []),
					...(missing ? ['--policy', 'missing'] : [])
				],
				heard
			);
			const wait = pullPause.ms[turn];
			if (code === 0 || wait === undefined || !said.some((l) => PASSING.test(l))) break;
			ctx.emit('log', { line: pullAgain(wait) });
			await sleep(wait, undefined, { signal: ctx.signal });
		}
	} else if (verb === 'up') code = await run(['up', '-d', '--remove-orphans']);
	else code = await run([verb]);
	if (code !== 0) {
		// half done: what each service is left in goes to the log and the error, so the panel
		// shows which ones run and which do not
		const ps = makes
			? await exec(DOCKER_BIN, [...byName, 'ps', '--all', '--format', 'json'], {
					timeoutMs: 60_000,
					cwd: '/',
					okCodes: [0, 1]
				}).catch(() => null)
			: null;
		const services = composeStates(ps?.stdout ?? '').map(({ service, state, exitCode }) => ({
			service,
			state,
			exitCode
		}));
		for (const sv of services)
			ctx.emit('log', {
				line: `after the failure: ${sv.service} ${sv.state}${sv.exitCode ? ` (exit ${sv.exitCode})` : ''}`
			});
		throw new AgentError('exec_failed', `docker compose ${verb} exited with ${code}`, {
			code,
			services
		});
	}
	return { ok: true as const, output: '', ...left };
});

/**
 * A step that brings or builds images has no time limit of its own: a big image on a slow line,
 * or a build on a small server, took longer than the thirty minutes there were, and a start cut
 * there left some services new and some old (audit 2026-12-23). It ends when nothing was written
 * for a quarter of an hour (a pull writes its progress several times a second), and when it is
 * cancelled; the long limit is for a command that writes for ever.
 */
const COMPOSE_IDLE_MS = 15 * 60_000;
const COMPOSE_LIMIT_MS = 12 * 60 * 60_000;
