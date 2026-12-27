import { describe, expect, it } from 'vitest';
import { cpuUsage, parseDiskstats, parseNetDev, parseProcStat } from './stats.ts';

describe('stats parsers', () => {
	it('parses per-core cpu times and computes usage from deltas', () => {
		const a = parseProcStat(
			'cpu  1 2 3 4 5 6 7 8 0 0\ncpu0 10 0 10 80 0 0 0 0 0 0\ncpu1 0 0 0 100 0 0 0 0 0 0\n'
		);
		const b = parseProcStat('cpu0 60 0 10 130 0 0 0 0 0 0\ncpu1 0 0 0 200 0 0 0 0 0 0\n');
		expect(a).toHaveLength(2);
		expect(cpuUsage(a, b)).toEqual({ usagePct: 25, cores: [50, 0] });
		expect(cpuUsage(undefined, b)).toEqual({ usagePct: 0, cores: [0, 0] });
	});
	it('parses /proc/net/dev and skips lo, virtual bridges and tunnels, whose bytes the card counts as well', () => {
		const text =
			'Inter-|\n face |\n    lo: 100 0 0 0 0 0 0 0 200 0 0 0 0 0 0 0\n  eth0: 1000 1 0 0 0 0 0 0 2000 2 0 0 0 0 0 0\ndocker0: 5 0 0 0 0 0 0 0 6 0 0 0 0 0 0 0\n    wg0: 900 0 0 0 0 0 0 0 1900 0 0 0 0 0 0 0\n';
		expect([...parseNetDev(text)]).toEqual([['eth0', { rx: 1000, tx: 2000 }]]);
	});
	it('sums whole-device disk sectors only', () => {
		const text =
			'   8       0 sda 1 0 100 0 2 0 200 0 0 0 0\n   8       1 sda1 1 0 50 0 2 0 50 0 0 0 0\n   7       0 loop0 1 0 999 0 0 0 0 0 0 0 0\n';
		expect(parseDiskstats(text)).toEqual({ read: 100 * 512, write: 200 * 512 });
	});
});
