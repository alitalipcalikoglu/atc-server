// DNS servers, the time of the daily patches, swappiness and the system language. Each setting is
// one file of its own beside the distribution's, so removing the file restores the default.
import { Resolver } from 'node:dns/promises';
import { mkdir, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { exec } from '../exec.ts';
import { defineOp } from './registry.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';

type Settings = OpResult<'system.settings'>;
const read = (path: string): Promise<string> => readFile(path, 'utf8').catch(() => '');
async function write(path: string, text: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, text);
}

// ---- DNS ----------------------------------------------------------------------------------------
const DNS_CONF = '/etc/systemd/resolved.conf.d/atc-server.conf';
/** Names that exist for sure; one answer is enough. */
const PROBES = ['ubuntu.com', 'debian.org'];

/** `resolvectl dns` → the servers of all links, without doubles; `Global:` is ours or the admin's. */
export function parseDns(text: string): { global: string[]; links: string[] } {
	const global: string[] = [];
	const links: string[] = [];
	for (const line of text.split('\n')) {
		const m = /^(Global|Link \d+ \([^)]*\)):\s*(.*)$/.exec(line.trim());
		if (!m) continue;
		const into = m[1] === 'Global' ? global : links;
		for (const ip of m[2]!.split(/\s+/)) if (ip && !into.includes(ip)) into.push(ip);
	}
	return { global, links };
}
/** The empty `DNS=` drops servers set elsewhere; `~.` sends every name to ours, not to the link's. */
export const dnsConf = (servers: readonly string[]): string =>
	`# Written by ATC Server (Server > Settings)\n[Resolve]\nDNS=\nDNS=${servers.join(' ')}\nDomains=~.\n`;
export const ownDns = (conf: string): string[] =>
	(/^DNS=(.+)$/m.exec(conf)?.[1] ?? '').split(/\s+/).filter(Boolean);

async function dns(): Promise<Settings['dns']> {
	const [target, conf, status] = await Promise.all([
		realpath('/etc/resolv.conf').catch(() => ''),
		read(DNS_CONF),
		exec('resolvectl', ['dns'], { timeoutMs: 10_000 }).catch(() => ({ stdout: '' }))
	]);
	const own = ownDns(conf);
	const { global, links } = parseDns(status.stdout);
	return {
		// another program that writes resolv.conf would make the setting a lie
		available: target.startsWith('/run/systemd/resolve/'),
		own,
		network: own.length > 0 ? links : [...new Set([...global, ...links])]
	};
}

async function answers(server: string): Promise<boolean> {
	const resolver = new Resolver({ timeout: 2500, tries: 2 });
	resolver.setServers([server]);
	const found = await Promise.all(
		PROBES.map((name) =>
			resolver.resolve4(name).then(
				(a) => a.length > 0,
				() => false
			)
		)
	);
	return found.includes(true);
}
async function systemResolves(): Promise<boolean> {
	// the links hand their servers over again after a restart, which takes a moment
	for (let i = 0; i < 5; i++) {
		for (const name of PROBES) {
			const r = await exec('resolvectl', ['query', name], { timeoutMs: 8000 }).catch(() => null);
			if (r) return true;
		}
		await new Promise((r) => setTimeout(r, 1000));
	}
	return false;
}

defineOp('system.setDns', async ({ servers }) => {
	if (!(await dns()).available)
		throw new AgentError('conflict', 'systemd-resolved does not manage /etc/resolv.conf');
	const tried = await Promise.all(servers.map(async (s) => ({ s, ok: await answers(s) })));
	const silent = tried.filter((t) => !t.ok).map((t) => t.s);
	if (silent.length > 0) return { ok: false, silent };
	const before = await read(DNS_CONF);
	const apply = async (text: string): Promise<void> => {
		if (text) await write(DNS_CONF, text);
		else await rm(DNS_CONF, { force: true });
		await exec('systemctl', ['restart', 'systemd-resolved'], { timeoutMs: 30_000 });
	};
	try {
		await apply(servers.length > 0 ? dnsConf(servers) : '');
		if (await systemResolves()) return { ok: true, silent: [] };
	} catch (e) {
		await apply(before);
		throw e;
	}
	await apply(before);
	return { ok: false, silent: [] };
});

// ---- daily patches ------------------------------------------------------------------------------
const TIMER = 'apt-daily-upgrade.timer';
const TIMER_CONF = `/etc/systemd/system/${TIMER}.d/atc-server.conf`;
const TIMER_STAMP = `/var/lib/systemd/timers/stamp-${TIMER}`;
// apt reads its directory in name order: after the distribution's 50unattended-upgrades
const REBOOT_CONF = '/etc/apt/apt.conf.d/99zz-atc-server';

/** `OnCalendar=*-*-* 06:00:00` of `systemctl show`; any other schedule is not a daily time. */
export const parseDailyTime = (text: string): string | null =>
	/OnCalendar=\*-\*-\* (\d\d:\d\d):00 /.exec(text)?.[1] ?? null;
