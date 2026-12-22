import { asAccount, shellCommand, terminalPaused } from './terminal.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnection, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../server.ts';
import { responseFrame, serverFrame } from '../../../src/lib/shared/agent/protocol.ts';
import './terminal.ts';

const sock = join(tmpdir(), `atc-term-test-${process.pid}.sock`);
let server: Server;
beforeAll(async () => {
	server = await startServer({ socketPath: sock });
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('terminal ops over the socket', () => {
	it('opens a pty, streams output on attach, accepts input and closes', async () => {
		const c = createConnection(sock);
		c.setEncoding('utf8');
		const lines: string[] = [];
		let buf = '';
		c.on('data', (d: string) => {
			buf += d;
			let nl: number;
			while ((nl = buf.indexOf('\n')) >= 0) {
				lines.push(buf.slice(0, nl));
				buf = buf.slice(nl + 1);
			}
		});
		const send = (o: object) => c.write(JSON.stringify(o) + '\n');
		const waitFor = (pred: (l: string) => boolean, ms = 8000) =>
			new Promise<string>((res, rej) => {
				const t0 = Date.now();
				const iv = setInterval(() => {
					const hit = lines.find(pred);
					if (hit) {
						clearInterval(iv);
						res(hit);
					} else if (Date.now() - t0 > ms) {
						clearInterval(iv);
						rej(new Error('timeout; got ' + lines.join('|')));
					}
				}, 20);
			});
		await new Promise<void>((r) => c.once('connect', () => r()));
		send({ id: 'o', op: 'terminal.open', params: { cols: 80, rows: 24, cwd: tmpdir() } });
		const open = responseFrame.parse(JSON.parse(await waitFor((l) => l.includes('"id":"o"'))));
		if (!open.ok) throw new Error(open.error.message);
		const id = (open.result as { id: string }).id;
		send({ id: 'a', op: 'terminal.attach', params: { id } });
		send({
			id: 'i',
			op: 'terminal.input',
			params: { id, data: Buffer.from('echo ATC_$((1+1))\n').toString('base64') }
		});
		const out = await waitFor((l) => {
			const f = serverFrame.parse(JSON.parse(l));
			return (
				'event' in f &&
				f.id === 'a' &&
				Buffer.from((f.data as { data: string }).data, 'base64')
					.toString()
					.includes('ATC_2')
			);
		});
		expect(out).toBeTruthy();
		send({ id: 'r', op: 'terminal.resize', params: { id, cols: 100, rows: 30 } });
		await waitFor((l) => l.includes('"id":"r"'));
		send({ id: 'c', op: 'terminal.close', params: { id } });
		await waitFor((l) => l.includes('"id":"c"'));
		const done = responseFrame.parse(
			JSON.parse(await waitFor((l) => l.startsWith('{"id":"a","ok"')))
		);
		expect(done.ok).toBe(true);
		c.end();
	}, 15_000);
});

// regression (49ah): a caller that stopped reading let the pty's output pile up in the agent
describe('terminal output to a lagging caller', () => {
	it('stops reading the pty while the caller lags and goes on once it reads again', async () => {
		const c = createConnection(sock);
		c.setEncoding('utf8');
		let buf = '';
		let tail = '';
		let openId = '';
		c.on('data', (d: string) => {
			buf += d;
			let nl: number;
			while ((nl = buf.indexOf('\n')) >= 0) {
				const f = JSON.parse(buf.slice(0, nl)) as {
					id: string;
					result?: { id: string };
					data?: { data: string };
				};
				buf = buf.slice(nl + 1);
				if (f.id === 'o' && f.result) openId = f.result.id;
				if (f.id === 'a' && f.data)
					tail = (tail + Buffer.from(f.data.data, 'base64').toString()).slice(-200);
			}
		});
		const send = (o: object) => c.write(JSON.stringify(o) + '\n');
		const until = async (pred: () => boolean, ms = 10_000) => {
			const t0 = Date.now();
			while (!pred()) {
				if (Date.now() - t0 > ms) throw new Error('timeout');
				await new Promise((r) => setTimeout(r, 20));
			}
		};
		await new Promise<void>((r) => c.once('connect', () => r()));
		send({ id: 'o', op: 'terminal.open', params: { cols: 80, rows: 24, cwd: tmpdir() } });
		await until(() => openId !== '');
		send({ id: 'a', op: 'terminal.attach', params: { id: openId } });
		send({
			id: 'i',
			op: 'terminal.input',
			params: {
				id: openId,
				data: Buffer.from(
					"head -c 6000000 /dev/zero | tr '\\0' a; echo; echo END_$((2+3))\n"
				).toString('base64')
			}
		});
		// the caller reads nothing while the output comes
		c.pause();
		try {
			await until(() => terminalPaused(openId));
			expect(tail).not.toContain('END_5');
			c.resume();
			await until(() => tail.includes('END_5'), 20_000);
			expect(terminalPaused(openId)).toBe(false);
			send({ id: 'c', op: 'terminal.close', params: { id: openId } });
		} finally {
			c.destroy();
		}
	}, 40_000);
});

// review (whole-project analysis): a shell opened for an account kept root's group
describe('asAccount', () => {
	it('starts the program through setpriv with the groups of the account', () => {
		expect(asAccount({ file: '/bin/zsh', args: ['-l'] }, { name: 'shop', gid: 1001 })).toEqual({
			file: '/usr/bin/setpriv',
			args: ['--reuid=shop', '--regid=1001', '--init-groups', '--', '/bin/zsh', '-l']
		});
	});
});

describe('shellCommand', () => {
	it('runs the account login shell on the host and docker exec inside a container', () => {
		expect(shellCommand({ shell: '/bin/zsh', uid: 1000 }, undefined)).toEqual({
			file: '/bin/zsh',
			args: ['-l'],
			shell: '/bin/zsh'
		});
		expect(shellCommand({ shell: '/usr/sbin/nologin', uid: 1001 }, undefined).file).toBe(
			'/bin/bash'
		);
		expect(shellCommand({ shell: '/usr/sbin/nologin', uid: 1001 }, undefined, true).args[0]).toBe(
			'--rcfile'
		);
		const inside = shellCommand({ shell: '/bin/bash', uid: 0 }, 'abc123');
		expect(inside.file).toBe('/usr/bin/docker');
		expect(inside.args.slice(0, 3)).toEqual(['exec', '-it', 'abc123']);
	});
});
