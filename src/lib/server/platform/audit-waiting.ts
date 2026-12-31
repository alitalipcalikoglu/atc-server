// The lines of the audit log the database refused, on the disk beside it until they are in: a panel
// that ended meanwhile lost them, and only its journal had them. Best effort, as a disk that takes
// nothing refuses this file too; it never holds more than the lines that wait in memory.
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '#lib/server/config.js';
import { log } from '#lib/server/log.js';
import { z } from 'zod';

const waitingLine = z.object({
	at: z.string(),
	actor: z.string(),
	action: z.string(),
	target: z.string().nullable(),
	detail: z.string().nullable(),
	ip: z.string().nullable()
});
export type WaitingLine = z.infer<typeof waitingLine>;

const file = (): string => join(config.DATA_DIR, 'audit-waiting.jsonl');
const quietly = (what: string, work: () => void): void => {
	try {
		work();
	} catch (err) {
		log.warn({ err }, `audit lines that wait: ${what}`);
	}
};

export const noteWaiting = (line: WaitingLine): void =>
	quietly('not written to the disk', () =>
		appendFileSync(file(), `${JSON.stringify(line)}\n`, { mode: 0o600 })
	);
/** What waits now, all of it: none takes the file away. */
export const keepWaiting = (lines: readonly WaitingLine[]): void =>
	quietly('file not put in order', () => {
		if (lines.length === 0) return rmSync(file(), { force: true });
		writeFileSync(file(), lines.map((l) => `${JSON.stringify(l)}\n`).join(''), { mode: 0o600 });
	});

/** The lines an earlier run of the panel left; one cut short by its end is passed over. */
export function leftWaiting(): WaitingLine[] {
	let text: string;
	try {
		text = readFileSync(file(), 'utf8');
	} catch {
		return [];
	}
	return text.split('\n').flatMap((raw) => {
		try {
			return [waitingLine.parse(JSON.parse(raw))];
		} catch {
			return [];
		}
	});
}
