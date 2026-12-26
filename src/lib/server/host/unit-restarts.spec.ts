import { beforeEach, describe, expect, it, vi } from 'vitest';

const answer = vi.hoisted((): { value: unknown; asked: unknown[] } => ({ value: null, asked: [] }));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: (op: string, params: unknown) => {
			answer.asked.push([op, params]);
			return answer.value === null
				? Promise.reject(new Error('the agent does not answer'))
				: Promise.resolve(answer.value);
		}
	}
}));

import { createDb } from '#lib/server/db/index.js';
import { notificationEvent } from '#lib/server/db/schema.js';
import { renderText } from '#lib/server/notify/text.js';
import { getSetting } from '#lib/server/settings.js';
import { endText, lastEnds, lookForRestarts } from './unit-restarts.js';
import { testDb } from '#lib/server/db/db-testing.js';

type Unit = { restarts: number; reason?: string | null; at?: string | null };
const says = (boot: string, panel: Unit, agent: Unit) => {
	answer.value = {
		boot,
		units: [
			{ unit: 'atc-panel.service', reason: null, at: null, ...panel },
			{ unit: 'atc-agent.service', reason: null, at: null, ...agent }
		]
	};
};
let db: ReturnType<typeof createDb>;
const events = () =>
	db
		.select()
		.from(notificationEvent)
		.all()
		.map((e) => {
			const said = JSON.parse(e.text ?? '{}') as { title: never; body: never };
			return {
				kind: e.kind,
				key: e.key,
				severity: e.severity,
				title: renderText(said.title, 'en'),
				body: renderText(said.body, 'en')
			};
		});
const now = new Date('2026-12-24T12:00:00Z');

beforeEach(() => {
	db = testDb();
	answer.asked.length = 0;
});

// audit 2026-12-23: a panel the kernel killed for its memory came back by itself and nobody heard
describe('the panel or the agent started again with nobody asking', () => {
	it('tells nothing at the first look ever, whatever the count: that was before anybody watched', async () => {
		says('boot-1', { restarts: 3, reason: 'oom-kill' }, { restarts: 0 });
		expect(await lookForRestarts(db, now)).toEqual([]);
		expect(events()).toEqual([]);
		expect(getSetting('unit_restarts', db)).toEqual({
			boot: 'boot-1',
			counts: { 'atc-panel.service': 3, 'atc-agent.service': 0 }
		});
		expect(answer.asked).toEqual([
			['system.unitRestarts', { units: ['atc-panel.service', 'atc-agent.service'] }]
		]);
	});

	it('tells of each new restart once, with the reason, and keeps it for the Server page', async () => {
		says('boot-1', { restarts: 0 }, { restarts: 0 });
		await lookForRestarts(db, now);
		says(
			'boot-1',
			{ restarts: 1, reason: 'oom-kill', at: '2026-12-24T11:59:00.000Z' },
			{ restarts: 0 }
		);
		expect(await lookForRestarts(db, now)).toEqual(['panel']);
		expect(await lookForRestarts(db, now)).toEqual([]);
		expect(events()).toEqual([
			{
				kind: 'process.restarted',
				key: 'panel',
				severity: 'critical',
				title: 'The panel ended unexpectedly and was started again',
				body: expect.stringContaining('ran out of memory') as string
			}
		]);
		expect(lastEnds(db)).toEqual([
			{ who: 'panel', at: '2026-12-24T11:59:00.000Z', reason: 'oom-kill', text: 'process_end_oom' }
		]);
		says('boot-1', { restarts: 1, reason: 'oom-kill' }, { restarts: 2, reason: 'exit-code' });
		expect(await lookForRestarts(db, now)).toEqual(['agent']);
		expect(events()[1]).toMatchObject({ key: 'agent', severity: 'warning' });
		expect(events()[1].body).toContain('Restarts by itself since this boot: 2');
		// no time in the journal: the time of the look
		expect(lastEnds(db)[1]).toMatchObject({ who: 'agent', at: now.toISOString() });
	});

	it('counts from nothing after a boot, and takes a count that fell for a restart somebody asked for', async () => {
		says('boot-1', { restarts: 4 }, { restarts: 1 });
		await lookForRestarts(db, now);
		// the server booted: the old counts are of another boot
		says('boot-2', { restarts: 1, reason: 'signal' }, { restarts: 0 });
		expect(await lookForRestarts(db, now)).toEqual(['panel']);
		// a restart on purpose forgets the count of the unit (reset-failed)
		says('boot-2', { restarts: 0 }, { restarts: 0 });
		expect(await lookForRestarts(db, now)).toEqual([]);
		says('boot-2', { restarts: 1, reason: 'watchdog' }, { restarts: 0 });
		expect(await lookForRestarts(db, now)).toEqual(['panel']);
		expect(events()).toHaveLength(2);
	});

	it('fails when the agent does not answer, and writes nothing', async () => {
		answer.value = null;
		await expect(lookForRestarts(db, now)).rejects.toThrow('does not answer');
		expect(getSetting('unit_restarts', db)).toBeUndefined();
	});

	it('has a sentence for the reasons of systemd and shows the others as they are', () => {
		expect(endText('oom-kill')).toBe('process_end_oom');
		expect(endText('exit-code')).toBe('process_end_error');
		expect(endText('core-dump')).toBe('process_end_signal');
		expect(endText('exit')).toBe('process_end_exit');
		expect(endText('start-limit-hit')).toBe('process_end_other');
		expect(endText(null)).toBe('process_end_other');
		expect(endText('constructor')).toBe('process_end_other');
	});
});
