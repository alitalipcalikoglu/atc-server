// Pure helpers for the Backups page: tabs, cron presets, retention summary, the repository
// password generator, snapshot/run classification and the "needs attention" rule of the home page.
import type { Tone } from '#lib/components/app/tone.js';
import * as m from '#lib/paraglide/messages.js';
import { matchesQuery } from '#lib/filter.js';

export const BACKUP_TABS = [
	'overview',
	'snapshots',
	'coverage',
	'plan',
	'repository',
	'service'
] as const;
export type BackupTab = (typeof BACKUP_TABS)[number];

export const SNAPSHOT_FILTERS = ['all', 'files', 'db', 'docker'] as const;
export type SnapshotFilter = (typeof SNAPSHOT_FILTERS)[number];

export const REPO_KINDS = ['local', 'sftp', 's3', 'rest'] as const;
export type RepoKind = (typeof REPO_KINDS)[number];
/** Whether a repository lets go of old backups: `lost` is one that used to refuse and no longer does. */
export type Undeletable = 'yes' | 'no' | 'lost';

export const CRON_PRESETS = [
	{ id: 'nightly', cron: '0 3 * * *' },
	{ id: 'six_hours', cron: '0 */6 * * *' },
	{ id: 'weekly', cron: '0 4 * * 0' }
] as const;
export type CronPresetId = (typeof CRON_PRESETS)[number]['id'] | 'custom';

/** The preset a cron expression equals, `custom` otherwise. */
export function presetFor(cron: string): CronPresetId {
	const norm = cron.trim().replace(/\s+/g, ' ');
	return CRON_PRESETS.find((p) => p.cron === norm)?.id ?? 'custom';
}
export const presetCron = (id: string): string | undefined =>
	CRON_PRESETS.find((p) => p.id === id)?.cron;

/** Repository check schedule presets; `off` is the empty cron (no automatic check). */
export const CHECK_PRESETS = [
	{ id: 'off', cron: '' },
	{ id: 'weekly', cron: '0 5 * * 0' },
	{ id: 'monthly', cron: '0 5 1 * *' }
] as const;
export type CheckPresetId = (typeof CHECK_PRESETS)[number]['id'] | 'custom';
export function checkPresetFor(cron: string): CheckPresetId {
	const norm = cron.trim().replace(/\s+/g, ' ');
	return CHECK_PRESETS.find((p) => p.cron === norm)?.id ?? 'custom';
}
export const checkPresetCron = (id: string): string | undefined =>
	CHECK_PRESETS.find((p) => p.id === id)?.cron;

export const POLICY_FIELDS = [
	'keepLast',
	'keepHourly',
	'keepDaily',
	'keepWeekly',
	'keepMonthly',
	'keepYearly'
] as const;
export type PolicyField = (typeof POLICY_FIELDS)[number];
export type PolicyValues = Record<PolicyField, number>;
export const POLICY_MAX = 999;

const NO_KEEP: PolicyValues = {
	keepLast: 0,
	keepHourly: 0,
	keepDaily: 0,
	keepWeekly: 0,
	keepMonthly: 0,
	keepYearly: 0
};
/** Ready-made retention rules; the form shows `custom` for any other combination. */
export const RETENTION_PRESETS: readonly {
	id: 'balanced' | 'short' | 'long';
	policy: PolicyValues;
}[] = [
	{ id: 'balanced', policy: { ...NO_KEEP, keepLast: 7, keepWeekly: 4, keepMonthly: 6 } },
	{ id: 'short', policy: { ...NO_KEEP, keepLast: 3 } },
	{
		id: 'long',
		policy: { ...NO_KEEP, keepDaily: 7, keepWeekly: 4, keepMonthly: 12, keepYearly: 3 }
	}
];
export type RetentionPresetId = (typeof RETENTION_PRESETS)[number]['id'] | 'custom';
export function retentionPresetFor(policy: PolicyValues): RetentionPresetId {
	return (
		RETENTION_PRESETS.find((p) => POLICY_FIELDS.every((f) => p.policy[f] === policy[f]))?.id ??
		'custom'
	);
}
export const retentionPresetPolicy = (id: string): PolicyValues | undefined =>
	RETENTION_PRESETS.find((p) => p.id === id)?.policy;

