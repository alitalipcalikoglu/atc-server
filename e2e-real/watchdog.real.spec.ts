// The watchdog on the real systemd (install/watchdog.mjs): a unit whose process is stopped where
// it stands (SIGSTOP, as a loop that hangs) is ended after three looks and started again by its
// own rule; one that answers is left alone. Root and systemd; a unit of its own that is removed.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { askAgent, MISSES, round, unitLook } from '../install/watchdog.mjs';
import { needs } from './lib.js';

const ready = existsSync('/run/systemd/system') && process.getuid?.() === 0;
needs(ready, 'watchdog.real: skipped, it needs root and systemd');

const unit = `atc-real-watchdog-${process.pid}.service`;
const sh = (cmd: string, ...args: string[]): string =>
	execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const mainPid = (): number => Number(sh('systemctl', 'show', '-p', 'MainPID', '--value', unit));

describe.skipIf(!ready)('a process that hangs', () => {
	let dir: string;
	let socket: string;
	beforeAll(async () => {
		dir = await mkdtemp('/run/atc-real-wd-');
		socket = join(dir, 'agent.sock');
		// answers every line with a line, as the agent does
		const server = `const fs=require('fs');try{fs.unlinkSync(${JSON.stringify(socket)})}catch{};require('net').createServer(s=>s.on('data',()=>s.write('{"ok":true}\\n'))).listen(${JSON.stringify(socket)})`;
		sh(
			'systemd-run',
			'--unit',
			unit,
			'-p',
			'Restart=always',
			'-p',
			'RestartSec=1',
			process.execPath,
			'-e',
			server
		);
	});
	afterAll(async () => {
		try {
			sh('systemctl', 'stop', unit);
		} catch {
			/* gone */
		}
		await rm(dir, { recursive: true, force: true });
	});

	it('is ended after three looks and comes back, and one that answers is left alone', async () => {
		const ask = () => askAgent(socket, 1500);
		await expect.poll(ask, { timeout: 15_000 }).toBe('answered');
		const o = {
			stateFile: join(dir, 'misses.json'),
			lastFile: join(dir, 'last.json'),
			settleSec: 0
		};
		const targets = [{ unit, ask }];
		const first = mainPid();
		// answers: any number of looks change nothing
		for (let look = 0; look < MISSES + 1; look++) expect(await round(targets, o)).toEqual([]);
		expect(mainPid()).toBe(first);

		process.kill(first, 'SIGSTOP');
		expect((await unitLook(unit)).active).toBe(true);
		for (let look = 1; look < MISSES; look++) expect(await round(targets, o)).toEqual([]);
		expect(mainPid()).toBe(first);
		expect(await round(targets, o)).toEqual([unit]);
		// started again by the unit's own rule, and it answers
		await expect.poll(mainPid, { timeout: 20_000 }).not.toBe(first);
		await expect.poll(mainPid, { timeout: 20_000 }).toBeGreaterThan(0);
		await expect.poll(ask, { timeout: 20_000 }).toBe('answered');
		expect(sh('systemctl', 'show', '-p', 'NRestarts', '--value', unit)).toBe('1');
	}, 90_000);
});
