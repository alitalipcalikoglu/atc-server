import { describe, expect, it } from 'vitest';
import { exec } from './exec.ts';
import { withSignal } from './cancel.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

describe('exec', () => {
	it('captures stdout and exit code', async () => {
		const r = await exec('sh', ['-c', 'printf hi; exit 0']);
		expect(r).toEqual({ code: 0, stdout: 'hi', stderr: '' });
	});
	it('rejects non-zero exit with exec_failed and stderr detail', async () => {
		await expect(exec('sh', ['-c', 'echo bad >&2; exit 3'])).rejects.toMatchObject({
			code: 'exec_failed',
			detail: { code: 3, stderr: 'bad\n' }
		} satisfies Partial<AgentError>);
	});
	it('accepts listed ok codes', async () => {
		const r = await exec('sh', ['-c', 'exit 1'], { okCodes: [0, 1] });
		expect(r.code).toBe(1);
	});
	it('kills the whole process group on timeout', async () => {
		const t0 = Date.now();
		await expect(exec('sh', ['-c', 'sleep 30 & wait'], { timeoutMs: 300 })).rejects.toMatchObject({
			code: 'timeout'
		});
		expect(Date.now() - t0).toBeLessThan(5000);
	});
	it('passes a clean environment', async () => {
		const r = await exec('sh', ['-c', 'echo "$DATABASE_URL-$LANG"'], { env: {} });
		expect(r.stdout.trim()).toBe('-C.UTF-8');
	});

	it('stops a command when the op it runs for is cancelled, without being handed the signal', async () => {
		const ac = new AbortController();
		const started = Date.now();
		const run = withSignal(ac.signal, () => exec('sleep', ['5']));
		setTimeout(() => ac.abort(), 50);
		await expect(run).rejects.toMatchObject({ code: 'cancelled' });
		expect(Date.now() - started).toBeLessThan(2000);
		ac.abort();
		await expect(withSignal(ac.signal, () => exec('true', []))).rejects.toMatchObject({
			code: 'cancelled'
		});
	});
});