const keepLabels: Record<PolicyField, (p: { count: number }) => string> = {
	keepLast: m.backup_keep_last,
	keepHourly: m.backup_keep_hourly,
	keepDaily: m.backup_keep_daily,
	keepWeekly: m.backup_keep_weekly,
	keepMonthly: m.backup_keep_monthly,
	keepYearly: m.backup_keep_yearly
};

/** One sentence: "7 günlük, 4 haftalık, 12 aylık tutulur." */
export function retentionSummary(policy: PolicyValues): string {
	const parts = [...POLICY_FIELDS]
		.reverse()
		.filter((f) => policy[f] > 0)
		.map((f) => keepLabels[f]({ count: policy[f] }));
	return parts.length === 0
		? m.backup_retention_none()
		: m.backup_retention_summary({ parts: parts.join(', ') });
}

const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
/** Random repository password (rejection sampling keeps every character equally likely). */
export function generatePassword(length = 32): string {
	const limit = 256 - (256 % PASSWORD_ALPHABET.length);
	let out = '';
	while (out.length < length) {
		const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
		for (const b of bytes) {
			if (b < limit && out.length < length) out += PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length];
		}
	}
	return out;
}

/** Random bytes as `base64:…`, the way Laravel takes its key. */
export const randomBase64 = (bytes: number): string =>
	`base64:${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))))}`;

/** A textarea value as a list: one entry per non-empty line. */
export const parseLines = (text: string): string[] =>
	text
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l !== '');

export type SnapshotKind =
	| { kind: 'files' }
	| { kind: 'db'; id: string }
	| { kind: 'docker'; name: string; service: string | null }
	| { kind: 'other' };
/** The stack or container a `docker` snapshot belongs to: `stack:<name>` or `container:<name>`. */
const dockerName = (tag: string): string | undefined => /^(?:stack|container):(.+)$/.exec(tag)?.[1];
/**
 * On a file snapshot whose backup writes its list of parts into the repository: a restore never
 * matches the parts of such a backup by their time, even when that list is gone. Not shown.
 */
export const LISTED_TAG = 'listed';
/**
 * A backup of one part of the server; its file snapshot names the stack (since 1.49.0) or what a
 * restore was about to replace. Not `stack:<name>`: that mark finds the stack's Docker parts in a
 * restore.
 */
export const PARTIAL_TAG = 'partial';
/** The list of the parts of a backup (backup-manifest.ts, which every page would load with its zod). */
export const MANIFEST_TAG = 'manifest';
export const STACK_TAG_PREFIX = 'only:';
/** The mark of a backup of one part, by the name of its scope (`BackupScope`). */
export const scopeTag = (name: string) => `${STACK_TAG_PREFIX}${name}`;
/**
 * A part the panel saved before parts carried the mark of their backup (1.87.0): which others it goes
 * with is told by a list kept elsewhere, or by its time alone.
 */
export const isUnmarked = (tags: readonly string[]): boolean =>
	tags.some((t) => ['files', 'db', 'docker', MANIFEST_TAG].includes(t)) &&
	!tags.some((t) => t.startsWith(SET_TAG_PREFIX));
/** The identity of the server a snapshot was made on (backup-owner.ts). */
export const SERVER_TAG_PREFIX = 'server:';
/** All parts of one backup carry the same: a backup server that knows no panel keeps them together. */
export const SET_TAG_PREFIX = 'set:';
/** On the saved image of an app: the release it is, and what it is made of (`docker.image.config`). */
export const RELEASE_TAG_PREFIX = 'release:';
export const CONTENT_TAG_PREFIX = 'content:';
const ORIGINS = [SERVER_TAG_PREFIX, SET_TAG_PREFIX, RELEASE_TAG_PREFIX, CONTENT_TAG_PREFIX];
/** What tells one snapshot of a thing from the next (where, in which backup), not what it is of. */
export const isOriginTag = (tag: string): boolean => ORIGINS.some((p) => tag.startsWith(p));
/** What stands behind a mark of a snapshot; null when it has none. */
export const markedWith = (tags: readonly string[], prefix: string): string | null =>
	tags.find((t) => t.startsWith(prefix))?.slice(prefix.length) ?? null;
