// The lines of the crontabs of the server, which the panel shows and can switch off.
import { agent } from '#lib/server/agent/client.js';
import type { CrontabLine } from '#lib/tasks.js';
import { shellQuote } from '#lib/shared/shell-quote.js';

/** A hand-written line; its variables are set above it, and the task exports them first. */
export type CrontabEntry = CrontabLine;

/** The entry as a task's command: cron gave the line these variables. */
export const entryCommand = (e: Pick<CrontabEntry, 'command' | 'env'>): string =>
	[...Object.entries(e.env).map(([k, v]) => `export ${k}=${shellQuote(v)}`), e.command].join('\n');

export async function listCrontab(): Promise<CrontabEntry[]> {
	return (await agent.call('tasks.crontabs', {})).entries;
}

export async function disableCrontabLine(
	e: Pick<CrontabEntry, 'file' | 'line' | 'text'>
): Promise<void> {
	await agent.call('tasks.crontabDisable', { file: e.file, line: e.line, text: e.text });
}
