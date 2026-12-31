// The deploys of an app or a site as their history shows them, and what they take on the disk.
import type { DbChange } from '#lib/apps.js';

export type ReleaseStatus = 'running' | 'ok' | 'failed' | 'rolled_back' | 'cancelled';
export type ReleaseKind = 'git' | 'archive' | 'rollback' | 'restore' | 'resume';
export type Release = {
	id: number;
	kind: ReleaseKind;
	status: ReleaseStatus;
	actor: string;
	startedAt: string;
	finishedAt: string | null;
	releaseDir: string | null;
	commit: string | null;
	error: string | null;
	/** Whether the release directory still exists and how much it takes (apps only). */
	onDisk?: boolean;
	bytes?: number | null;
	/** `bytes` is a lower bound: a part of the folder could not be read. */
	partial?: boolean;
	/** What the deploy did to the app's databases (apps only). */
	dbChange?: DbChange | null;
};
/** A release directory without a deploy record (leftover of an interrupted run). */
export type OrphanDir = {
	name: string;
	path: string;
	bytes: number | null;
	partial?: boolean;
	mtime: string;
};
/** Disk bookkeeping of an app's releases; the page that offers cleanup actions passes it. */
export type ReleaseCleanup = {
	dirCount: number;
	dirBytes: number;
	failed: { records: number; bytes: number };
	/** What the package managers keep between deploys (apps only). */
	cacheBytes?: number;
	orphans: OrphanDir[];
};
