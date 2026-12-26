// The lines of the crontabs of the server, which the panel shows and can switch off.
import { standsFor } from '#lib/server/agent/checked.js';
import { agent } from '#lib/server/agent/client.js';
import { fake } from '#lib/server/fake.js';
import { TaskError } from '#lib/server/host/tasks.js';
import type { CrontabLine } from '#lib/tasks.js';
import { shellQuote } from '#lib/shared/shell-quote.js';

/** A hand-written line; its variables are set above it, and the task exports them first. */
export type CrontabEntry = CrontabLine;

/** The entry as a task's command: cron gave the line these variables. */
export const entryCommand = (e: Pick<CrontabEntry, 'command' | 'env'>): string =>
	[...Object.entries(e.env).map(([k, v]) => `export ${k}=${shellQuote(v)}`), e.command].join('\n');

/** Hand-written crontab lines on the server; the E2E fakes have one per test project. */
export const fakeCrontab: CrontabEntry[] = ['desktop', 'phone'].map((p, i) => ({
	file: '/var/spool/cron/crontabs/root',
	line: i + 2,
	text: `*/10 * * * * /usr/local/bin/sync-${p}`,
	user: 'root',
	schedule: '*/10 * * * *',
	command: `/usr/local/bin/sync-${p}`,
	env: { SYNC_TARGET: 'nas one' }
}));
export async function listCrontab(): Promise<CrontabEntry[]> {
	if (fake()) return standsFor('tasks.crontabs', { entries: [...fakeCrontab] }).entries;
	return (await agent.call('tasks.crontabs', {})).entries;
}

export async function disableCrontabLine(
	e: Pick<CrontabEntry, 'file' | 'line' | 'text'>
): Promise<void> {
	if (fake()) {
		const i = fakeCrontab.findIndex(
			(x) => x.file === e.file && x.line === e.line && x.text === e.text
		);
		if (i < 0) throw new TaskError('the line changed');
		fakeCrontab.splice(i, 1);
		return;
	}
	await agent.call('tasks.crontabDisable', { file: e.file, line: e.line, text: e.text });
}
