import { startServer } from './server.ts';
import { log } from './log.ts';
import { prepareWorkers, workerMain } from './worker-process.ts';
import { checkOs } from './os/check.ts';
import { AGENT_VERSION } from './version.ts';
import { watchLoopDelay } from '../../src/lib/shared/node/self-usage.ts';
import './ops/system.ts';
import './ops/stats.ts';
import './ops/services.ts';
import './ops/events.ts';
import './ops/terminal.ts';
import { sweepUploads } from './ops/fs.ts';
import './ops/disk-parts.ts';
import './ops/sqlite.ts';
import './ops/transfer.ts';
import { sweepExtracts } from './ops/archives.ts';
import './ops/caddy.ts';
import './ops/certs.ts';
import './ops/pm2.ts';
import './ops/logs.ts';
import './ops/jobs.ts';
import { ensureGitUser } from './ops/users.ts';
import { ownRuntimes } from './ops/runtime.ts';
import './ops/panel.ts';
import './ops/docker.ts';
import './ops/security.ts';
import './ops/quota.ts';
import { installedVersion as resticVersion, installRestic } from './ops/restic.ts';
import './ops/rclone.ts';
import { watchRemoteDisks } from './ops/remote-disks.ts';
import './ops/deps.ts';
import './ops/git.ts';
import './ops/tasks.ts';
import { restoreDockerGuards } from './ops/vpn.ts';
import { jailNotSynced, syncJailPorts } from './ops/security.ts';
import { secureAllApps } from './app-dir.ts';
import { resumeUndo, undoMain } from './undo.ts';

// `--check-os`: does the profile of this operating system fit the machine?
if (process.argv[2] === '--check-os') process.exit((await checkOs(console.log)) ? 0 : 1);

// `--install-tools`: run by install.sh; backups have no alternative to restic, so it comes with the
// panel (a pinned release, checked against its SHA256SUMS) instead of waiting for a button
if (process.argv[2] === '--install-tools') {
	const have = await resticVersion();
	const version =
		have ??
		(await installRestic({
			emit: (event, data) => {
				if (event === 'log') console.log((data as { line: string }).line);
			},
			signal: new AbortController().signal
		}));
	console.log(`restic ${version}${have ? ' (already installed)' : ''}`);
	process.exit(0);
}

// `--undo <area>`: started by a timer of systemd when a change on trial was not kept (undo.ts)
if (process.argv[2] === '--undo') process.exit(await undoMain(process.argv[3]));

// `--worker <op>`: this process is one background operation, not the agent
const workerOp = process.argv[2] === '--worker' ? process.argv[3] : undefined;
if (workerOp !== undefined) process.exit(await workerMain(workerOp));

// File requests wait for their disk on these threads. With the default four, one dead network disk
// would stop every other request; read by libuv when the first of them starts.
process.env.UV_THREADPOOL_SIZE ??= '32';

const socketPath = process.env.AGENT_SOCKET ?? '/run/atc-server/agent.sock';
const gidRaw = process.env.AGENT_SOCKET_GID;
const gid = gidRaw ? Number(gidRaw) : undefined;
if (gidRaw && (!Number.isInteger(gid) || gid! < 0)) {
	log.fatal({ AGENT_SOCKET_GID: gidRaw }, 'AGENT_SOCKET_GID must be a non-negative integer');
	process.exit(2);
}

await prepareWorkers();
// before anything is run from them
await ownRuntimes().then(
	(dirs) =>
		dirs.length > 0 && log.warn({ dirs }, "Node folders that were not root's given to root"),
	(err: unknown) => log.error({ err }, 'Node folders could not be given to root')
);
await ensureGitUser().catch((err) => log.error({ err }, 'the account for Git could not be made'));
await restoreDockerGuards();
await resumeUndo().catch((err: unknown) => log.error({ err }, 'changes on trial were not resumed'));
await secureAllApps().catch((err) => log.error({ err }, 'app folders could not be secured'));
void syncJailPorts().catch(jailNotSynced);
void watchRemoteDisks().catch((err: unknown) => log.error({ err }, 'remote disks not watched'));
void sweepUploads().then((n) => n > 0 && log.info({ files: n }, 'unfinished uploads removed'));
void sweepExtracts().then(
	(n) => n > 0 && log.info({ folders: n }, 'what was left of opening archives removed'),
	(err: unknown) => log.error({ err }, 'what was left of opening archives could not be removed')
);
watchLoopDelay();
const server = await startServer({ socketPath, gid });
log.info({ version: AGENT_VERSION, uid: process.getuid?.() }, 'atc-agent started');

let stopping = false;
const shutdown = (sig: string) => {
	if (stopping) return;
	stopping = true;
	log.info({ sig }, 'shutting down');
	server.close(() => process.exit(0));
	setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
