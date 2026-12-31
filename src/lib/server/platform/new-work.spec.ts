import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.hoisted(() => {
	process.env.AGENT_SOCKET = `${process.env.TMPDIR ?? '/tmp'}/atc-mark-${process.pid}/agent.sock`;
});

import { testDb } from '#lib/server/db/db-testing.js';
import {
	enqueue,
	queuedState,
	registerQueueHandler,
	retryQueued,
	startQueued
} from './job-queue.js';
import { closedToNewWork, needNoUpdate, needOpen, updateMark } from './new-work.js';
import { schedule, startScheduler, stopScheduler } from './scheduler.js';

// regression: only the panel that had started an update knew of it. The one that answers while its
// installer still looks at it ran scheduled work and deploys that went with the database put back
describe('an installer at work that this panel did not start', () => {
	beforeEach(() => {
		mkdirSync(dirname(updateMark()), { recursive: true });
		writeFileSync(updateMark(), String(process.pid));
	});
	afterEach(() => {
		stopScheduler();
		vi.useRealTimers();
		rmSync(dirname(updateMark()), { recursive: true, force: true });
	});

	it('refuses changes, not the work the panel takes up again at its start', () => {
		expect(() => needNoUpdate()).toThrow(/güncelleniyor/);
		expect(closedToNewWork()).toBe(false);
		expect(() => needOpen()).not.toThrow();
	});

	it('holds queued work, which does not count as a failed start', () => {
		const db = testDb();
		const ran: string[] = [];
		registerQueueHandler('held', z.object({}), () => (ran.push('it'), 'started'));
		enqueue('held:1', 'held', {}, db);
		const at = new Date();
		for (let i = 0; i < 7; i++) expect(startQueued('held:1', db, at)).toBe(false);
		expect(queuedState('held:1', db)?.status).toBe('waiting');
		rmSync(updateMark());
		expect(retryQueued(db, new Date(at.getTime() + 61_000))).toBe(1);
		expect(ran).toEqual(['it']);
	});

	it('holds scheduled work, which is caught up once it has ended', async () => {
		vi.useFakeTimers({ now: new Date('2026-12-31T10:00:10Z') });
		const ran: string[] = [];
		schedule('held.task', '1 * * * *', () => (ran.push('it'), Promise.resolve()));
		startScheduler({ load: () => new Date('2026-12-31T10:00:00Z'), save: () => undefined });
		await vi.advanceTimersByTimeAsync(130_000);
		expect(ran).toEqual([]);
		rmSync(updateMark());
		await vi.advanceTimersByTimeAsync(60_000);
		expect(ran).toEqual(['it']);
	});
});
