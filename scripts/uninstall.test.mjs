// install/uninstall.sh on a made-up system: what goes, what stays.
import { tempDir } from './lib/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
	SITE_AUTH_URI,
	SITE_RULE_HEADER,
	signSiteRule,
	siteRuleKey
} from '../server/site-rule.mjs';

const SCRIPT = resolve(import.meta.dirname, '../install/uninstall.sh');
const PANEL = [
	'etc/systemd/system/atc-panel.service',
	'etc/systemd/system/atc-agent.service',
	'etc/systemd/system/ssh.service.d/atc-memory.conf',
	'etc/systemd/system/system.slice.d/atc-memory.conf',
	// the command of the panel's scripts
	'usr/local/sbin/atc'
];
const HOSTING = [
	'etc/systemd/system/pm2-root.service',
	'etc/systemd/system/atc-task-night.service',
	'etc/systemd/system/atc-task-night.timer',
	'etc/systemd/system/atc-disk-nas.service',
	'etc/systemd/system/caddy.service.d/atc.conf',
	'etc/systemd/system/caddy.service.d/zz-atc-filter.conf'
];
const KEPT = [
	'etc/systemd/system/atc-vpn-dns.service',
	'etc/systemd/system/other.service',
	'etc/atc-server/panel.env',
	'var/lib/atc-server/panel.db',
	'opt/atc-server/current/x',
	'srv/apps/shop/data',
	'var/backups/atc-restic/config'
];
const FILES = [...PANEL, ...HOSTING, ...KEPT];

const DROP =
	'-p tcp -m conntrack --ctstate DNAT --ctorigdstport 5432 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP';
/** What the agent keeps of its VPN port guards: the rules themselves, a line each. */
const GUARDS = {
	'var/lib/atc-server/vpn-guards.v4': `-I DOCKER-USER ${DROP}\n-I DOCKER-USER -s 10.88.0.2/32 -i wg0 ${DROP.replace('DROP', 'RETURN')}\n-I DOCKER-USER ! -i wg0 ${DROP.replace('5432', '9000').replace('tcp', 'udp')}\n`,
	'var/lib/atc-server/vpn-guards.v6': `-I DOCKER-USER ${DROP}\n`
};

/**
 * @param {string[]} args
 * @param {Record<string, string>} [more] files that are there as well, with their text
 */
function run(args, more = {}) {
	const root = tempDir('atc-uninstall-');
	for (const f of FILES) {
		mkdirSync(join(root, f, '..'), { recursive: true });
		writeFileSync(join(root, f), '');
	}
	for (const [f, text] of Object.entries(more)) {
		mkdirSync(join(root, f, '..'), { recursive: true });
		// Caddy's configuration is root's and caddy's to read
		writeFileSync(join(root, f), text, f.endsWith('.json') ? { mode: 0o640 } : {});
	}
	mkdirSync(join(root, 'run/lock'), { recursive: true });
	const bin = join(root, 'bin');
	mkdirSync(bin);
	// nothing is active after it was stopped
	writeFileSync(
		join(bin, 'systemctl'),
		`#!/bin/sh\necho "$*" >> "${root}/calls"\n[ "$1" != is-active ]\n`
	);
	chmodSync(join(bin, 'systemctl'), 0o755);
	// the firewall holds the rules of the VPN and one of the administrator's
	writeFileSync(
		join(bin, 'ufw'),
		`#!/bin/sh\n[ "$*" = "show added" ] || exit 1\ncat <<'X'\nAdded user rules (see 'ufw status' for running firewall):\nufw allow in on wg0 to any port 22 proto tcp comment 'atc-vpn'\nufw deny 22/tcp comment 'atc-vpn'\nufw allow 80,443/tcp comment 'web (atc)'\nX\n`
	);
	chmodSync(join(bin, 'ufw'), 0o755);
	// its own session: no terminal to ask on
	const r = spawnSync('setsid', ['-w', 'bash', SCRIPT, ...args], {
		encoding: 'utf8',
		env: { PATH: `${bin}:${process.env.PATH}`, ATC_ROOT: root }
	});
	return {
		root,
		status: r.status,
		out: r.stdout + r.stderr,
		gone: FILES.filter((f) => !existsSync(join(root, f))),
		calls: existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : ''
	};
}

test('without options only the panel and the agent go', () => {
	const r = run(['--yes']);
	assert.equal(r.status, 0, r.out);
	assert.deepEqual(r.gone, PANEL);
	assert.doesNotMatch(r.calls, /pm2-root|caddy/);
});

