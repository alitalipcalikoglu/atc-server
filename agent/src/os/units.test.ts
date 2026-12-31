import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const ran = vi.hoisted((): string[][] => []);
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, args: string[], options?: { okCodes?: number[] }) => {
		ran.push([cmd, ...args, `ok:${options?.okCodes?.join('') ?? '0'}`]);
		return Promise.reject(new Error('systemctl is not here'));
	}
}));
const { activeState, forgetStarts, isActive, parseShow, parseShows, putUnitFiles, showUnits } =
	await import('./units.ts');

it('asks once for all units and goes on when systemd knows none of them', async () => {
	await forgetStarts();
	expect(ran).toEqual([]);
	await expect(forgetStarts('ssh.service', 'ssh.socket')).resolves.toBeUndefined();
	// 1: a unit that was never loaded, which has no starts to forget
	expect(ran).toEqual([['systemctl', 'reset-failed', '--', 'ssh.service', 'ssh.socket', 'ok:01']]);
});

// regression: systemd failed to read the new limit once, and as the file already said the same at every
// later start, it was never asked again
it('has systemd read a unit file it was not told of, at the next start too', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-units-'));
	try {
		const unread = join(dir, 'run/unread');
		const file = join(dir, 'x.service.d/a.conf');
		let works = false;
		const reload = vi.fn(() => (works ? Promise.resolve() : Promise.reject(new Error('timeout'))));
		const put = (text = 'one') => putUnitFiles({ [file]: text }, { reload, unread });
		await expect(put()).rejects.toThrow('timeout');
		expect(readFileSync(file, 'utf8')).toBe('one');
		works = true;
		expect(await put()).toBe(true);
		expect(existsSync(unread)).toBe(false);
		expect(await put()).toBe(false);
		expect(reload).toHaveBeenCalledTimes(2);
		expect(await put('two')).toBe(true);
		expect(readdirSync(join(dir, 'x.service.d'))).toEqual(['a.conf']);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

const SOURCES = new URL('..', import.meta.url).pathname;
function sources(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory()
			? sources(join(dir, e.name))
			: e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')
				? [join(dir, e.name)]
				: []
	);
}
/** A `systemctl` call that starts a unit: by its verb, by `enable --now`, or with the caller's verb. */
const STARTS =
	/systemctl.*(\[\s*'(start|restart|try-restart)'|\? 'restart' : 'start'|'enable', '--now'|\[action,)/;
const FORGETS = /forgetStarts\(|'reset-failed'/;

// systemd refuses the sixth start of a unit in ten seconds and leaves it down. Every start the agent
// makes is somebody's order (a setting saved, a button), so each one forgets the count first.
it('no unit is started without forgetting its earlier starts', () => {
	const bare: string[] = [];
	for (const file of sources(SOURCES)) {
		const lines = readFileSync(file, 'utf8').split('\n');
		lines.forEach((line, i) => {
			if (!STARTS.test(line)) return;
			if (!lines.slice(Math.max(0, i - 12), i + 1).some((l) => FORGETS.test(l)))
				bare.push(`${file.slice(SOURCES.length)}:${i + 1}`);
		});
	}
	expect(bare).toEqual([]);
});

it('finds the starts it guards', () => {
	for (const line of [
		"await exec('systemctl', ['restart', unit], { timeoutMs: 30_000 });",
		"await systemctl([changed ? 'restart' : 'start', DNS_UNIT]);",
		"await step('systemctl', ['enable', '--now', 'docker'], { timeoutMs: 120_000 });",
		"await systemctl(['start', '--no-block', name]);",
		"await exec('systemctl', [action, '--', unit], { env });"
	])
		expect(STARTS.test(line), line).toBe(true);
	for (const line of [
		"await systemctl(['disable', '--now', WG_UNIT], [0, 1, 5]);",
		"await exec('systemctl', ['stop', TIMER], { timeoutMs: 30_000 });",
		"await exec('systemctl', ['is-active', 'fail2ban'], { okCodes: [0, 3, 4] });"
	])
		expect(STARTS.test(line), line).toBe(false);
});

describe('what systemd prints of units', () => {
	it('is read key by key; a value keeps what follows its first "="', () => {
		expect(parseShow('Id=ssh.service\nExecStart=a=b\nTimezone=Europe/Istanbul \n=x\n')).toEqual({
			Id: 'ssh.service',
			ExecStart: 'a=b',
			Timezone: 'Europe/Istanbul'
		});
	});

	it('is one block for each unit', async () => {
		const out = 'Id=a.service\nActiveState=active\n\nId=b.service\nActiveState=failed\n';
		expect(parseShows(out)).toEqual([
			{ Id: 'a.service', ActiveState: 'active' },
			{ Id: 'b.service', ActiveState: 'failed' }
		]);
		expect(parseShows('')).toEqual([]);
		// without a name systemd would answer for itself
		ran.length = 0;
		expect(await showUnits([], ['Id'])).toEqual([]);
		expect(ran).toEqual([]);
		await expect(showUnits(['a.service'], ['Id', 'Result'])).rejects.toThrow();
		expect(ran[0]?.slice(0, 6)).toEqual([
			'systemctl',
			'show',
			'-p',
			'Id,Result',
			'--',
			'a.service'
		]);
	});
});

// regression: an unknown unit was an error in two places and "does not run" in the others; a systemd
// that did not answer was "does not run" in one
it('takes only 3 and 4 for a unit that does not run', async () => {
	for (const ask of [isActive, activeState]) {
		ran.length = 0;
		await expect(ask('ssh.service')).rejects.toThrow('not here');
		expect(ran).toEqual([['systemctl', 'is-active', 'ssh.service', 'ok:034']]);
	}
});
