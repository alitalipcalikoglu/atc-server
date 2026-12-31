// What the apps write, as pm2 keeps it.
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { ANSWER_BYTES, cutLine, newestThatFit } from '../answer-fit.ts';
import { exec } from '../exec.ts';
import { gapLine, LineMeter } from '../output-flow.ts';
import {
	type Bus,
	call,
	cb2,
	connect,
	type Description,
	toProcess,
	withTimeout
} from '../pm2-client.ts';
import { defineOp, type OpContext } from './registry.ts';
import { stat } from 'node:fs/promises';

/** The last lines of a file; with `from`, only of what was written after that many bytes. */
export async function tailLines(file: string | null, lines: number, from = 0): Promise<string[]> {
	if (!file) return [];
	const size = from > 0 ? ((await stat(file).catch(() => null))?.size ?? 0) : 0;
	// smaller than it was: the log was rotated since, so everything in it is new
	const args = from > 0 && size >= from ? ['-c', `+${from + 1}`] : ['-n', String(lines)];
	const r = await exec('tail', [...args, '--', file], {
		okCodes: [0, 1],
		maxOutputBytes: 16 * 1024 * 1024
	}).catch(() => null);
	return r
		? r.stdout
				.split('\n')
				.filter((l) => l.length > 0)
				.slice(-lines)
		: [];
}

defineOp('pm2.logs', async ({ name, lines, sinceStart }) => {
	const [d] = (await call('describe', (a) => cb2<Description[]>((cb) => a.describe(name, cb)))).map(
		toProcess
	);
	if (!d) throw new AgentError('not_found', `pm2 process ${name} not found`);
	const [out, err] = await Promise.all([
		tailLines(d.outLog, lines),
		tailLines(d.errLog, lines, sinceStart ? errLogStart.get(name) : 0)
	]);
	// both lists in one answer: each gets half of the room, the newest lines of each
	return {
		out: newestThatFit(out.map(cutLine), ANSWER_BYTES / 2),
		err: newestThatFit(err.map(cutLine), ANSWER_BYTES / 2)
	};
});

defineOp('pm2.follow', async ({ name }, ctx: OpContext) => {
	const a = await connect();
	const bus = await withTimeout(
		cb2<Bus>((cb) => a.launchBus(cb)),
		10_000,
		'launchBus'
	);
	return new Promise((resolve) => {
		const nameOf = (packet: unknown) => (packet as { process?: { name?: string } })?.process?.name;
		// `name` alone or every `name:<entry>` process of an app started from an ecosystem file
		const forName = (packet: unknown) => {
			const n = nameOf(packet);
			return n === name || (typeof n === 'string' && n.startsWith(`${name}:`));
		};
		// pm2 hands its lines on as they come and cannot be told to wait: they are measured
		type Followed = { stream: 'out' | 'err' | 'event'; line: string; at: string; process?: string };
		const meter = new LineMeter<Followed>(
			(l) => ctx.emit('log', l),
			(n) => ({ stream: 'err', line: gapLine(n), at: new Date().toISOString() })
		);
		const emit = (stream: Followed['stream'], line: string, packet: unknown) =>
			meter.push({ stream, line, at: new Date().toISOString(), process: nameOf(packet) });
		bus.on(
			'log:out',
			(p) => forName(p) && emit('out', String((p as { data: string }).data).replace(/\n$/, ''), p)
		);
		bus.on(
			'log:err',
			(p) => forName(p) && emit('err', String((p as { data: string }).data).replace(/\n$/, ''), p)
		);
		bus.on(
			'process:event',
			(p) =>
				forName(p) &&
				emit(
					'event',
					`${(p as { event: string }).event}${(p as { manually?: boolean }).manually ? ' (manual)' : ''}`,
					p
				)
		);
		const stop = () => {
			try {
				bus.close();
			} catch {
				/* ignore */
			}
			meter.flush();
			resolve({ ended: true as const });
		};
		bus.on('pm2:kill', stop);
		ctx.signal.addEventListener('abort', stop, { once: true });
	});
});

/** Where the error log of a process ended when it was last started here: what follows is of this start. */
export const errLogStart = new Map<string, number>();
