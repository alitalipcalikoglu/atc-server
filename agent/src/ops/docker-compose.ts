// Compose projects and what a compose file may not ask for. Part of docker.ts, which everything imports.
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { composeEnv } from '../registry-accounts.ts';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { composeDangers } from '../../../src/lib/shared/compose-risk.ts';
import { DOCKER_BIN } from './docker-engine.ts';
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

// ---- compose -----------------------------------------------------------------------------------
/** `docker compose ps --format json` (one object per line, or one array on older versions). */
export function composeStates(
	text: string
): { service: string; state: string; exitCode: number }[] {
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
		const o = r as { Service?: unknown; State?: unknown; ExitCode?: unknown };
		return typeof o.Service === 'string'
			? [
					{
						service: o.Service,
						state: typeof o.State === 'string' ? o.State : 'unknown',
						exitCode: typeof o.ExitCode === 'number' ? o.ExitCode : 0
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
			return { ok: true as const, output: r.stdout.slice(0, 256 * 1024) };
		}
		const args = verb === 'down' ? ['down', ...(removeVolumes ? ['-v'] : [])] : ['restart'];
		const code = await stream(DOCKER_BIN, [...byName, ...args], ctx, 30 * 60_000);
		if (code !== 0)
			throw new AgentError('exec_failed', `docker compose ${verb} exited with ${code}`, { code });
		return { ok: true as const, output: '' };
	}
	const env = await composeEnv();
	// with the `env_file` entries left as they are: resolved, their content is in `environment` and
	// nothing says which file it came from. A Compose that does not know the flag reads them as before.
	const read = (flags: string[]) =>
		exec(DOCKER_BIN, [...base, 'config', '--format', 'json', ...flags], {
			timeoutMs: 60_000,
			cwd: dir,
			env
		});
	const cfg = await read(['--no-env-resolution'])
		.catch((e: unknown) => {
			const said =
				e instanceof AgentError ? (e.detail as { stderr?: string } | undefined) : undefined;
			if (/unknown flag/i.test(said?.stderr ?? '')) return read([]);
			throw e;
		})
		.catch((e: unknown) => {
			throw new AgentError(
				'bad_request',
				`compose config: ${e instanceof Error ? e.message : String(e)}`
			);
		});
	let parsed: unknown;
	try {
		parsed = JSON.parse(cfg.stdout);
	} catch {
		throw new AgentError('bad_request', 'compose config is not JSON');
	}
	const dangers = composeDangers(parsed, dir);
	if (dangers.length)
		throw new AgentError('forbidden', `compose file not allowed: ${dangers.join('; ')}`, {
			dangers
		});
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
	const run = (args: string[]) =>
		stream(DOCKER_BIN, [...from, ...args], ctx, COMPOSE_LIMIT_MS, env, input, COMPOSE_IDLE_MS);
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
		code = await run([
			'pull',
			// what is built here is in no registry
			...(known.includes('--ignore-buildable') ? ['--ignore-buildable'] : []),
			...(missing ? ['--policy', 'missing'] : [])
		]);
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
		const services = composeStates(ps?.stdout ?? '');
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