test('--stop-hosting ends what the panel runs and deletes no data', () => {
	const r = run(['--stop-hosting', '--yes']);
	assert.equal(r.status, 0, r.out);
	assert.deepEqual(r.gone, [...PANEL, ...HOSTING]);
	// tasks first: none starts while the rest goes
	assert.ok(r.calls.indexOf('atc-task-night.timer') < r.calls.indexOf('pm2-root'));
	assert.match(r.calls, /restart caddy/);
});

test('without a terminal to ask on and without --yes nothing changes', () => {
	const r = run(['--stop-hosting']);
	assert.equal(r.status, 1);
	assert.match(r.out, /--yes/);
	assert.deepEqual(r.gone, []);
	assert.equal(run(['--everything', '--yes']).status, 1);
});

// regression: the rules that close a VPN-only port on the path of Docker do not outlive a
// restart of the server, and the agent that set them again went with the panel: after the first
// restart such a port of a container was open to everyone, and nothing said so
test('the ports open to VPN devices only stay closed without the panel', () => {
	for (const args of [['--yes'], ['--stop-hosting', '--yes']]) {
		const r = run(args, GUARDS);
		assert.equal(r.status, 0, r.out);
		const kept = join(r.root, 'etc/atc-vpn-guards');
		assert.equal(
			readFileSync(join(kept, 'v4'), 'utf8'),
			GUARDS['var/lib/atc-server/vpn-guards.v4']
		);
		assert.equal(
			readFileSync(join(kept, 'v6'), 'utf8'),
			GUARDS['var/lib/atc-server/vpn-guards.v6']
		);
		assert.equal(
			readFileSync(join(kept, 'apply'), 'utf8'),
			readFileSync(resolve(import.meta.dirname, '../install/vpn-guards.sh'), 'utf8')
		);
		const unit = readFileSync(join(r.root, 'etc/systemd/system/atc-vpn-guards.service'), 'utf8');
		// before Docker starts and again whenever it does
		assert.match(unit, /^Before=docker\.service$/m);
		assert.match(unit, /^PartOf=docker\.service$/m);
		assert.match(unit, /^ExecStart=\/bin\/sh \/etc\/atc-vpn-guards\/apply$/m);
		assert.match(unit, /^WantedBy=multi-user\.target docker\.service$/m);
		assert.doesNotMatch(unit, /^\t/m);
		// after the agent is gone, so the two never set the rules side by side
		assert.ok(
			r.calls.indexOf('atc-agent.service') < r.calls.indexOf('enable --now atc-vpn-guards')
		);
		// which ports, and how to take the unit away
		assert.match(r.out, /kapalı kalır: 5432\/tcp 9000\/udp\n/);
		assert.match(r.out, /systemctl disable --now atc-vpn-guards && rm -r \/etc\/atc-vpn-guards/);
	}
});

// regression: the timer that
// puts the earlier settings back needs no agent, so it would have changed them minutes after the
// panel was taken off, with nobody there to be told
test('a change that waits to be kept stays, and nothing puts the earlier settings back later', () => {
	const waiting = 'var/lib/atc-server/undo/ssh.waiting.json';
	const done = 'var/lib/atc-server/undo/firewall.done.json';
	for (const args of [['--yes'], ['--stop-hosting', '--yes']]) {
		const r = run(args, { [waiting]: '{}', [done]: '{}' });
		assert.equal(r.status, 0, r.out);
		assert.equal(existsSync(join(r.root, waiting)), false);
		// what happened earlier stays written down
		assert.equal(existsSync(join(r.root, done)), true);
		for (const area of ['ssh', 'firewall'])
			assert.match(r.calls, new RegExp(`^stop atc-undo-${area}\\.timer$`, 'm'));
		// after the agent is gone: it does not put them back by its own clock either
		assert.ok(r.calls.indexOf('atc-agent.service') < r.calls.indexOf('stop atc-undo-ssh.timer'));
		assert.match(r.out, /SSH ayarlarındaki deneme süresi bitirildi: şu anki ayarlar kalır/);
		assert.doesNotMatch(r.out, /Güvenlik duvarındaki deneme süresi/);
	}
	// nothing waits: nothing is said
	assert.doesNotMatch(run(['--yes']).out, /deneme süresi/);
});

