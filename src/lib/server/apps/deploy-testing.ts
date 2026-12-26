// What the tests of a deploy share: an agent that records its calls and fails where it is told to, and
// the answers of a health check.
import { retryPause } from '#lib/server/platform/retry.js';
import type { AgentLike } from '#lib/server/agent/client.js';

/**
 * Records calls; `fail` makes one op throw, `stepFail` makes the named job step fail.
 * `crash`: the new release's process dies after its start; `both`: the previous one's too.
 */
export function fakeAgent(
	opts: {
		stepFail?: string;
		crash?: boolean | 'both';
		missing?: string;
		/** What a step writes to its error stream. */
		says?: Record<string, string[]>;
		/** The pm2 processes there before the deploy; the app's own by default. */
		running?: string[];
	} = {}
) {
	const calls: { op: string; params: unknown }[] = [];
	const agent: AgentLike = {
		call: ((
			op: string,
			params: Record<string, unknown>,
			o?: { onEvent?: (e: string, d: unknown) => void }
		) => {
			calls.push({ op, params });
			if (op === 'fs.stat' && params.path === opts.missing)
				return Promise.reject(new Error('not found'));
			if (op === 'job.runSteps') {
				const steps = params.steps as { name: string }[];
				const results = [];
				let ok = true;
				for (const s of steps) {
					if (!ok) {
						results.push({ name: s.name, code: null, ms: 0, status: 'skipped' });
						continue;
					}
					o?.onEvent?.('log', {
						step: s.name,
						stream: 'out',
						line: s.name === 'commit' ? 'abc123' : `ran ${s.name}`
					});
					for (const line of opts.says?.[s.name] ?? [])
						o?.onEvent?.('log', { step: s.name, stream: 'err', line });
					const failed = s.name === opts.stepFail;
					results.push({
						name: s.name,
						code: failed ? 1 : 0,
						ms: 5,
						status: failed ? 'failed' : 'ok'
					});
					if (failed) ok = false;
				}
				return Promise.resolve({ ok, steps: results });
			}
			if (op === 'pm2.start') return Promise.resolve({ ok: true, processes: [] });
			if (op === 'net.listener') return Promise.resolve({ listening: 1, strangers: [] });
			// what ran before the deploy, and what it started since
			if (op === 'pm2.list')
				return Promise.resolve({
					processes: [
						...new Set([
							...(opts.running ?? ['app-shop']),
							...calls
								.filter((c) => c.op === 'pm2.start')
								.map((c) => (c.params as { name: string }).name)
						])
					].map((name) => ({ name, status: 'online' }))
				});
			if (op === 'pm2.describe')
				return Promise.resolve({
					processes:
						opts.crash === 'both' ||
						(opts.crash && calls.filter((c) => c.op === 'pm2.start').length === 1)
							? [{ name: params.name, status: 'errored', restarts: 16, unstableRestarts: 16 }]
							: [{ name: params.name, status: 'online', restarts: 0, unstableRestarts: 0 }]
				});
			if (op === 'pm2.logs')
				return Promise.resolve({ out: [], err: ["Error: Cannot find module '.prisma/client'"] });
			if (op === 'fs.extract') return Promise.resolve({ ok: true, entries: 3, bytes: 10 });
			return Promise.resolve({ ok: true });
		}) as AgentLike['call']
	};
	return { agent, calls };
}

retryPause.ms = 0;

export const okFetch = (() =>
	Promise.resolve(new Response('ok', { status: 200 }))) as unknown as typeof fetch;
export const downFetch = (() =>
	Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch;
export const statusFetch = (status: number) =>
	(() => Promise.resolve(new Response('x', { status }))) as unknown as typeof fetch;
/** Down until the process has been started `n` times (the release gone back to answers). */
export const upAfterStarts = (calls: { op: string }[], n: number) =>
	((...a: Parameters<typeof fetch>) =>
		calls.filter((c) => c.op === 'pm2.start').length >= n
			? okFetch(...a)
			: downFetch(...a)) as typeof fetch;
