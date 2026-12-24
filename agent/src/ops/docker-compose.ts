// Compose projects and what a compose file may not ask for. Part of docker.ts, which everything imports.
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { composeEnv } from '../registry-accounts.ts';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { isRootCap } from '../../../src/lib/shared/compose-risk.ts';
import { posix } from 'node:path';
import { DOCKER_BIN } from './docker-engine.ts';
import { stream } from './stream.ts';

/** Root-equivalent settings a user compose file is not allowed to use. Input: `compose config --format json`. */
export function composeDangers(config: unknown, projectDir: string): string[] {
	const out: string[] = [];
	const services =
		(config as { services?: Record<string, Record<string, unknown>> }).services ?? {};
	const root = projectDir.replace(/\/+$/, '') + '/';
	// a path of the server (not a named volume, an address or an image) that is not in the project;
	// `..` is taken out first: Compose leaves it in an absolute path, and the engine follows it
	const outside = (path: unknown): path is string =>
		typeof path === 'string' &&
		(path.startsWith('/') || path.startsWith('.')) &&
		!(posix.resolve(root, path) + '/').startsWith(root);
	const paths = (list: unknown): unknown[] =>
		(Array.isArray(list) ? list : list === undefined ? [] : [list]).map((f: unknown) =>
			typeof f === 'object' && f !== null ? (f as { path?: unknown }).path : f
		);
	for (const [name, svc] of Object.entries(services)) {
		if (svc.privileged) out.push(`${name}: privileged`);
		// the server's own, or those of a container that is not part of this file
		for (const key of ['pid', 'network_mode', 'ipc']) {
			const v = svc[key];
			if (v === 'host' || (typeof v === 'string' && v.startsWith('container:')))
				out.push(`${name}: ${key}: ${v.split(':')[0]}`);
		}
		// files Compose reads as root and hands to the container
		for (const key of ['env_file', 'label_file'])
			for (const f of paths(svc[key]))
				if (outside(f)) out.push(`${name}: ${key} outside the project (${f})`);
		const build = svc.build as
			{ context?: unknown; dockerfile?: unknown; additional_contexts?: unknown } | undefined;
		if (build && typeof build === 'object') {
			const context = typeof build.context === 'string' ? build.context : '.';
			const more = Object.values((build.additional_contexts ?? {}) as Record<string, unknown>);
			for (const c of [context, ...more])
				if (outside(c)) out.push(`${name}: build context outside the project (${c})`);
			const file = build.dockerfile;
			if (
				typeof file === 'string' &&
				!outside(context) &&
				outside(posix.resolve(root, context, file))
			)
				out.push(`${name}: dockerfile outside the project (${file})`);
		}
		if (svc.userns_mode === 'host') out.push(`${name}: userns_mode: host`);
		if (Array.isArray(svc.cap_add) && (svc.cap_add as string[]).some(isRootCap))
			out.push(`${name}: cap_add`);
		if (Array.isArray(svc.devices) && svc.devices.length) out.push(`${name}: devices`);
		if (Array.isArray(svc.device_cgroup_rules) && svc.device_cgroup_rules.length)
			out.push(`${name}: device_cgroup_rules`);
		if (svc.use_api_socket) out.push(`${name}: use_api_socket`);
		for (const hook of ['post_start', 'pre_stop'])
			if (
				Array.isArray(svc[hook]) &&
				(svc[hook] as { privileged?: boolean }[]).some((h) => h.privileged)
			)
				out.push(`${name}: ${hook}: privileged`);
		// what another container has mounted (the Docker socket, folders of the server)
		if (
			Array.isArray(svc.volumes_from) &&
			(svc.volumes_from as string[]).some((v) => v.startsWith('container:'))
		)
			out.push(`${name}: volumes_from: container`);
		if (
			Array.isArray(svc.security_opt) &&
			(svc.security_opt as string[]).some((o) => /unconfined|disable/.test(o))
		)
			out.push(`${name}: security_opt`);
		for (const v of (svc.volumes as unknown[]) ?? []) {
			const m =
				typeof v === 'string'
					? {
							type: v.startsWith('/') || v.startsWith('.') ? 'bind' : 'volume',
							source: v.split(':')[0]
						}
					: (v as { type?: string; source?: string });
			if (m.type === 'bind' && m.source) {
				const src = m.source;
				if (src.includes('docker.sock')) out.push(`${name}: mounts the docker socket`);
				else if (!(posix.resolve(root, src) + '/').startsWith(root))
					out.push(`${name}: bind mount outside the project (${src})`);
			}
		}
	}
	// the same folders and files, reached through a definition at the top of the file
	const top = config as Record<string, Record<string, Record<string, unknown> | null> | undefined>;
	for (const [name, v] of Object.entries(top.volumes ?? {})) {
		const opts = (v?.driver_opts ?? {}) as Record<string, unknown>;
		if (outside(opts.device)) out.push(`volume ${name}: outside the project (${opts.device})`);
		// an overlay is put together from folders named in its options
		const layers = /(?:lowerdir|upperdir|workdir)=/.test(typeof opts.o === 'string' ? opts.o : '');
		if (layers) out.push(`volume ${name}: overlay of server folders`);
	}
	for (const section of ['secrets', 'configs'])
		for (const [name, v] of Object.entries(top[section] ?? {}))
			if (outside(v?.file)) out.push(`${section} ${name}: outside the project (${v.file})`);
	return out;
}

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
export function bindLoopback(config: unknown): { ports: Unbound[]; override: string | null } {
	const services =
		(config as { services?: Record<string, Record<string, unknown>> }).services ?? {};
	const unbound = (p: unknown): p is Port =>
		typeof p === 'object' && p !== null && !(p as Port).host_ip;
	const ports: Unbound[] = [];
	const lines = ['services:'];
	for (const [service, svc] of Object.entries(services)) {
		const list: unknown[] = Array.isArray(svc.ports) ? svc.ports : [];
		if (!list.some(unbound)) continue;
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
	return { ports, override: ports.length ? `${lines.join('\n')}\n` : null };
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

defineOp('docker.compose', async ({ project, dir, file, verb, removeVolumes, envFile }, ctx) => {
	/** `more`: a second file follows on the standard input. */
	const files = (more: boolean) => [
		'compose',
		'-p',
		project,
		'--project-directory',
		dir,
		...(envFile ? ['--env-file', `${dir}/${envFile}`] : []),
		'-f',
		`${dir}/${file}`,
		...(more ? ['-f', '-'] : []),
		'--progress',
		'plain'
	];
	const base = files(false);
	// What makes no container reads no file: Compose finds the containers, networks and volumes of
	// the project by their labels. The file was read and judged before these too, so a stack whose
	// file had come to be refused (rules made stricter by an update, an edit by hand, a file that no
	// longer parses) could not be stopped or removed any more (audit 2026-12-23). Away from the
	// folder: a file found there would be read after all.
	if (verb === 'down' || verb === 'restart' || verb === 'ps') {
		const named = ['compose', '-p', project, '--progress', 'plain'];
		if (verb === 'ps') {
			const r = await exec(DOCKER_BIN, [...named, 'ps', '--all', '--format', 'json'], {
				timeoutMs: 60_000,
				cwd: '/'
			});
			return { ok: true as const, output: r.stdout.slice(0, 256 * 1024) };
		}
		const args = verb === 'down' ? ['down', ...(removeVolumes ? ['-v'] : [])] : ['restart'];
		const code = await stream(
			DOCKER_BIN,
			[...named, ...args],
			ctx,
			30 * 60_000,
			undefined,
			undefined,
			'/'
		);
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
	// what makes containers binds the ports that name no address; the other verbs make none
	let override: string | undefined;
	let left: { open?: string[]; loopback?: string[] } = {};
	if (bind.override && (verb === 'up' || verb === 'create')) {
		// What Compose makes of the two files together is asked first: one that does not know
		// `!override` (it is newer than the oldest Compose still in use) puts the two lists one
		// after the other, and every port would be published twice.
		const together = await exec(DOCKER_BIN, [...files(true), 'config', '--format', 'json'], {
			timeoutMs: 60_000,
			cwd: dir,
			env,
			input: bind.override
		}).then(
			(r) => JSON.parse(r.stdout) as unknown,
			() => null
		);
		if (together !== null && bindLoopback(together).ports.length === 0) {
			override = bind.override;
			left = { loopback: named };
			for (const p of bind.ports)
				ctx.emit('log', {
					line: `${p.service}: port ${p.port} names no address and is bound to 127.0.0.1; write 0.0.0.0: before it to open it on every address`
				});
		} else {
			left = { open: named };
			for (const p of bind.ports)
				ctx.emit('log', {
					line: `!! ${p.service}: port ${p.port} names no address and is open on every address of the server, past the firewall. This Docker Compose is too old to bind it for you: write 127.0.0.1: before the port`
				});
		}
	}
	const args = verb === 'up' ? ['up', '-d', '--remove-orphans'] : [verb];
	const code = await stream(
		DOCKER_BIN,
		[...files(override !== undefined), ...args],
		ctx,
		30 * 60_000,
		env,
		override
	);
	if (code !== 0) {
		// half done: what each service is left in goes to the log and the error, so the panel
		// shows which ones run and which do not
		const ps = await exec(DOCKER_BIN, [...base, 'ps', '--all', '--format', 'json'], {
			timeoutMs: 60_000,
			cwd: dir,
			okCodes: [0, 1]
		}).catch(() => null);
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