// regression: with the
// panel gone and the sites staying, a site with a password would have answered nobody
test('the sites with a password are checked by Caddy itself once the panel is gone', () => {
	const key = siteRuleKey(Buffer.alloc(32, 9).toString('base64'));
	const hash = '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA';
	const asks = {
		handler: 'reverse_proxy',
		upstreams: [{ dial: '127.0.0.1:3900' }],
		rewrite: { method: 'GET', uri: SITE_AUTH_URI },
		headers: {
			request: {
				delete: ['*'],
				set: { [SITE_RULE_HEADER]: [signSiteRule({ site: 'shop', user: 'böb', hash }, key)] }
			}
		},
		handle_response: [{ match: { status_code: [2] }, routes: [] }]
	};
	const site = { handler: 'file_server', root: '/srv/sites/shop/current' };
	const config = JSON.stringify({
		apps: {
			http: {
				servers: {
					atc: {
						routes: [
							{
								handle: [{ handler: 'subroute', routes: [{ handle: [asks] }, { handle: [site] }] }]
							},
							{ handle: [{ handler: 'reverse_proxy', upstreams: [{ dial: '127.0.0.1:3900' }] }] }
						]
					}
				}
			}
		}
	});
	const file = 'etc/caddy/atc.json';
	const r = run(['--yes'], { [file]: config });
	assert.equal(r.status, 0, r.out);
	const after = JSON.parse(readFileSync(join(r.root, file), 'utf8'));
	const [first, second] = after.apps.http.servers.atc.routes[0].handle[0].routes;
	assert.deepEqual(first.handle, [
		{
			handler: 'authentication',
			providers: {
				http_basic: {
					accounts: [{ username: 'böb', password: hash }],
					hash: { algorithm: 'argon2id' },
					hash_cache: {},
					realm: 'restricted'
				}
			}
		}
	]);
	// the site itself and the way to the panel are as they were
	assert.deepEqual(second.handle, [site]);
	assert.deepEqual(
		after.apps.http.servers.atc.routes[1],
		JSON.parse(config).apps.http.servers.atc.routes[1]
	);
	assert.doesNotMatch(readFileSync(join(r.root, file), 'utf8'), /site-auth|x-atc-site-rule/);
	// Caddy takes it after the panel is gone, and whoever took the panel off is told
	assert.ok(r.calls.indexOf('atc-panel.service') < r.calls.indexOf('reload caddy'));
	assert.match(r.out, /parolasını bundan sonra Caddy kendisi denetler: shop\n/);
	assert.equal(statSync(join(r.root, file)).mode & 0o777, 0o640);

	// Caddy goes back to its own configuration with --stop-hosting: the panel's is left alone
	const stopped = run(['--stop-hosting', '--yes'], { [file]: config });
	assert.equal(readFileSync(join(stopped.root, file), 'utf8'), config);
	assert.doesNotMatch(stopped.out, /Caddy kendisi denetler/);

	// a configuration without such a site is not written again, and nothing is said
	const plain = JSON.stringify({ apps: { http: { servers: { atc: { routes: [] } } } } });
	const none = run(['--yes'], { [file]: plain });
	assert.equal(readFileSync(join(none.root, file), 'utf8'), plain);
	assert.doesNotMatch(none.calls, /caddy/);
	assert.doesNotMatch(none.out, /Caddy kendisi/);

	// a rule that does not read: the site is closed, never open
	const broken = JSON.parse(config);
	broken.apps.http.servers.atc.routes[0].handle[0].routes[0].handle[0].headers.request.set[
		SITE_RULE_HEADER
	] = ['%%%'];
	const closed = run(['--yes'], { [file]: JSON.stringify(broken) });
	assert.equal(closed.status, 0, closed.out);
	assert.deepEqual(
		JSON.parse(readFileSync(join(closed.root, file), 'utf8')).apps.http.servers.atc.routes[0]
			.handle[0].routes[0].handle,
		[{ handler: 'static_response', status_code: 503 }]
	);
});

test('nothing is left behind when no port is guarded', () => {
	for (const more of [{}, { 'var/lib/atc-server/vpn-guards.v4': '' }]) {
		const r = run(['--yes'], more);
		assert.equal(r.status, 0, r.out);
		assert.ok(!existsSync(join(r.root, 'etc/atc-vpn-guards')));
		assert.ok(!existsSync(join(r.root, 'etc/systemd/system/atc-vpn-guards.service')));
		assert.doesNotMatch(r.calls, /atc-vpn-guards/);
		assert.doesNotMatch(r.out, /atc-vpn-guards/);
	}
});

