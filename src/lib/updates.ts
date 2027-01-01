// Pure helpers of the panel self-update UI: version formatting, run states, polling cadence.
export const UPDATE_POLL_MS = 2000;
export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const SOURCE_FLAGS = ['settled', 'includePrerelease', 'autoCheck'] as const;

export const RUN_STATUSES = ['running', 'done', 'failed', 'rolled_back', 'unknown'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** What the page and the progress dialog know about one update run. */
export type UpdateRunView = {
	id: string;
	status: RunStatus;
	phase: string;
	/** Version the run was started for ("" when unknown). */
	version: string;
	error: string | null;
	release: string | null;
	log: string[];
};

/** "1.2.3" and "v1.2.3" both become "v1.2.3". */
export const formatVersion = (v: string): string => (v === '' ? '' : `v${v.replace(/^v/i, '')}`);

/** The version of an installed release directory ("/opt/atc-server/releases/0.2.0-2026…" -> "0.2.0"). */
export function releaseVersion(path: string): string {
	const base = path.split('/').filter(Boolean).pop() ?? '';
	return base.split('-')[0] ?? '';
}

/** A run that will not change any more. */
export const isFinished = (s: RunStatus): boolean =>
	s === 'done' || s === 'failed' || s === 'rolled_back';

/** Whether a finished run left the previous release live (everything but a success). */
export const keptPrevious = (s: RunStatus): boolean => s === 'failed' || s === 'rolled_back';

/** Release notes are plain text; trims the ends and bounds the length the page ships. */
export const NOTES_MAX = 8000;
export function cleanNotes(notes: string): string {
	const t = notes.replace(/\r\n/g, '\n').trim();
	return t.length > NOTES_MAX ? `${t.slice(0, NOTES_MAX)}…` : t;
}

export type NotesBlock =
	| { kind: 'heading'; text: string }
	| { kind: 'list'; items: string[] }
	| { kind: 'text'; text: string };

/** Release notes split into headings, bullet lists and plain lines; nothing is read as HTML. */
export function notesBlocks(notes: string): NotesBlock[] {
	const blocks: NotesBlock[] = [];
	for (const raw of notes.split('\n')) {
		const line = raw.trimEnd();
		if (!line.trim()) continue;
		const heading = /^#{1,6}\s+(.*)$/.exec(line);
		const item = /^\s*[-*]\s+(.*)$/.exec(line);
		const last = blocks.at(-1);
		if (heading) blocks.push({ kind: 'heading', text: heading[1] });
		else if (item && last?.kind === 'list') last.items.push(item[1]);
		else if (item) blocks.push({ kind: 'list', items: [item[1]] });
		else if (/^\s+\S/.test(line) && last?.kind === 'list')
			last.items[last.items.length - 1] += ` ${line.trim()}`;
		else blocks.push({ kind: 'text', text: line.trim() });
	}
	return blocks;
}

/** The notes of one version in a Keep a Changelog file (`## [1.2.3] - date` up to the next `## `). */
export function changelogSection(text: string, version: string): string {
	const want = version.replace(/^v/, '');
	const lines = text.replace(/\r\n/g, '\n').split('\n');
	const start = lines.findIndex((l) => l.startsWith(`## [${want}]`));
	if (start < 0) return '';
	const rest = lines.slice(start + 1);
	const end = rest.findIndex((l) => l.startsWith('## '));
	return cleanNotes((end < 0 ? rest : rest.slice(0, end)).join('\n'));
}

/** Where the progress dialog stands after one poll attempt. */
export type PollOutcome =
	| { kind: 'status'; run: UpdateRunView }
	| { kind: 'restarting' }
	/** The panel answers and refuses: the session ended. Asking again changes nothing. */
	| { kind: 'refused' };

/** A panel that restarts answers again well within this; its migrations run in it too. */
const RESTART_MS = 5 * 60_000;
/** Whether it has not answered for so long that somebody has to look. `since`: its first silence. */
export const restartIsLate = (since: number | null, now = Date.now()): boolean =>
	since !== null && now - since > RESTART_MS;

/**
 * Maps a fetch result (or its failure) to a poll outcome. A panel that does not answer, or
 * answers with anything else than the run, is restarting. One that refuses the question is not:
 * the window said "restarting" for good and went on asking.
 */
export function pollOutcome(status: number, body: unknown): PollOutcome {
	if (status === 401 || status === 403) return { kind: 'refused' };
	if (status !== 200 || typeof body !== 'object' || body === null) return { kind: 'restarting' };
	const b = body as Partial<UpdateRunView>;
	if (typeof b.id !== 'string' || !RUN_STATUSES.includes(b.status as RunStatus))
		return { kind: 'restarting' };
	return {
		kind: 'status',
		run: {
			id: b.id,
			status: b.status as RunStatus,
			phase: b.phase ?? '',
			version: b.version ?? '',
			error: b.error ?? null,
			release: b.release ?? null,
			log: Array.isArray(b.log) ? b.log.filter((l): l is string => typeof l === 'string') : []
		}
	};
}

export type NotesPart = { text: string; code: boolean; strong: boolean };
/**
 * A line of the notes in pieces: what stands between backticks is code, between two pairs of stars
 * strong (code in it too); the marks are dropped. A pair of stars without its other end stays.
 */
export function notesParts(text: string): NotesPart[] {
	const pieces = text.split(/`([^`]+)`/).map((part, i) => ({ text: part, code: i % 2 === 1 }));
	const marks = pieces.reduce((n, p) => n + (p.code ? 0 : p.text.split('**').length - 1), 0);
	const paired = marks - (marks % 2);
	let seen = 0;
	const out: NotesPart[] = [];
	for (const { text: piece, code } of pieces)
		for (const [i, part] of (code ? [piece] : piece.split('**')).entries()) {
			const kept = i > 0 && ++seen > paired ? '**' : '';
			if (kept + part)
				out.push({ text: kept + part, code, strong: seen < paired && seen % 2 === 1 });
		}
	return out;
}
