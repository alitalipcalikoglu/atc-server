import { describe, expect, it } from 'vitest';
import { diskLimitProblem, envProblems } from './app-actions.js';
import type { QuotaStatus } from './disk-quota.js';

describe('envProblems', () => {
	it('accepts plain KEY=value lines, comments and blanks', () => {
		expect(envProblems('A=1\n# note\n\nB="two words"\n')).toEqual({ reserved: [], badLines: [] });
	});

	it('names every reserved key once', () => {
		const r = envProblems('PORT=80\nNODE_ENV=dev\nPORT=81\nOK=1');
		expect(r.reserved).toEqual(['PORT', 'NODE_ENV']);
	});

	it('reports the line numbers of lines that are no KEY=value', () => {
		expect(envProblems('A=1\njust text\n=x\n1BAD=2\nB=2').badLines).toEqual([2, 3, 4]);
	});
});

describe('diskLimitProblem', () => {
	const status =
		(state: QuotaStatus['state'], reason?: QuotaStatus['reason'], fstype = 'ext4') =>
		() =>
			Promise.resolve({ mount: '/', fstype, tools: true, state, reason });
	it('lets an unchanged or removed limit through without asking the server', async () => {
		const never = () => Promise.reject(new Error('not asked'));
		expect(await diskLimitProblem(1024, 1024, never)).toBeNull();
		expect(await diskLimitProblem(null, 1024, never)).toBeNull();
	});
	it('needs quota on to set a limit, and says why it cannot be', async () => {
		expect(await diskLimitProblem(1024, null, status('on'))).toBeNull();
		expect(await diskLimitProblem(1024, null, status('off'))).toContain('Disk sınırlarını aç…');
		expect(await diskLimitProblem(1024, null, status('unsupported', 'container'))).toContain(
			'kapsayıcı'
		);
		expect(await diskLimitProblem(1024, null, status('unsupported', 'xfs'))).toContain('XFS');
		expect(await diskLimitProblem(1024, null, status('unsupported', 'fstype', 'btrfs'))).toContain(
			'btrfs'
		);
		// the agent does not answer: treated as off, never as on
		expect(await diskLimitProblem(1024, null, () => Promise.reject(new Error('down')))).toContain(
			'Disk sınırlarını aç…'
		);
	});
});
