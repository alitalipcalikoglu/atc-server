// Compose projects and what a compose file may not ask for. Part of docker.ts, which everything imports.
import { setTimeout as sleep } from 'node:timers/promises';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { OpParams } from '../../../src/lib/shared/agent/ops.ts';
import { composeDangers } from '../../../src/lib/shared/compose-risk.ts';
import { exec } from '../exec.ts';
import { composeEnv } from '../registry-accounts.ts';
import {
	bindLoopback,
	projectStaysIn,
	rawDangers,
	refuse,
	resolvedConfig,
	strayPaths
} from './compose-judge.ts';
import { api, DOCKER_BIN, json } from './docker-engine.ts';
import { PASSING, pullAgain, pullPause } from './pull-retry.ts';
import { defineOp, type OpContext } from './registry.ts';
import { stream } from './stream.ts';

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

type ComposeParams = OpParams<'docker.compose'>;
type ComposeRun = {
	dir: string;
	/** Compose with the files of the project. */
	base: string[];
	/** Compose with the project named and no file. */
	byName: string[];
	/** `only`: the file comes on the standard input. `more`: a second file follows there. */
	files: (input: 'only' | 'more') => string[];
};

function composeRun({ project, dir, file, envFile }: ComposeParams): ComposeRun {
	const head = [
		'compose',
		'-p',
		project,
		'--project-directory',
		dir,
		...(envFile ? ['--env-file', `${dir}/${envFile}`] : [])
	];
	const plain = ['--progress', 'plain'];
	return {
		dir,
		base: [...head, '-f', `${dir}/${file}`, ...plain],
		byName: ['compose', '-p', project, ...plain],
		files: (input) =>
			input === 'only'
				? [...head, '-f', '-', ...plain]
				: [...head, '-f', `${dir}/${file}`, '-f', '-', ...plain]
	};
}

