import { writeDurable } from './os/system-file.ts';
import { TMP_CONF, tmpConf } from './app-tmp.ts';
import { sweepHalf } from './half-work.ts';
import { endHalfRestarts } from './half-restart.ts';
import { sweepRuntimeLeftovers } from './ops/runtime.ts';
import { within } from './disk-alive.ts';
import { releaseHeldVolumes } from './volume-hold.ts';
import { endFollowers, opsRunning, startServer } from './server.ts';
import { watchOwnMemory, writePanelCeiling } from './memory-ceilings.ts';
import { watchServerMemory } from './memory-watch.ts';
import { containerNames } from './ops/docker-logs.ts';
import { stopContainer } from './ops/docker-containers.ts';
import { terminalCount } from './ops/terminal.ts';
import { ensureWatchdog } from './watchdog-units.ts';
import { guardProcess } from '../../server/process-guard.mjs';
import { log } from './log.ts';
import { prepareWorkers } from './worker-process.ts';
import { workerMain } from './worker-rpc.ts';
import { checkOs } from './os/check.ts';
import { AGENT_VERSION } from './version.ts';
import { watchLoopDelay } from '../../src/lib/shared/node/self-usage.ts';
import './ops/all.ts';
import { sweepUploads } from './ops/fs-upload.ts';
import { sweepExtracts } from './ops/archives.ts';
import { holdAppMemory, watchLimits } from './ops/pm2.ts';
import { restPm2 } from './pm2-rest.ts';
import { ensureGitUser } from './ops/users.ts';
import { restoreReplaced } from './ops/certs.ts';
import { ownRuntimes } from './ops/runtime.ts';
import { renewComposer } from './ops/php.ts';
import { installedVersion as resticVersion, installRestic } from './ops/restic-install.ts';
import { sweepCheckCaches, sweepOldCaches } from './ops/restic-cache.ts';
import { watchRemoteDisks } from './ops/remote-disk-watch.ts';
import { restoreDockerGuards } from './ops/vpn-guards.ts';
import { restoreWalls } from './ops/walls.ts';
import { moreNetworks } from './ops/docker.ts';
import { jailNotSynced, syncJailPorts } from './ops/fail2ban.ts';
import { maskFindings } from './ops/caddy-access.ts';
import { watchApps } from './app-groups.ts';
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
// a renewal the last agent did not finish: a name left without its certificate gets it back
await restoreReplaced().then(
	(names) => names.length > 0 && log.warn({ names }, 'certificates set aside put back in use'),
	(err: unknown) => log.warn({ err }, 'certificates set aside not looked at')
);
await ensureGitUser().catch((err) => log.error({ err }, 'the account for Git could not be made'));
await restoreDockerGuards();
await within(20_000, restoreWalls(), () => new Error('no answer in 20 s')).catch((err: unknown) =>
	log.error({ err }, 'what the apps may reach is not limited yet')
);
await moreNetworks().then(
	(done) => done && log.info('Docker has room for more networks from its next start on'),
	(err: unknown) => log.warn({ err }, 'the settings of Docker could not be written')
);
await resumeUndo().catch((err: unknown) => log.error({ err }, 'changes on trial were not resumed'));
// Before the first request, but not for ever: a log folder kept on a disk that does not answer
// held the start here, and the agent never listened. What is not done by the
// limit goes on behind the requests.
await within(
	15_000,
	secureAllApps(),
	() =>
		new Error(
			'not all app folders were looked at in 15 s; the rest goes on while requests are answered'
		)
).catch((err: unknown) => log.error({ err }, 'app folders could not be secured'));
await writeDurable(TMP_CONF, tmpConf(), { mode: 0o644, uid: 0, gid: 0 }).catch((err: unknown) =>
	log.warn({ err }, 'old temporary files of the apps are not cleared')
);
void syncJailPorts().catch(jailNotSynced);
void watchRemoteDisks().catch((err: unknown) => log.error({ err }, 'remote disks not watched'));
void releaseHeldVolumes().then(
	(names) => names.length > 0 && log.warn({ names }, 'volumes a cut backup had mounted taken off'),
	(err: unknown) => log.warn({ err }, 'volumes a cut backup had mounted not taken off')
);
// and what the firewall of an older build wrote until the panel gave it the new configuration
void maskFindings();
void sweepUploads().then((n) => n > 0 && log.info({ files: n }, 'unfinished uploads removed'));
// what an agent that ended was in the middle of writing: half copies, half installations
void sweepHalf().then(
	(paths) => paths.length > 0 && log.warn({ paths }, 'unfinished work of before removed'),
	(err: unknown) => log.warn({ err }, 'unfinished work not looked at')
);
void endHalfRestarts().then(
	(names) => names.length > 0 && log.warn({ names }, 'started again: an agent ended between'),
	(err: unknown) => log.warn({ err }, 'cut restarts not looked at')
);
void sweepRuntimeLeftovers().then(
	(names) => names.length > 0 && log.warn({ names }, 'unfinished Node installations removed'),
	(err: unknown) => log.warn({ err }, 'unfinished Node installations not looked at')
);
void renewComposer().catch((err: unknown) => log.warn({ err }, 'Composer was not renewed'));
void sweepCheckCaches()
	.then(
		(n) => n > 0 && log.info({ folders: n }, 'what a killed check of a repository left removed')
	)
	.then(() => sweepOldCaches())
	.then(
		(n) => n > 0 && log.info({ folders: n }, 'restic caches nothing used for a week removed'),
		(err: unknown) => log.warn({ err }, 'the restic cache was not swept')
	);
