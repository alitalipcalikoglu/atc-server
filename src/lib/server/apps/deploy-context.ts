// What every part of a deploy works with: what it was asked for, what it reaches out to, its Node.
import { dirname } from 'node:path';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { AppRow } from '#lib/server/apps/apps.js';
import { saveDatabases } from '#lib/server/apps/deploy-db.js';
import type { StepRunner } from '#lib/server/apps/deploy-steps.js';
import type { Db } from '#lib/server/db/index.js';
import { app } from '#lib/server/db/schema.js';
import { errMessage } from '#lib/shared/error-message.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { phpOf } from '#lib/server/apps/php-settings.js';
import { INSTALL_DIR, PROGRAM_DIR } from '#lib/shared/paths.js';
import { eq } from 'drizzle-orm';

/** How much of the log of a deploy its record keeps. */
const LOG_CAP = 512 * 1024;
export const RUNTIMES_DIR = '/opt/atc-server/runtimes';

/** The log of a deploy: `emit` keeps a line while there is room and passes every one on. */
export function cappedLog(tell?: (line: string) => void): {
	emit: (line: string) => void;
	text: () => string;
} {
	const lines: string[] = [];
	let bytes = 0;
	return {
		emit: (line) => {
			if (bytes < LOG_CAP) {
				lines.push(line);
				bytes += line.length + 1;
			}
			tell?.(line);
		},
		text: () => lines.join('\n')
	};
}

/**
 * Whether the agent answers at all (a folder that is missing is an answer too): what failed while
 * it did not is tried again.
 */
export const agentThere = (a: AgentLike, dir: string): Promise<boolean> =>
	a.call('fs.stat', { path: dir }).then(
		() => true,
		(e: unknown) => e instanceof AgentError && e.code === 'not_found'
	);

export type DeployDeps = {
	agent: AgentLike;
	fetch: typeof fetch;
	db: Db;
	now: () => Date;
	arch: string;
	nodeExec: string;
	/**
	 * The Node version an app without a chosen one is given at its deploy (the panel's own at that
	 * moment); null leaves such an app on the panel's Node file.
	 */
	pinNode?: string | null;
	/** How long a started process must stay online before the deploy counts as started (default 3 s). */
	settleMs?: number;
	/** Sends the visitors of the app to a port, or back to its own (null). */
	route: (appId: string, port: number | null) => Promise<void>;
	/** The port the app's stand-in gets, set aside for it. */
	freePort: (appId: string) => Promise<number>;
	/** Closes that port like the app's own (VPN); says what keeps it from being closed. */
	guard: (appId: string, db?: Db) => Promise<string | null>;
	/** What requests on their way are given to end before the process they are with goes. */
	drainMs: number;
	/** Saves the app's databases before the steps run (deploy-db.ts). */
	saveDatabases: typeof saveDatabases;
};
/**
 * An app nobody chose a Node version for ran with the panel's own Node file, which a panel update
 * replaces: the next start or deploy moved the app to another major version unannounced, and
 * modules built for the old one no longer loaded. Such an app is given the
 * panel's version of this moment as its own, from the copies under runtimes/, and keeps it until
 * someone picks another. Where the copy cannot be had (no way out to the download host) nothing
 * is written and the deploy goes on as it always did.
 */
export async function pinnedNode(
	row: AppRow,
	d: DeployDeps,
	emit: (line: string) => void,
	signal?: AbortSignal
): Promise<AppRow> {
	const version = d.pinNode;
	// a PHP app has Node for its build steps only
	if (row.php || row.nodeVersion || !version || !/^v\d+\.\d+\.\d+$/.test(version)) return row;
	const pinned = { ...row, nodeVersion: version };
	try {
		const bin = nodeBinFor(pinned, d.arch, d.nodeExec);
		if (!(await d.agent.call('fs.stat', { path: bin }).catch(() => null))) {
			emit(`-- no Node version is chosen: installing ${version}, the one this app keeps`);
			await d.agent.call('runtime.install', { version }, { timeoutMs: 15 * 60_000, signal });
		}
		d.db.update(app).set({ nodeVersion: version }).where(eq(app.id, row.id)).run();
		emit(`-- Node ${version} is this app's version from now on; panel updates do not change it`);
		return pinned;
	} catch (e) {
		emit(
			`-- Node ${version} could not be installed (${errMessage(e)}): the panel's own Node is used`
		);
		return row;
	}
}

/**
 * `restore`: the files of `releaseDir` came out of a backup; everything else runs as in a deploy.
 * `resume`: the files are ready, only the start was missing (see deploy-recovery.ts).
 */
export type DeployKind = 'git' | 'archive' | 'rollback' | 'restore' | 'resume';
export type DeployOptions = {
	kind: DeployKind;
	actor: string;
	/** archive: an archive already uploaded (deploy-jobs.ts says where they wait). */
	archivePath?: string;
	/** rollback, restore: the release directory to start. */
	releaseDir?: string;
	/** Root folder of `releaseDir`, for one this server has no deploy record of. */
	rootDir?: string;
	/** Puts the release in place without starting it: the app was stopped. */
	leaveStopped?: boolean;
	/** The run that puts a cut deploy right: what it cannot do it reports itself. */
	recovery?: boolean;
	emit?: (line: string) => void;
	/** Ends the deploy; what it changed by then is put back first. */
	signal?: AbortSignal;
};
/** What a deploy left for later: it could not go back because the agent was away. */
export type Unfinished = {
	releaseDir: string;
	previous: string | null;
	wasRunning: boolean;
};
export type DeployOutcome = {
	/** Set when the going back could not be done for want of the agent: put right once it answers. */
	unfinished?: Unfinished;
	id: number;
	/** `failed`: the live release was never touched, or could not be brought back (`error` says). */
	status: 'ok' | 'failed' | 'rolled_back' | 'cancelled';
	releaseDir: string | null;
	commit: string | null;
	error: string | null;
	/** pm2 process names the deploy (or its rollback) started; static sites have none. */
	processNames?: string[];
};

export function nodeBinFor(
	row: Pick<AppRow, 'nodeVersion'>,
	arch = process.arch === 'arm64' ? 'arm64' : 'x64',
	fallback = process.execPath
): string {
	return row.nodeVersion
		? `${RUNTIMES_DIR}/node-${row.nodeVersion}-linux-${arch}/bin/node`
		: fallback;
}

/** PATH additions for an app: its own PHP and Node first, then pnpm, yarn and bun (install/pm-bin). */
export const appPath = (nodeBin: string, row: { php?: string | null } = {}): string[] => {
	const php = phpOf(row);
	return [
		...(php ? [`${PROGRAM_DIR}/php/${php.version}/bin`] : []),
		dirname(nodeBin),
		`${INSTALL_DIR}/pm-bin`
	];
};

export type StepContext = {
	row: AppRow;
	opts: DeployOptions;
	d: DeployDeps;
	emit: (line: string) => void;
	runSteps: StepRunner;
	nodeBin: string;
	baseEnv: Record<string, string>;
};
