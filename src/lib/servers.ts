// The other servers this panel watches, as the pages see them (no keys).
import type { Severity } from '#lib/shared/notify.js';

/** How many other servers one panel watches. */
export const SERVERS_MAX = 50;
/** Unanswered tries in a row, a minute apart, after which a server counts as down. */
export const SERVER_DOWN_AFTER = 3;

/** `refused`: it answers, but not to our key. `changed`: another machine answers at its address. */
export type ServerState = 'unknown' | 'up' | 'down' | 'refused' | 'changed';

/** What a server says of itself; the same figures for this one and for the others. */
export type ServerFigures = {
	/** The identity of the machine: tells one server from another whatever their addresses are. */
	id: string;
	version: string;
	hostname: string;
	at: string | null;
	uptimeSec: number;
	cores: number;
	cpuPct: number | null;
	memory: { totalBytes: number; usedBytes: number } | null;
	disk: { totalBytes: number; usedBytes: number };
	load: [number, number, number] | null;
	openAlerts: number;
	/** The version of the panel it could be updated to. */
	panelUpdate: string | null;
	/** Nobody has an account there yet. */
	needsSetup: boolean;
};

export type ServerAlert = { title: string; severity: Severity; since: string };

export type ServerView = {
	/** Null: this server itself. */
	id: string | null;
	name: string;
	url: string | null;
	state: ServerState;
	/** It answered last time and cannot be asked now, or was not for a while: `up` is of then. */
	unsure: boolean;
	since: string | null;
	lastAt: string | null;
	lastError: string | null;
	/** The last answer; it stays when the server stops answering. */
	figures: ServerFigures | null;
	alerts: ServerAlert[];
	/** Installed from here and still without an account: this panel holds the key that opens one. */
	firstAccount: boolean;
};

/** Used share of a total, in percent. */
export const share = (of: { totalBytes: number; usedBytes: number }): number =>
	of.totalBytes > 0 ? (of.usedBytes / of.totalBytes) * 100 : 0;
