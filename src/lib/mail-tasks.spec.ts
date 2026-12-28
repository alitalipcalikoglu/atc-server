import { describe, expect, it } from 'vitest';
import {
	MAIL_SCORE_IDS,
	MAIL_SCORE_POINTS,
	type MailScoreId,
	type MailScoreState,
	type MailScoreView
} from './mail.js';
import { mailTasks } from './mail-tasks.js';

type Given = Partial<Record<MailScoreId, [MailScoreState, string[]?]>>;
function score(given: Given): MailScoreView {
	return {
		at: '2026-12-28T00:00:00.000Z',
		v4: '203.0.113.34',
		score: 0,
		checks: MAIL_SCORE_IDS.map((id) => {
			const [state, found = []] = given[id] ?? ['ok'];
			const of = MAIL_SCORE_POINTS[id];
			const points = state === 'ok' || state === 'relay' ? of : state === 'part' ? of / 2 : 0;
			return { id, state, found, points, of };
		})
	};
}
const known = { hostname: 'mail.example.test', provider: false };

describe('mailTasks', () => {
	it('has one for every check that fails, the most points first', () => {
		const all = Object.fromEntries(
			MAIL_SCORE_IDS.map((id) => [id, ['bad', ['example.test']]])
		) as Given;
		const tasks = mailTasks(score(all), known);
		expect(tasks.map((t) => t.id).sort()).toEqual([...MAIL_SCORE_IDS].sort());
		expect(tasks.map((t) => t.gain)).toEqual(tasks.map((t) => t.gain).sort((a, b) => b - a));
		for (const t of tasks) expect(t.guide.steps.length, t.id).toBeGreaterThan(1);
	});

	it('has none for what is right, not asked or done by the sending service', () => {
		const given: Given = { reverse: ['relay'], lists: ['unknown', ['Spamhaus']], port25: ['ok'] };
		expect(mailTasks(score(given), known)).toEqual([]);
	});

	it('gives the values of the reverse record to copy', () => {
		const [task] = mailTasks(score({ reverse: ['bad', ['host.provider.test']] }), known);
		expect(task.why).toContain('host.provider.test');
		const [name, ticket] = task.guide.copies!;
		expect(name.value).toBe('mail.example.test');
		expect(ticket.value).toContain('203.0.113.34');
		expect(ticket.value).toContain('mail.example.test');
	});

	it('leads to the records of each domain, by the panel or by hand', () => {
		const given: Given = { spf: ['bad', ['a.test', 'b.test']] };
		const [byHand] = mailTasks(score(given), known);
		const [byPanel] = mailTasks(score(given), { ...known, provider: true });
		expect(byHand.guide.links!.map((l) => l.href)).toEqual([
			expect.stringContaining('domain=a.test'),
			expect.stringContaining('domain=b.test')
		]);
		expect(byPanel.guide.steps).not.toEqual(byHand.guide.steps);
	});

	it('leaves a policy that only watches to its owner', () => {
		const [task] = mailTasks(score({ dmarc: ['part', ['a.test']] }), { ...known, provider: true });
		expect(task).toMatchObject({ gain: 5, domains: ['a.test'] });
		expect(task.guide.copies).toEqual([expect.objectContaining({ value: '_dmarc.a.test' })]);
	});
});
