// A service action on the real systemd (agent: service.action). A unit that takes its time to stop
// was reported as failed while systemd went on and stopped it; a unit that cannot start has to be
// an error with systemd's own reason (audit 2026-12-23). Root and systemd; two units of the test's
// own under /run, removed again.
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getOp } from '../agent/src/ops/registry.js';
import '../agent/src/ops/services.js';
import { needs } from './lib.js';

const ready = process.getuid?.() === 0 && existsSync('/run/systemd/system');
needs(ready, 'service-action.real: skipped, it needs root and systemd');

const slow = `atc-real-slow-${process.pid}.service`;
const broken = `atc-real-broken-${process.pid}.service`;
const fileOf = (unit: string): string => `/run/systemd/system/${unit}`;
const systemctl = (...args: string[]): string => {
	try {
		return execFileSync('systemctl', args, { encoding: 'utf8' }).trim();
	} catch (err) {
		const out = (err as { stdout?: unknown }).stdout;
		return typeof out === 'string' ? out.trim() : '';
	}
};

describe.skipIf(!ready)('a service action on the real systemd', () => {
	beforeAll(() => {
		writeFileSync(
			fileOf(slow),
			'[Service]\nExecStart=/bin/sleep 600\nExecStop=/bin/sleep 4\nTimeoutStopSec=30\n'
		);
		writeFileSync(fileOf(broken), '[Service]\nType=oneshot\nExecStart=/bin/false\n');
		systemctl('daemon-reload');
	});
	afterAll(() => {
		systemctl('stop', slow, broken);
		systemctl('reset-failed', slow, broken);
		rmSync(fileOf(slow), { force: true });
		rmSync(fileOf(broken), { force: true });
		systemctl('daemon-reload');
	});
	const op = getOp('service.action')!;
	const act = (name: string, action: string) =>
		op.handler(op.params.parse({ name, action }) as never, {
			id: 't',
			emit: () => {},
			signal: new AbortController().signal
		}) as Promise<{ active: string; pending?: boolean }>;

	it('waits for a unit that takes its time to stop and says what it became', async () => {
		expect(await act(slow, 'start')).toMatchObject({ active: 'active' });
		const started = Date.now();
		const stopped = await act(slow, 'stop');
		expect(stopped.pending).toBeUndefined();
		expect(stopped.active).toBe('inactive');
		// its own stop command ran to its end: nothing was cut short
		expect(Date.now() - started).toBeGreaterThanOrEqual(3500);
		expect(systemctl('is-active', slow)).toBe('inactive');
	}, 60_000);

	it('makes an error of a unit that cannot start, with the reason systemd gives', async () => {
		await expect(act(broken, 'start')).rejects.toMatchObject({
			code: 'exec_failed',
			detail: { unit: broken, result: 'exit-code' }
		});
	}, 60_000);

	it('says "not found" for a unit that is not there', async () => {
		await expect(act(`atc-real-none-${process.pid}.service`, 'restart')).rejects.toMatchObject({
			code: 'not_found'
		});
	});
});
