// audit 2026-12-23: which changes are put on trial (the earlier state comes back unless somebody
// keeps them), decided in one place for the agent, the panel and the dialogs that announce it.
import { describe, expect, it } from 'vitest';
import {
	ruleLetsIn,
	ruleRefuses,
	sshTightens,
	undoneList,
	UNDO_AREAS,
	UNDO_MINUTES
} from './undo.ts';

const now = { port: 22, permitRootLogin: 'yes', passwordAuthentication: true };

describe('SSH settings that can shut somebody out', () => {
	it('are another port, no password any more, and less for root', () => {
		expect(sshTightens(now, { ...now, port: 2222 })).toBe(true);
		expect(sshTightens(now, { ...now, passwordAuthentication: false })).toBe(true);
		expect(sshTightens(now, { ...now, permitRootLogin: 'prohibit-password' })).toBe(true);
		expect(sshTightens(now, { ...now, permitRootLogin: 'no' })).toBe(true);
		expect(
			sshTightens(
				{ ...now, permitRootLogin: 'prohibit-password' },
				{ ...now, permitRootLogin: 'no' }
			)
		).toBe(true);
	});

	it('are not the ones that open up, nor the same ones again', () => {
		const closed = { port: 22, permitRootLogin: 'no', passwordAuthentication: false };
		expect(sshTightens(now, { ...now })).toBe(false);
		expect(sshTightens(closed, { ...closed, passwordAuthentication: true })).toBe(false);
		expect(sshTightens(closed, { ...closed, permitRootLogin: 'prohibit-password' })).toBe(false);
		expect(sshTightens(closed, { ...closed, permitRootLogin: 'yes' })).toBe(false);
	});

	it('are any change to or from a way of root login that is not known here', () => {
		expect(sshTightens({ ...now, permitRootLogin: 'new-mode' }, now)).toBe(true);
		expect(sshTightens(now, { ...now, permitRootLogin: 'new-mode' })).toBe(true);
	});
});

describe('firewall rules that can shut somebody out', () => {
	it('are the ones that refuse when they are added', () => {
		for (const action of ['deny', 'reject', 'DENY', 'REJECT', 'DENY IN']) {
			expect(ruleRefuses(action)).toBe(true);
			expect(ruleLetsIn(action)).toBe(false);
		}
	});

	it('are the ones that let in when they are removed', () => {
		for (const action of ['allow', 'limit', 'ALLOW', 'LIMIT', 'ALLOW IN']) {
			expect(ruleLetsIn(action)).toBe(true);
			expect(ruleRefuses(action)).toBe(false);
		}
	});
});

describe('the trial', () => {
	it('has a time for every area, long enough to try a second connection', () => {
		for (const area of UNDO_AREAS) expect(UNDO_MINUTES[area]).toBeGreaterThanOrEqual(5);
	});

	it('names outcomes the panel can read, and no area it does not know', () => {
		const at = new Date().toISOString();
		expect(undoneList.parse([{ area: 'ssh', at, ok: true }])).toHaveLength(1);
		expect(() => undoneList.parse([{ area: 'cron', at, ok: true }])).toThrow();
	});
});