test('the firewall rules of the VPN that stay are named with the command that removes each', () => {
	const r = run(['--yes']);
	assert.equal(r.status, 0, r.out);
	assert.match(r.out, /^ {4}ufw delete allow in on wg0 to any port 22 proto tcp$/m);
	assert.match(r.out, /^ {4}ufw delete deny 22\/tcp$/m);
	// the administrator's own rules are not the VPN's
	assert.doesNotMatch(r.out, /ufw delete allow 80,443/);
});

// The script the unit runs, against stand-ins for iptables that keep what they were given.
/** @param {{ chain?: boolean, held?: string[] }} o */
function guard(o = {}) {
	const root = tempDir('atc-guards-');
	const bin = join(root, 'bin');
	mkdirSync(bin);
	const held = (o.held ?? []).map((l) => `-A DOCKER-USER ${l}`).join('\n');
	for (const family of ['iptables', 'ip6tables']) {
		// -S answers with the chain when it is there (made by -N at the latest)
		writeFileSync(
			join(bin, family),
			`#!/bin/sh\necho "${family} $*" >> "${root}/calls"\ncase "$*" in\n*"-N DOCKER-USER") touch "${root}/${family}.chain";;\n*"-S DOCKER-USER") [ -e "${root}/${family}.chain" ] || exit 1; printf '%s\\n' '-N DOCKER-USER' '${held}' '-A DOCKER-USER -j RETURN';;\nesac\n`
		);
		writeFileSync(
			join(bin, `${family}-restore`),
			`#!/bin/sh\necho "${family}-restore $*" >> "${root}/calls"\ncat > "${root}/${family}.fed"\n`
		);
		chmodSync(join(bin, family), 0o755);
		chmodSync(join(bin, `${family}-restore`), 0o755);
		if (o.chain) writeFileSync(join(root, `${family}.chain`), '');
	}
	const dir = join(root, 'etc');
	mkdirSync(dir);
	writeFileSync(join(dir, 'v4'), GUARDS['var/lib/atc-server/vpn-guards.v4']);
	const script = join(dir, 'apply');
	writeFileSync(script, readFileSync(resolve(import.meta.dirname, '../install/vpn-guards.sh')));
	const r = spawnSync('sh', [script], {
		encoding: 'utf8',
		env: { PATH: `${bin}:/usr/bin:/bin` }
	});
	const read = (/** @type {string} */ f) =>
		existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : null;
	return { status: r.status, out: r.stdout + r.stderr, calls: read('calls') ?? '', read };
}

test('the unit sets the rules before Docker has made its chain', () => {
	const r = guard();
	assert.equal(r.status, 0, r.out);
	assert.match(r.calls, /^iptables -w 10 -N DOCKER-USER$/m);
	assert.equal(
		r.read('iptables.fed'),
		`*filter\n${GUARDS['var/lib/atc-server/vpn-guards.v4']}COMMIT\n`
	);
	assert.match(r.calls, /^iptables-restore -w 10 --noflush$/m);
	// no rules for IPv6 were left: that family is not touched
	assert.doesNotMatch(r.calls, /ip6tables/);
});

test('run again, it takes out the rules that stand in the same step: none stands twice', () => {
	const r = guard({ chain: true, held: [DROP, '-p tcp --dport 1 -j ACCEPT'] });
	assert.equal(r.status, 0, r.out);
	assert.doesNotMatch(r.calls, /-N DOCKER-USER/);
	const fed = r.read('iptables.fed')?.split('\n') ?? [];
	assert.equal(fed[1], `-D DOCKER-USER ${DROP}`);
	// somebody else's rule in the chain is left alone
	assert.ok(!fed.some((l) => l.includes('--dport 1')));
	assert.equal(fed.filter((l) => l.startsWith('-I DOCKER-USER')).length, 3);
	assert.equal(fed.at(-2), 'COMMIT');
});

test('the limit on where the apps connect goes with the panel, which followed its names', () => {
	const unit = 'etc/systemd/system/atc-walls.service';
	const rules = 'var/lib/atc-walls/rules.nft';
	const r = run(['--yes'], { [unit]: '[Unit]\n', [rules]: 'table inet atc_walls {}\n' });
	assert.equal(r.status, 0, r.out);
	assert.ok(!existsSync(join(r.root, unit)));
	assert.ok(!existsSync(join(r.root, 'var/lib/atc-walls')));
	assert.match(
		r.out,
		/bağlanabileceğini sınırlayan kurallar kalktı|limited where the apps connect to are gone/
	);
	// a server without one hears nothing of it
	assert.doesNotMatch(run(['--yes']).out, /bağlanabileceğini sınırlayan|limited where the apps/);
});