/** The identity a snapshot carries; null for one from before there were any. */
export const serverOf = (tags: readonly string[]): string | null =>
	markedWith(tags, SERVER_TAG_PREFIX);

/**
 * On the image of an app built here, saved beside its data. A colon first: no service of a compose
 * file is called so, and an older panel takes it for the dump of a service it does not know.
 */
export const IMAGE_TAG = 'service::image';

export function snapshotKind(tags: readonly string[]): SnapshotKind {
	if (tags.includes('files')) return { kind: 'files' };
	const name = tags.map(dockerName).find(Boolean);
	if (name)
		return {
			kind: 'docker',
			name,
			service: tags.find((t) => t.startsWith('service:'))?.slice(8) ?? null
		};
	const db = tags.find((t) => t.startsWith('db:'));
	return db ? { kind: 'db', id: db.slice(3) } : { kind: 'other' };
}

/**
 * How an item of a restore stands in the kind of a run and in the tag of its backup: a path may hold
 * what neither takes.
 */
export function itemKey(item: { kind: string; id: string }): string {
	if (item.kind !== 'folder') return `${item.kind}:${item.id}`;
	const coded = encodeURIComponent(item.id).replace(
		/[_!'()*~]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
	);
	// a tag holds 150 characters: of a longer path the end, which tells it from others
	return `folder:${coded.replaceAll('%', '_').slice(-120)}`;
}
/** The name in such a key: the last part, or the path of a folder. */
export function itemName(key: string): string {
	const name = key.split(':').at(-1)!;
	if (!key.startsWith('folder:')) return name;
	try {
		return decodeURIComponent(name.replace(/_(?=[0-9A-F]{2})/g, '%'));
	} catch {
		return name;
	}
}

export type RunKind =
	| { kind: 'files' | 'forget' | 'check' | 'restore' | 'backup' }
	| { kind: 'backupStack' | 'backupBefore'; name: string }
	| { kind: 'db'; id: string }
	| { kind: 'docker'; name: string }
	| { kind: 'place'; name: string }
	| { kind: 'other' };
/**
 * `backup_run.kind`: backup | backup:stack:<name> | backup:before:<item> | files | db:<id> | stack:<name> | container:<name>
 * | place:<item> | forget | check | restore.
 */
export function runKind(kind: string): RunKind {
	if (
		kind === 'files' ||
		kind === 'forget' ||
		kind === 'check' ||
		kind === 'restore' ||
		kind === 'backup'
	)
		return { kind };
	if (kind.startsWith('backup:stack:')) return { kind: 'backupStack', name: kind.slice(13) };
	if (kind.startsWith('backup:before:'))
		return { kind: 'backupBefore', name: itemName(kind.slice(14)) };
	// the last part is the name: place:site:<id>, place:docker:stack:<name>
	if (kind.startsWith('place:')) return { kind: 'place', name: itemName(kind.slice(6)) };
	const docker = dockerName(kind);
	if (docker) return { kind: 'docker', name: docker };
	return kind.startsWith('db:') ? { kind: 'db', id: kind.slice(3) } : { kind: 'other' };
}

/** What the panel itself writes as the error of a run; anything else is the tool's own message. */
export type RunError = 'interrupted' | 'stopped';
/** `partial` only on a whole backup: some parts were saved, some failed. */
export type RunStatus = 'running' | 'ok' | 'warning' | 'partial' | 'failed';
export const runTone = (s: RunStatus): Tone =>
	s === 'ok' ? 'ok' : s === 'warning' || s === 'partial' ? 'warn' : s === 'failed' ? 'err' : 'info';
/** A whole backup (the record that carries its outcome), not one of its parts. */
export const isBackupRun = (kind: string): boolean =>
	kind === 'backup' || kind.startsWith('backup:stack:') || kind.startsWith('backup:before:');

/** Seconds between two ISO timestamps; null while the run has no end. */
export function runSeconds(startedAt: string, finishedAt: string | null): number | null {
	if (!finishedAt) return null;
	return Math.max(0, Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000));
}

