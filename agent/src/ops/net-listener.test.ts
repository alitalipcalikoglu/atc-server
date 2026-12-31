import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { listenersIn, listenersOn, nameOf, strangersOn, withChildren } from './net-listener.ts';
import { parentIn } from '../proc-stat.ts';

const TABLE = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:0FA1 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 11 1 0 100 0 0 10 0
   1: 0100007F:0FA1 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1002        0 12 1 0 100 0 0 10 0
   2: 00000000:0050 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 13 1 0 100 0 0 10 0
`;
const failing = (code: string) => Object.assign(new Error(code), { code });

describe('who listens on a port', () => {
	it('is the owner of the listening socket, not of a connection to it', () => {
		expect(listenersIn(TABLE, 4001)).toEqual([{ uid: 1001, inode: '11' }]);
		expect(listenersIn(TABLE, 80)).toEqual([{ uid: 0, inode: '13' }]);
		expect(listenersIn(TABLE, 4002)).toEqual([]);
		expect(listenersIn('', 4001)).toEqual([]);
	});
	it('has the name of the account, or its number', () => {
		const passwd = 'root:x:0:0::/root:/bin/bash\napp-shop:x:1001:1001::/srv:/bin/false\n';
		expect(nameOf(passwd, 1001)).toBe('app-shop');
		expect(nameOf(passwd, 7)).toBe('7');
	});
	// regression: a table that could not be read counted as an empty one
	it('is not known when a table cannot be read; a kernel without IPv6 has only one', async () => {
		const read = (v4: string | Error, v6: string | Error) => (path: string) => {
			const r = path.endsWith('6') ? v6 : v4;
			return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
		};
		expect(await listenersOn(4001, read(TABLE, failing('ENOENT')))).toHaveLength(1);
		expect(await listenersOn(4001, read(TABLE, TABLE))).toHaveLength(2);
		await expect(listenersOn(4001, read(TABLE, failing('EACCES')))).rejects.toThrow('EACCES');
		await expect(listenersOn(4001, read(failing('ENOENT'), TABLE))).rejects.toThrow('ENOENT');
	});
	it('counts what a process started as its own', () => {
		expect(parentIn('12 (node (a) b) S 7 12 12 0')).toBe(7);
		const parents = new Map([
			[30, 20],
			[20, 10],
			[40, 1]
		]);
		expect([...withChildren([10], parents)].sort()).toEqual([10, 20, 30]);
	});
	// regression: any program of the same account passed for the app
	it.skipIf(process.platform !== 'linux')('is told by process, not by account', async () => {
		const server = createServer().listen(0, '127.0.0.1');
		await once(server, 'listening');
		const { port } = server.address() as AddressInfo;
		const other = spawn('sleep', ['30']);
		try {
			expect(await strangersOn(port, [process.pid])).toEqual({ listening: 1, strangers: [] });
			expect(await strangersOn(port, [process.ppid])).toEqual({ listening: 1, strangers: [] });
			const r = await strangersOn(port, [other.pid!]);
			expect([r.listening, r.strangers.length]).toEqual([1, 1]);
			expect((await strangersOn(port, [])).strangers).toHaveLength(1);
		} finally {
			other.kill();
			server.close();
		}
		await once(server, 'close');
		expect(await strangersOn(port, [process.pid])).toEqual({ listening: 0, strangers: [] });
	});
});
