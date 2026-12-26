// Where the code of the panel asks whether it runs under the browser tests (`fake()`), how often, and
// what cannot be real there (rule `fake-branch` of dup-check.mjs). The agent is no reason: its calls are
// answered by the stand-ins (src/lib/server/agent/stand-ins.ts) and the panel's own code runs. The
// figures only go down; a new line names something outside this server, or a clock.

/** @type {Record<string, [number, string]>} */
export const FAKE_BRANCHES = {
	'src/lib/server/agent/client.ts': [1, 'the door to the stand-ins'],
	'src/lib/server/agent/stream.ts': [1, 'the door to the stand-ins'],
	'src/lib/server/apps/app-turn.ts': [
		1,
		'a change outside its turn fails the test instead of being logged'
	],
	'src/lib/server/apps/app-usage.ts': [1, 'the clock: no memory alert in the middle of a test'],
	'src/lib/server/apps/deploy-jobs.ts': [1, 'an app that would answer over HTTP'],
	'src/lib/server/backup/restore-docker.ts': [
		1,
		'the stand-in for restic keeps no files; the real tests run it'
	],
	'src/lib/server/caddy/load.ts': [1, 'DNS of the internet'],
	'src/lib/server/databases/rows.ts': [1, 'the ports of the test machine'],
	'src/lib/server/dns/acme.ts': [1, 'the certificate authority'],
	'src/lib/server/dns/provider.ts': [1, 'the interface of Cloudflare'],
	'src/lib/server/docker/docker-actions.ts': [
		1,
		'a cookie of one test: Docker looks absent to it alone'
	],
	'src/lib/server/docker/image-tags.ts': [1, 'the image registries'],
	'src/lib/server/git/git-host.ts': [5, 'the interfaces of GitLab and Gitea'],
	'src/lib/server/git/github.ts': [8, 'the interface of GitHub'],
	'src/lib/server/host/monitor.ts': [
		5,
		'the figures of the test machine, and the stream of the agent'
	],
	'src/lib/server/host/task-runs.ts': [1, 'a clock: a run that sleeps never ends there'],
	'src/lib/server/mail/dns.ts': [1, 'DNS of the internet'],
	'src/lib/server/mail/measure.ts': [3, 'DNS and port 25 of the internet'],
	'src/lib/server/mail/service.ts': [1, 'the ports of the test machine'],
	'src/lib/server/notify/channels/index.ts': [1, 'the services that carry messages'],
	'src/lib/server/notify/heartbeat.ts': [1, 'an address outside this server'],
	'src/lib/server/panel/panel-domain.ts': [1, 'the tests share one session'],
	'src/lib/server/panel/schedules.ts': [1, 'the clock: no timed rule runs in the middle of a test'],
	'src/lib/server/panel/server-identity.ts': [1, 'the addresses of the test machine'],
	'src/lib/server/panel/update-view.ts': [1, 'the disk of the test machine'],
	'src/lib/server/panel/updates.ts': [2, 'the releases on GitHub, and the clock'],
	'src/lib/server/platform/room.ts': [1, 'the disk of the test machine'],
	'src/lib/server/sites/container-sites.ts': [1, 'a container that would answer over HTTP'],
	'src/lib/server/sites/names.ts': [1, 'DNS of the internet'],
	'src/lib/server/store/actions.ts': [1, 'the repositories a template is read from'],
	'src/lib/server/uptime/probe.ts': [1, 'the addresses that are watched'],
	'src/lib/server/vpn/endpoint.ts': [1, 'the address the internet sees']
};