export type BackupIssue = 'failed' | 'partial' | 'stale' | 'deletable';
/** Without a good backup for this long a daily plan is late; a rarer one after two of its turns. */
export const STALE_HOURS = 48;
export const staleHours = (everyHours: number | null): number =>
	Math.max(STALE_HOURS, (everyHours ?? 0) * 2);
/**
 * What the panel home flags: the last backup failed or was incomplete, or a scheduled plan has not
 * produced one for too long.
 */
export function backupIssues(input: {
	enabled: boolean;
	hasRepo: boolean;
	last: { status: RunStatus; startedAt: string } | null;
	now: Date;
	staleHours?: number;
}): BackupIssue[] {
	if (!input.hasRepo) return [];
	const { last } = input;
	if (last?.status === 'failed') return ['failed'];
	const partial: BackupIssue[] = last?.status === 'partial' ? ['partial'] : [];
	if (!input.enabled) return partial;
	const fresh =
		last !== null &&
		input.now.getTime() - Date.parse(last.startedAt) <
			(input.staleHours ?? STALE_HOURS) * 3_600_000;
	return fresh ? partial : [...partial, 'stale'];
}

/** What was taken out of a snapshot and is still on this server. */
export type OpenedCopy = {
	path: string;
	at: string;
	/** The record of an opened folder, whose contents page puts things back. */
	run?: number;
};

export type ActiveBackup =
	| null
	| { kind: 'install' }
	| { kind: 'run'; repo?: string }
	| { kind: 'check'; repo?: string }
	| { kind: 'renameRepo'; repo: string; name: string }
	| { kind: 'repair'; repo: string; name: string }
	| { kind: 'connect' }
	| { kind: 'remove'; repo: string; name: string; target: string; local: boolean }
	| {
			kind: 'restore';
			repo: string;
			snapshot: string;
			shortId: string;
			opened: OpenedCopy | null;
			/** The stack or container it is opened for; the dialog says where to go on. */
			docker?: string;
	  }
	| {
			kind: 'pullDump';
			repo: string;
			snapshot: string;
			shortId: string;
			databaseId: string;
			name: string;
			opened: OpenedCopy | null;
	  }
	| { kind: 'run-log'; runId: number }
	| { kind: 'browse'; path: string }
	| {
			kind: 'deleteSnapshot';
			repo: string;
			snapshot: string;
			shortId: string;
			label: string;
			time: string;
	  }
	| {
			kind: 'deleteAllSnapshots';
			repo: string;
			count: number;
			/** Backups of other servers under the same filter: they stay. */
			others: number;
			filter: SnapshotFilter;
	  }
	| { kind: 'adoptHost'; host: string; server: string | null; count: number }
	| { kind: 'dropRestore'; steps: string[] };

export { pageOf } from '#lib/paging.js';

/** Longest stop of an app or a stack while a backup copies it. */
export const PAUSE_LIMIT_MINUTES = 10;

/**
 * Something of this server that is in no backup. `disk`: mounted inside a saved folder; `bind`: a
 * folder outside that a saved stack or container uses; `off`: a part of the plan switched off;
 * `container`: set up by hand, next to the panel; `volume`: used by no container; `folder`: files
 * outside the panel.
 */
