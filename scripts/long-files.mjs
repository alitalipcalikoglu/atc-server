// The source files of more than 500 lines, and why each is one file (rule `long-file` of
// dup-check.mjs). A file grows past the limit only with a line here: a reason about its topic, never
// about the work it would be. One that got shorter loses its line.
export const LONG_LIMIT = 500;

/** @type {Record<string, string>} */
export const LONG_FILES = {
	'agent/src/ops/pm2.ts': 'one interface, that of pm2: what it answers beside the ops that read it',
	'agent/src/ops/restic.ts': 'the ops on a repository; running and installing restic are apart',
	'agent/src/ops/services.ts': 'the units of systemd: what it answers beside the ops that read it',
	'agent/src/ops/system.ts': 'the settings of the system: each parser beside the op that uses it',
	'agent/src/ops/tasks.ts': 'one unit and timer per task: written, read and run',
	'agent/src/os/ufw.ts': 'one interface, that of ufw: what it says beside what is asked of it',
	'install.sh': 'runs as one file from `curl | bash`',
	'install/update.sh': 'one sequence: the steps of an update and the way back',
	'scripts/dup-check.mjs': 'the rules of the lint, one short check each',
	'scripts/os-test/exercise.mjs': 'one scenario, played in order',
	'scripts/os-test/features.mjs': 'one scenario, played in order',
	'scripts/os-test/memory.mjs': 'one scenario, played in order',
	'scripts/soak.mjs': 'one run: the load and what is measured under it',
	'src/lib/server/apps/app-actions.ts': 'the actions of one page, short and apart from each other',
	'src/lib/server/apps/apps.ts': 'the applications: what one is, and making, changing, removing it',
	'src/lib/server/backup/backup-actions.ts': 'the actions of one page, apart from each other',
	'src/lib/server/backup/backup-view.ts': 'what one page shows, a short part for each card',
	'src/lib/server/backup/backups.ts': 'one flow: a backup from its start to its end',
	'src/lib/server/backup/restore-docker.ts': 'one flow: a restore of Docker and the way back',
	'src/lib/server/backup/restore-panel.ts': 'one flow: the records of the panel, table by table',
	'src/lib/server/caddy/config.ts': 'one document: the configuration of Caddy, part by part',
	'src/lib/server/caddy/load.ts': 'one state: what Caddy runs with, and what it refused',
	'src/lib/server/databases/containers.ts': 'the engines as containers, one topic',
	'src/lib/server/db/schema.ts': 'one list: the tables',
	'src/lib/server/docker/docker-actions.ts': 'the actions of one page, short and apart',
	'src/lib/server/docker/docker-fake.ts': 'one stand-in with one state',
	'src/lib/server/docker/stacks.ts': 'the stacks: their files, their jobs, their record',
	'src/lib/server/notify/rules.ts': 'one list: the rules of the alerts, none knows another',
	'src/lib/server/panel/maintenance.ts': 'one list: the steps of the night',
	'src/lib/server/security/security-actions.ts': 'the actions of one page, short and apart',
	'src/lib/server/settings.ts': 'one list: the settings, their shape and their defaults',
	'src/lib/server/sites/site-actions.ts': 'the actions of one page, short and apart',
	'src/lib/server/store/actions.ts': 'the actions of one page, short and apart',
	'src/lib/server/store/compose-import.ts': 'one topic: a compose file of somebody else, read',
	'src/lib/shared/agent/ops/system.ts': 'one list: the ops of the system',
	'src/routes/(app)/docker/DockerDialogs.svelte': 'the dialogs of one page, one after another',
	'src/routes/(app)/security/SecurityDialogs.svelte': 'the dialogs of one page',
	'src/routes/(app)/server/TasksTab.svelte': 'one tab: the tasks, their form and their runs',
	'src/routes/(app)/server/VpnTab.svelte': 'one tab: the VPN server, its devices and its rules',
	'src/routes/(app)/settings/+page.server.ts': 'the actions of one page, short and apart'
};
