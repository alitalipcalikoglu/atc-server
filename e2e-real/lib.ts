// What the real backup and restore suites share: the panel's config and database pointed at a
// throw-away folder, the real agent without the web server, and small helpers on the host.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Db } from '#lib/server/db/index.js';
import type { OpName, OpParams, OpResult } from '#lib/shared/agent/ops.js';

export const SOCKET = process.env.AGENT_SOCKET ?? '/run/atc-server/agent.sock';
export const PANEL_ENV = '/etc/atc-server/panel.env';
/**
 * The key for what a suite writes. Where a panel is installed its panel.env goes with every backup,
 * and a restore reads the secrets with the key in there.
 */
export function keyHere(): string {
	const env = existsSync(PANEL_ENV) ? readFileSync(PANEL_ENV, 'utf8') : '';
	return /^APP_KEY=["']?([^"'\s]+)/m.exec(env)?.[1] ?? randomBytes(32).toString('base64');
}
/** The panel under test: its data folder, its key and its database; a suite may switch them. */
export type State = { dataDir: string; appKey: string; db: Db | null };

/** `config` with DATA_DIR, APP_KEY and the database read from `state` at each use. */
export function configOf<C extends object>(actual: C, state: State): C {
	return Object.defineProperties(
		{ ...actual, AGENT_SOCKET: SOCKET },
		{
			APP_KEY: { get: () => state.appKey, enumerable: true },
			DATA_DIR: { get: () => state.dataDir, enumerable: true },
			DATABASE_URL: { get: () => `${state.dataDir}/panel.db`, enumerable: true }
		}
	);
}

/**
 * The real agent for everything but the web server: the Caddy config is built from the whole panel
 * database and replaces the server's own, and the certificate sync removes every pair it is not
 * given. From a test's database that would take every real site of the server offline.
 */
export function withoutCaddy(
	actual: {
		call: <N extends OpName>(op: N, params: OpParams<N>, opts?: never) => Promise<OpResult<N>>;
	},
	calls: { op: string; params: unknown }[]
) {
	const call = <N extends OpName>(
		op: N,
		params: OpParams<N>,
		opts?: never
	): Promise<OpResult<N>> => {
		if (!op.startsWith('caddy.')) return actual.call(op, params, opts);
		calls.push({ op, params });
		return Promise.resolve({ ok: true, warnings: [] } as unknown as OpResult<N>);
	};
	return { call };
}

/**
 * The agent's operations of this checkout, run in this process: a
 * suite that needs nothing else of the installed agent tests the code as it is here.
 */
export async function checkoutAgent(): Promise<AgentLike> {
	const { getOp } = await import('../agent/src/ops/registry.js');
	// (by the agent's own list: a file named here stopped defining half its operations when it was split)
	await import('../agent/src/ops/all.js');
	const call = (async (
		op: OpName,
		params: unknown,
		opts: { onEvent?: OnEvent; signal?: AbortSignal } = {}
	) => {
		const def = getOp(op);
		if (!def) throw new Error(`no operation ${op} here`);
		const ctx = {
			id: op,
			emit: (event: string, data: unknown) => opts.onEvent?.(event, data),
			signal: opts.signal ?? new AbortController().signal
		};
		return def.result.parse(await def.handler(def.params.parse(params) as never, ctx));
	}) as AgentLike['call'];
	return { call };
}
type OnEvent = (event: string, data: unknown) => void;

/**
 * One operation of this checkout, run in this process as root would run it in the agent. The suite
 * imports the file that defines it; what the operation logs goes to `lines`.
 */
export async function runOp<N extends OpName>(
	name: N,
	params: OpParams<N>,
	lines: string[] = []
): Promise<OpResult<N>> {
	const { getOp } = await import('../agent/src/ops/registry.js');
	const def = getOp(name);
	if (!def) throw new Error(`no operation ${name} here`);
	const ctx = {
		id: name,
		emit: (_event: string, data: unknown) => {
			const line = (data as { line?: unknown } | null)?.line;
			if (typeof line === 'string') lines.push(line);
		},
		signal: new AbortController().signal
	};
	return def.result.parse(await def.handler(def.params.parse(params) as never, ctx)) as OpResult<N>;
}

export const docker = (...args: string[]) =>
	execFileSync('docker', args, {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		maxBuffer: 64 * 1024 * 1024
	}).trim();

export const quietly = (work: () => unknown) => {
	try {
		work();
	} catch {
		// already gone
	}
};

/** Every file, folder and link under `dir`: its content hash or link target, by relative path. */
export function tree(dir: string, prefix = ''): Record<string, string> {
	const out: Record<string, string> = {};
	for (const name of readdirSync(join(dir, prefix)).sort()) {
		const rel = join(prefix, name);
		const st = lstatSync(join(dir, rel));
		if (st.isSymbolicLink()) out[rel] = `link ${readlinkSync(join(dir, rel))}`;
		else if (st.isDirectory()) Object.assign(out, { [rel]: 'dir' }, tree(dir, rel));
		else
			out[rel] = createHash('sha256')
				.update(readFileSync(join(dir, rel)))
				.digest('hex');
	}
	return out;
}

/**
 * Says what a suite that cannot run here is missing, and stops the run where every suite has to
 * run. A missing root, socket or restic made a suite skip itself with a line of warning: when the
 * path of the socket or of restic changed, backup, restore and full-disk tests stayed green
 * without running. CI sets `ATC_REAL_REQUIRED=1`; a run by hand skips as before.
 */
export function needs(ready: boolean, missing: string): boolean {
	if (ready) return true;
	if (process.env.ATC_REAL_REQUIRED === '1') throw new Error(`required and not run: ${missing}`);
	console.warn(missing);
	return false;
}

/** A step both a stand-in and the real thing are taken through, and what of its answer has to agree. */
export type AgentStep = [
	op: OpName,
	params: Record<string, unknown>,
	show?: (answer: never) => unknown
];
/** What each step was answered or refused with, one line a step. */
export async function answersOf(agent: AgentLike, steps: AgentStep[]): Promise<string[]> {
	const out: string[] = [];
	for (const [op, params, show = () => 'ok'] of steps) {
		const said = await agent.call(op, params as never).then(
			(a) => JSON.stringify(show(a as never)),
			(e: unknown) => `refused: ${String((e as { code?: unknown }).code)}`
		);
		out.push(`${op} ${JSON.stringify(params)}: ${said}`);
	}
	return out;
}

/** The panel's own build of Caddy, as scripts/caddy-build.sh made it; null where none was made. */
const built = process.env.ATC_CADDY_FILTER ?? '/usr/local/bin/caddy-filter';
export const FILTER_BIN = existsSync(built) ? built : null;
