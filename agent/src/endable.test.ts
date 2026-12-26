import { spawn } from 'node:child_process';
import { expect, it } from 'vitest';
import { endable, type Ending } from './endable.ts';

/** A shell with a child of its own; says `ready` when its trap stands. */
const start = (trap: string) => {
	const child = spawn('sh', ['-c', `${trap}; echo ready; while :; do sleep 0.05; done`], {
		detached: true,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	const ready = new Promise<void>((done) => child.stdout.once('data', () => done()));
	const gone = new Promise<NodeJS.Signals | number | null>((done) =>
		child.once('close', (code, signal) => done(signal ?? code))
	);
	return { child, ready, gone };
};

it('ends a command that hears it, and says why', async () => {
	const { child, ready, gone } = start('trap "exit 7" TERM');
	const heard: Ending[] = [];
	const e = endable(child, { onEnding: (why) => heard.push(why) });
	await ready;
	expect(e.why).toBeNull();
	e.end();
	e.end('timeout');
	expect(await gone).toBe(7);
	expect([e.why, heard]).toEqual(['ended', ['ended']]);
	e.over();
});

it('kills one that does not, for the time limit too', async () => {
	const { child, ready, gone } = start('trap "" TERM');
	await ready;
	const e = endable(child, { timeoutMs: 20, graceMs: 50, letGoMs: null });
	expect(await gone).toBe('SIGKILL');
	expect(e.why).toBe('timeout');
	e.over();
});

it('hears a cancel that came before it listened', async () => {
	const { child, ready, gone } = start('trap "exit 7" TERM');
	await ready;
	const stop = new AbortController();
	stop.abort();
	const e = endable(child, { signal: stop.signal });
	expect(e.why).toBe('cancelled');
	expect(await gone).toBe(7);
	e.over();
});

it('lets one go that takes no signal, and leaves nothing behind once it is over', async () => {
	// no process of its own: a signal to it reaches nobody, as with one stuck in the kernel
	const calls: string[] = [];
	const child = {
		pid: undefined,
		stdout: { destroy: () => calls.push('stdout') },
		stderr: null,
		unref: () => calls.push('unref')
	} as never;
	await new Promise<void>((done) =>
		endable(child, { graceMs: 5, letGoMs: 5, onLetGo: done }).end()
	);
	expect(calls).toEqual(['stdout', 'unref']);

	const stop = new AbortController();
	const e = endable(child, { signal: stop.signal, timeoutMs: 10 });
	e.over();
	stop.abort();
	await new Promise((r) => setTimeout(r, 30));
	expect(e.why).toBeNull();
});
