// Every file that registers operations of the agent, in one list. The agent loads this file, and a
// test loads it too (all.test.ts): a file left out of a hand-kept list in main.ts passed every
// test and answered `not implemented` on a real server (audit 2026-12-23).
import './archives.ts';
import './caddy.ts';
import './certs.ts';
import './deps.ts';
import './disk-parts.ts';
import './docker-compose.ts';
import './docker-containers.ts';
import './docker-images.ts';
import './docker-networks.ts';
import './docker.ts';
import './events.ts';
import './fs.ts';
import './git.ts';
import './host-settings.ts';
import './jobs.ts';
import './logs.ts';
import './mail.ts';
import './mail-queue.ts';
import './panel.ts';
import './pm2.ts';
import './quota.ts';
import './rclone.ts';
import './remote-disks.ts';
import './restic.ts';
import './runtime.ts';
import './security.ts';
import './services.ts';
import './sqlite.ts';
import './stats.ts';
import './system.ts';
import './tasks.ts';
import './terminal.ts';
import './transfer.ts';
import './users.ts';
import './vpn.ts';
