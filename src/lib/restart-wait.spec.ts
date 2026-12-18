import { describe, expect, it } from 'vitest';
import { cameBack } from './restart-wait.js';

describe('cameBack', () => {
	const since = 1_000_000;
	// regression: after "Yeniden başlat" the page stayed on "Sunucu yeniden başlatılıyor" with the
	// panel answering 200 again, because it never saw a failed request while the server was down
	it('knows a panel that started after the wait began, without seeing it go away', () => {
		expect(cameBack({ ok: true, uptime: 20 }, since, since + 60_000)).toBe(true);
	});

	it('waits while the old panel still answers, or nothing answers properly', () => {
		expect(cameBack({ ok: true, uptime: 3600 }, since, since + 60_000)).toBe(false);
		expect(cameBack({ ok: true, uptime: 59 }, since, since + 60_000)).toBe(false);
		expect(cameBack({ ok: false }, since, since + 60_000)).toBe(false);
		expect(cameBack({ ok: true }, since, since + 60_000)).toBe(false);
	});
});
