import { describe, expect, it } from 'vitest';
import { listenerUids, nameOf } from './net-listener.ts';

const TABLE = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:0FA1 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 11 1 0 100 0 0 10 0
   1: 0100007F:0FA1 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1002        0 12 1 0 100 0 0 10 0
   2: 00000000:0050 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 13 1 0 100 0 0 10 0
`;
describe('who listens on a port', () => {
	it('is the owner of the listening socket, not of a connection to it', () => {
		expect(listenerUids(TABLE, 4001)).toEqual([1001]);
		expect(listenerUids(TABLE, 80)).toEqual([0]);
		expect(listenerUids(TABLE, 4002)).toEqual([]);
		expect(listenerUids('', 4001)).toEqual([]);
	});
	it('has the name of the account, or its number', () => {
		const passwd = 'root:x:0:0::/root:/bin/bash\napp-shop:x:1001:1001::/srv:/bin/false\n';
		expect(nameOf(passwd, 1001)).toBe('app-shop');
		expect(nameOf(passwd, 7)).toBe('7');
	});
});