export type BackupGap = {
	/** `<kind>:<name>`. */
	id: string;
	kind: 'disk' | 'bind' | 'nameless' | 'unseen' | 'off' | 'container' | 'volume' | 'folder';
	name: string;
	/** What the plan takes when it is added. */
	paths: string[];
	/** What uses it. */
	owners: string[];
	/** Left out on purpose. */
	accepted: boolean;
};
/** Part of something the backup takes, and yet not in it: the backup is not called a clean one. */
export const gapWarns = (g: Pick<BackupGap, 'kind' | 'accepted'>): boolean =>
	!g.accepted && ['disk', 'bind', 'nameless', 'unseen'].includes(g.kind);

// ---- what stops during a backup ------------------------------------------------------------------
export const PAUSE_KINDS = ['app', 'stack', 'container'] as const;
export type PauseKind = (typeof PAUSE_KINDS)[number];
export type PauseChoice = { target: string; kind: PauseKind; name: string };
/** Chosen in the plan; `gone`: deleted since, kept until removed so nothing vanishes unseen. */
export type PauseChosen = PauseChoice & { gone: boolean };
export type PausePage = {
	items: PauseChoice[];
	total: number;
	next: number | null;
	/** What can still be added, per kind, whatever the search. */
	counts: Record<PauseKind, number>;
};
/** Choices per page in the add window: a server can run hundreds of containers. */
export const PAUSE_PAGE = 100;

/** The chosen targets in plan order, with what no longer exists marked. */
export function pauseChosen(
	choices: readonly PauseChoice[],
	chosen: readonly string[]
): PauseChosen[] {
	const byTarget = new Map(choices.map((c) => [c.target, c]));
	return chosen.map((target) => {
		const found = byTarget.get(target);
		if (found) return { ...found, gone: false };
		const [kind, ...rest] = target.split(':');
		return {
			target,
			kind: PAUSE_KINDS.find((k) => k === kind) ?? 'container',
			name: rest.join(':') || target,
			gone: true
		};
	});
}

/** A page of what can still be added: not chosen yet, matching the search and the kind. */
export function pausePage(
	choices: readonly PauseChoice[],
	chosen: readonly string[],
	{ q, kind, offset }: { q: string; kind: PauseKind | null; offset: number }
): PausePage {
	const taken = new Set(chosen);
	const free = choices.filter((c) => !taken.has(c.target));
	const counts = { app: 0, stack: 0, container: 0 };
	for (const c of free) counts[c.kind]++;
	const all = free.filter((c) => (!kind || c.kind === kind) && matchesQuery(q, c.name));
	const items = all.slice(offset, offset + PAUSE_PAGE);
	const end = offset + items.length;
	return { items, total: all.length, next: end < all.length ? end : null, counts };
}

/**
 * How long the backups page waits before it asks again for what a slow repository is still
 * reading: 3 seconds at first, twice as long each time it is still not there, half a minute at
 * most. It asked every 3 seconds for as long as it took.
 */
export const pendingRetryMs = (asked: number): number =>
	Math.min(3000 * 2 ** Math.min(asked, 10), 30_000);

/** A part that is a database dump and was written again by a repair: a hole in it is not to be seen. */
export const damagedDump = (s: { tags: readonly string[]; original?: string }): boolean =>
	s.original !== undefined && s.tags.some((t) => t === 'db' || t.startsWith('service:'));

/** What went wrong with one part of a backup, or beside it. */
export type RunProblemCode =
	| 'unread'
	| 'liveCopy'
	| 'dumpNotes'
	| 'partFailed'
	| 'notStopped'
	| 'databaseBusy'
	| 'databaseWaits'
	| 'notStarted'
	| 'stopTooLong'
	| 'settings'
	| 'notCovered'
	| 'docker'
	| 'volume'
	| 'upload'
	| 'image'
	| 'notEvery'
	| 'unseen'
	| 'gapsUnread'
	| 'kindsUnread'
	| 'partsList';
export type RunProblem = {
	code: RunProblemCode;
	/** The part, the path or the count it is about. */
	name: string;
	failed: boolean;
	/** The lines the program that saves wrote. */
	detail: string[];
};
