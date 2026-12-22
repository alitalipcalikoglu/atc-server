import { afterEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ systemd: 0 }));
/** systemd-run as its versions behave: the option exists from 254 on, 259 replaces by default. */
vi.mock('./exec.ts', async (orig) => ({
	...(await orig<typeof import('./exec.ts')>()),
	exec: (_cmd: string, args: string[]) => {
		const option = args.includes('--expand-environment=no');
		if (option && host.systemd < 254) return Promise.reject(new Error('unrecognized option'));
		const text = args.at(-1)!;
		const replaced = host.systemd >= 259 && !option;
		return Promise.resolve({
			code: 0,
			stdout: replaced ? text.replace(/\$\{[^}]*\}/g, '') : text,
			stderr: ''
		});
	}
}));
const { chooseExpansion } = await import('./worker-process.ts');
const { keepArguments, workerCommand } = await import('./worker.ts');
afterEach(() => keepArguments([]));

// found by the operating system runs in CI (Ubuntu 26.04): systemd-run emptied every ${…} of a
// script, so private submodules were never fetched
describe('chooseExpansion', () => {
	const args = () => workerCommand('bash', ['-c', 'x']).args;
	it.each([
		[249, false],
		[252, false],
		[255, true],
		[259, true]
	])('systemd %i: passes the option only where it is known (%s)', async (version, used) => {
		host.systemd = version;
		await chooseExpansion();
		expect(args().includes('--expand-environment=no')).toBe(used);
	});
});