/** `Automatic-Reboot-Time "04:00"` of `apt-config dump`; "now" (the default) is no time. */
export const parseRebootTime = (text: string): string | null =>
	/^Unattended-Upgrade::Automatic-Reboot-Time\s+"(\d\d:\d\d)";/im.exec(text)?.[1] ?? null;
export const timerConf = (time: string): string =>
	`# Written by ATC Server (Server > Settings)\n[Timer]\nOnCalendar=\nOnCalendar=*-*-* ${time}:00\nRandomizedDelaySec=10m\n`;
export const rebootConf = (reboot: boolean, time: string): string =>
	`// Written by ATC Server (Server > Settings)\nUnattended-Upgrade::Automatic-Reboot "${String(reboot)}";\nUnattended-Upgrade::Automatic-Reboot-Time "${time}";\n`;

export const patchTime = (): Promise<string | null> =>
	exec('systemctl', ['show', TIMER, '-p', 'TimersCalendar'], { timeoutMs: 10_000 }).then(
		(r) => parseDailyTime(r.stdout),
		() => null
	);

defineOp('system.setPatchTime', async ({ time, reboot, rebootTime }) => {
	await write(TIMER_CONF, timerConf(time));
	await write(REBOOT_CONF, rebootConf(reboot, rebootTime));
	const state = await exec('systemctl', ['is-active', TIMER], {
		timeoutMs: 10_000,
		okCodes: [0, 3, 4]
	});
	await exec('systemctl', ['daemon-reload'], { timeoutMs: 60_000 });
	if (state.stdout.trim() === 'active') {
		// The timer is persistent: a time earlier today would count as missed and run at once.
		// Its stamp says "ran just now", so the next run is the next chosen time.
		await exec('systemctl', ['stop', TIMER], { timeoutMs: 30_000 });
		try {
			const now = new Date();
			await utimes(TIMER_STAMP, now, now).catch(() => write(TIMER_STAMP, ''));
		} finally {
			await exec('systemctl', ['start', TIMER], { timeoutMs: 30_000 });
		}
	}
	return { ok: true as const };
});

// ---- swappiness ---------------------------------------------------------------------------------
// after 99-sysctl.conf, which is the admin's /etc/sysctl.conf
const SYSCTL_CONF = '/etc/sysctl.d/99-zz-atc-server.conf';

defineOp('system.setSwappiness', async ({ value }) => {
	// the running kernel first: where it refuses (a container), nothing is saved
	await exec('sysctl', ['-w', `vm.swappiness=${value}`], { timeoutMs: 10_000 });
	await write(
		SYSCTL_CONF,
		`# Written by ATC Server (Server > Settings)\nvm.swappiness = ${value}\n`
	);
	return { ok: true as const };
});

// ---- language -----------------------------------------------------------------------------------
/** `/usr/share/i18n/SUPPORTED` → the UTF-8 ones; the others break every modern program. */
export const parseSupportedLocales = (text: string): string[] =>
	text
		.split('\n')
		.map((l) => /^(\S+) UTF-8$/.exec(l.trim())?.[1])
		.filter((l): l is string => !!l);
/** `locale -a` prints `tr_TR.utf8` for `tr_TR.UTF-8`. */
export const localeKey = (name: string): string => name.toLowerCase().replace('utf-8', 'utf8');
export const parseLang = (text: string): string =>
	/^LANG="?([^"\s]+)"?$/m.exec(text)?.[1] ?? 'C.UTF-8';

async function locales(): Promise<{ current: string; installed: string[]; all: string[] }> {
	const [file, supported, list] = await Promise.all([
		read('/etc/default/locale').then(async (t) => t || (await read('/etc/locale.conf'))),
		read('/usr/share/i18n/SUPPORTED'),
		exec('localectl', ['list-locales'], { timeoutMs: 10_000 }).catch(() => ({ stdout: '' }))
	]);
	const current = parseLang(file);
	const installed = list.stdout.split('\n').filter(Boolean);
	return {
		current,
		installed,
		all: [...new Set(['C.UTF-8', current, ...installed, ...parseSupportedLocales(supported)])]
	};
}

defineOp('system.setLocale', async ({ locale }) => {
	const { installed, all } = await locales();
	if (!all.includes(locale)) throw new AgentError('bad_request', `unknown locale ${locale}`);
	if (!new Set([...installed, 'C.UTF-8'].map(localeKey)).has(localeKey(locale)))
		await exec('locale-gen', [locale], { timeoutMs: 300_000, worker: true });
	await exec('localectl', ['set-locale', `LANG=${locale}`], { timeoutMs: 30_000 });
	return { ok: true as const };
});

/** The part of `system.settings` this file answers for. */
export async function hostSettings(): Promise<Pick<Settings, 'dns' | 'swappiness' | 'locale'>> {
	const [d, swappiness, l] = await Promise.all([dns(), read('/proc/sys/vm/swappiness'), locales()]);
	return {
		dns: d,
		swappiness: Number(swappiness.trim() || 60),
		locale: { current: l.current, all: l.all }
	};
}
