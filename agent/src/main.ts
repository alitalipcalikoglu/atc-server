import { startServer } from './server.ts';
import { log } from './log.ts';
import { AGENT_VERSION } from './version.ts';
import './ops/system.ts';
import './ops/patches.ts';
import './ops/stats.ts';
import './ops/services.ts';
import './ops/terminal.ts';
import './ops/fs.ts';
import './ops/transfer.ts';
import './ops/caddy.ts';
import './ops/certs.ts';
import './ops/pm2.ts';
import './ops/logs.ts';
import './ops/jobs.ts';
import './ops/users.ts';
import './ops/runtime.ts';
import './ops/panel.ts';
import './ops/docker.ts';
import './ops/security.ts';
import './ops/restic.ts';
import './ops/rclone.ts';
import './ops/remote-disks.ts';
import './ops/deps.ts';

const socketPath = process.env.AGENT_SOCKET ?? '/run/atc-server/agent.sock';
const gidRaw = process.env.AGENT_SOCKET_GID;
const gid = gidRaw ? Number(gidRaw) : undefined;
if (gidRaw && (!Number.isInteger(gid) || gid! < 0)) {
	log.fatal({ AGENT_SOCKET_GID: gidRaw }, 'AGENT_SOCKET_GID must be a non-negative integer');
	process.exit(2);
}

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