void sweepExtracts().then(
	(n) => n > 0 && log.info({ folders: n }, 'what was left of opening archives removed'),
	(err: unknown) => log.error({ err }, 'what was left of opening archives could not be removed')
);
watchLoopDelay();
// the memory limits of the apps that are running: nobody starts them again after an update
watchLimits();
void watchApps(() => holdAppMemory()).catch((err: unknown) =>
	log.warn({ err }, 'the apps share the processor without groups of their own')
);
// a server that hosts no app under pm2 does not keep its daemon (pm2-rest.ts); looked at once the
// unit has had the time to bring its apps back
setTimeout(() => void restPm2(), 90_000).unref();
const server = await startServer({ socketPath, gid });
log.info({ version: AGENT_VERSION, uid: process.getuid?.() }, 'atc-agent started');

let stopping = false;
const shutdown = (sig: string, code = 0) => {
	if (stopping) return;
	stopping = true;
	log.info({ sig }, 'shutting down');
	// their programs end with them; nothing else that runs is touched
	endFollowers();
	server.close(() => process.exit(code));
	setTimeout(() => process.exit(code), 5000).unref();
};
// what nothing else caught (server/process-guard.mjs): a rejected promise is written down and the
// agent goes on with every running operation; an error out of a listener ends it in order
guardProcess({
	error: (fields, message) => log.error(fields, message),
	shutdown: (code) => shutdown('uncaught error', code)
});
// Only the installed agent touches the units of the server; one started by hand for a test does not.
if (process.getuid?.() === 0 && process.env.INVOCATION_ID) {
	// the panel's ceiling follows the memory of this server (memory-ceilings.ts)
	void writePanelCeiling().then(
		(written) => written && log.info("the panel's memory ceiling written for this server"),
		(err: unknown) => log.error({ err }, "the panel's memory ceiling could not be written")
	);
	// what takes the last memory of the server is ended before the server stops answering
	watchServerMemory({
		names: containerNames(),
		stop: (t) =>
			stopContainer(t.id).catch((err: unknown) => {
				log.error({ err, name: t.name }, 'a container that takes all memory could not be stopped');
				throw err;
			}),
		onEnd: (e) => log.warn(e, 'the server ran out of memory: what took it was ended'),
		onError: (err) => log.error({ err }, 'the memory of the server was not looked after')
	});
	// what starts the panel or this agent again when one of them hangs (install/watchdog.mjs)
	void ensureWatchdog().then(
		(changed) => changed && log.info('the watchdog of the panel and the agent is in place'),
		(err: unknown) => log.error({ err }, 'the watchdog could not be put in place')
	);
}
// the agent holds its own ceiling
watchOwnMemory({
	idle: () => opsRunning() === 0 && terminalCount() === 0,
	restart: (why) => {
		log.warn(why, 'the agent holds more memory than it may, it starts again');
		// not 0: systemd counts it as a restart, and the panel tells of it
		shutdown('memory', 1);
	}
});
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