/** What the project has, running or not. */
async function composePs(byName: string[]) {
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

// What makes no container reads no file: Compose finds the containers, networks and volumes of
// the project by their labels. The file was read and judged before these too, so a stack whose
// file had come to be refused (rules made stricter by an update, an edit by hand, a file that no
// longer parses) could not be stopped or removed any more (audit 2026-12-23). With the project
// named and no file given, Compose reads none, not even one in the folder it is started in.
async function composeByName(
	{ project, dir, removeVolumes }: ComposeParams,
	verb: 'down' | 'restart',
	byName: string[],
	ctx: OpContext
) {
	if (verb === 'restart') {
		// before it is stopped, or a refused restart would leave the project down
		await projectStaysIn(project, dir);
	}
	const run = async (...args: string[]) => {
		const code = await stream(DOCKER_BIN, [...byName, ...args], ctx, 30 * 60_000);
		if (code !== 0)
			throw new AgentError('exec_failed', `docker compose ${verb} exited with ${code}`, { code });
	};
	if (verb === 'down') await run('down', ...(removeVolumes ? ['-v'] : []));
	else {
		await run('stop');
		// and again with nothing of the project running: a container that has the folder could
		// put a link there between the look and the start (security review of 1.68.11)
		await projectStaysIn(project, dir);
		await run('start');
	}
	return { ok: true as const, output: '' };
}

/** The file as Compose resolves it, judged: refused when it asks for what a stack may not have. */
async function judgedCompose(
	{ dir, file, envFile }: ComposeParams,
	base: string[],
	env: Record<string, string>
): Promise<{ parsed: unknown; text: string }> {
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
	return { parsed, text: cfg.stdout };
}

/** What Compose is started with: its files, and what comes on the standard input. */
async function composeSource(
	c: ComposeRun,
	parsed: unknown,
	bind: ReturnType<typeof bindLoopback>,
	makes: boolean,
	env: Record<string, string>,
	ctx: OpContext
): Promise<{
	from: string[];
	input: string | undefined;
	left: { open?: string[]; loopback?: string[] };
}> {
	const named = portNames(bind);
	const saysBound = (): void => {
		for (const p of bind.ports)
			ctx.emit('log', {
				line: `${p.service}: port ${p.port} names no address and is bound to 127.0.0.1; write 0.0.0.0: before it to open it on every address`
			});
	};
	// What is started is what was judged: the resolved file itself, handed to Compose on its
	// standard input. Compose used to read the file a second time for the start, so a container that
	// has the folder of its stack mounted could put another file there between the two readings
	// (audit 2026-12-23). A Compose that does not read its own resolved file back to the same
	// services (the hashes tell) is given the file as before.
	const hashes = (args: string[], input?: string) =>
		exec(DOCKER_BIN, [...args, 'config', '--hash', '*'], {
			timeoutMs: 60_000,
			cwd: c.dir,
			env,
			...(input === undefined ? {} : { input })
		}).then(
			(r) => r.stdout.trim().split('\n').sort().join('\n'),
			() => null
		);
	const [ofFile, ofModel] = await Promise.all([
		hashes(c.base),
		hashes(c.files('only'), JSON.stringify(parsed))
	]);
	const whole = ofFile !== null && ofFile !== '' && ofFile === ofModel;
	let input: string | undefined;
	let from = c.base;
	let left: { open?: string[]; loopback?: string[] } = {};
	if (whole) {
		// with the ports that name no address bound in it: nothing is left to a second file
		input = JSON.stringify(bind.model);
		from = c.files('only');
		if (makes && named.length) {
			left = { loopback: named };
			saysBound();
		}
	} else {
		ctx.emit('log', {
			line: 'this Docker Compose does not read its own resolved file back the same way: started from the file as it is'
		});
		if (bind.override && makes) {
			// What Compose makes of the two files together is asked first: one that does not know
			// `!override` (it is newer than the oldest Compose still in use) puts the two lists one
			// after the other, and every port would be published twice.
			const together = await exec(DOCKER_BIN, [...c.files('more'), 'config', '--format', 'json'], {
				timeoutMs: 60_000,
				cwd: c.dir,
				env,
				input: bind.override
			}).then(
				(r) => JSON.parse(r.stdout) as unknown,
				() => null
			);
			if (together !== null && bindLoopback(together).ports.length === 0) {
				input = bind.override;
				from = c.files('more');
				left = { loopback: named };
				saysBound();
			} else {
				left = { open: named };
				for (const p of bind.ports)
					ctx.emit('log', {
						line: `!! ${p.service}: port ${p.port} names no address and is open on every address of the server, past the firewall. This Docker Compose is too old to bind it: write 127.0.0.1: before the port, or update Docker Compose`
					});
			}
		}
	}
	return { from, input, left };
}

/** Brings the images; one the registry could not give at the moment is asked for again. */
async function composePull(
	missing: boolean | undefined,
	run: (args: string[], to?: OpContext) => Promise<number>,
	ctx: OpContext
): Promise<number> {
	// flags an older Compose does not know are left out: it says which ones it has
	const known = await exec(DOCKER_BIN, ['compose', 'pull', '--help'], { timeoutMs: 20_000 }).then(
		(r) => r.stdout + r.stderr,
		() => ''
	);
	// only what is missing, when the stack is merely started; one that cannot be told so brings
	// nothing here, and the start brings what is missing by itself
	if (missing && !known.includes('--policy')) return 0;
	const said: string[] = [];
	const heard: OpContext = {
		...ctx,
		emit: (event, data) => {
			const line = (data as { line?: unknown } | undefined)?.line;
			if (typeof line === 'string' && said.push(line) > 20) said.shift();
			ctx.emit(event, data);
		}
	};
	for (let turn = 0; ; turn++) {
		said.length = 0;
		const code = await run(
			[
				'pull',
				// what is built here is in no registry
				...(known.includes('--ignore-buildable') ? ['--ignore-buildable'] : []),
				...(missing ? ['--policy', 'missing'] : [])
			],
			heard
		);
		const wait = pullPause.ms[turn];
		if (code === 0 || wait === undefined || !said.some((l) => PASSING.test(l))) return code;
		ctx.emit('log', { line: pullAgain(wait) });
		await sleep(wait, undefined, { signal: ctx.signal });
	}
}

/** Half done: what each service is left in goes to the log and the error. */
async function composeFailed(
	verb: ComposeParams['verb'],
	code: number,
	makes: boolean,
	byName: string[],
	ctx: OpContext
): Promise<AgentError> {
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
	return new AgentError('exec_failed', `docker compose ${verb} exited with ${code}`, {
		code,
		services
	});
}

const portNames = (bind: ReturnType<typeof bindLoopback>): string[] =>
	bind.ports.map((p) => `${p.service} ${p.port}`).slice(0, 2000);

defineOp('docker.compose', async (params, ctx) => {
	const { verb, missing } = params;
	const c = composeRun(params);
	if (verb === 'ps') return composePs(c.byName);
	if (verb === 'down' || verb === 'restart') return composeByName(params, verb, c.byName, ctx);
	const env = await composeEnv();
	const { parsed, text } = await judgedCompose(params, c.base, env);
	const bind = bindLoopback(parsed);
	const named = portNames(bind);
	if (verb === 'config')
		return {
			ok: true as const,
			output: text.slice(0, 256 * 1024),
			...(named.length ? { loopback: named } : {})
		};
	// Nothing a build would do: the step is asked for before every start, most stacks have none
	const builds = Object.values(
		(parsed as { services?: Record<string, { build?: unknown }> }).services ?? {}
	).some((svc) => svc.build !== undefined && svc.build !== null);
	if (verb === 'build' && !builds) return { ok: true as const, output: '' };
	const makes = verb === 'up' || verb === 'create';
	const { from, input, left } = await composeSource(c, parsed, bind, makes, env, ctx);
	const run = (args: string[], to = ctx) =>
		stream(DOCKER_BIN, [...from, ...args], to, COMPOSE_LIMIT_MS, env, input, COMPOSE_IDLE_MS);
	const code =
		verb === 'pull'
			? await composePull(missing, run, ctx)
			: await run(verb === 'up' ? ['up', '-d', '--remove-orphans'] : [verb]);
	if (code !== 0) throw await composeFailed(verb, code, makes, c.byName, ctx);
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
