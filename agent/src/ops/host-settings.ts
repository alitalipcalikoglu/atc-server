// DNS servers, swappiness and the system language. Each setting is
// one file of its own beside the distribution's, so removing the file restores the default.
import { setTimeout as sleep } from 'node:timers/promises';
import { notUndone, undoAll } from '../undone.ts';
import { cleanup } from '../cancel.ts';
import { Resolver } from 'node:dns/promises';
import { realpath, rm } from 'node:fs/promises';
import { exec } from '../exec.ts';
import { read, write } from '../os/files.ts';
import { platform } from '../os/index.ts';
import { GUARD_OFF, guardOn } from '../memory-watch.ts';
import { forgetStarts } from '../os/units.ts';
import { defineOp } from './registry.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';

type Settings = OpResult<'system.settings'>;

// ---- DNS ----------------------------------------------------------------------------------------
const DNS_CONF = '/etc/systemd/resolved.conf.d/atc-server.conf';
// Names that exist for sure; one answer is enough. dup-check: allow os-specific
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
/** `nameserver` lines of /etc/resolv.conf. */
export const parseResolvConf = (text: string): string[] => [
	...new Set([...text.matchAll(/^nameserver\s+(\S+)/gm)].map((m) => m[1]!))
];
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
	// another program that writes resolv.conf would make the setting a lie
	if (!target.startsWith('/run/systemd/resolve/'))
		return { available: false, own: [], network: parseResolvConf(await read('/etc/resolv.conf')) };
	return {
		available: true,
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
		await sleep(1000);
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
		await forgetStarts('systemd-resolved');
		await exec('systemctl', ['restart', 'systemd-resolved'], { timeoutMs: 30_000 });
	};
	try {
		await apply(servers.length > 0 ? dnsConf(servers) : '');
		if (await systemResolves()) return { ok: true, silent: [] };
	} catch (e) {
		// cancelled as well: the resolver must not go on with servers nobody has seen answer
		throw await undoAll(e, [
			{ what: 'the name servers of before', run: () => cleanup(() => apply(before)) }
		]);
	}
	// the new ones resolve nothing: back to those of before, and when that fails too it is said,
	// or the answer "they do not work" leaves a server that resolves no name at all
	await cleanup(() => apply(before)).catch((err: unknown) => {
		throw notUndone(
			new AgentError('exec_failed', 'the server resolves no name with these servers'),
			[{ what: 'the name servers of before', err }]
		);
	});
	return { ok: false, silent: [] };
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

// ---- the memory watch ----------------------------------------------------------------------------
defineOp('system.setMemoryGuard', async ({ enabled }) => {
	if (enabled) await rm(GUARD_OFF, { force: true });
	else await write(GUARD_OFF, 'Written by ATC Server (Server > Settings)\n');
	return { ok: true as const };
});

// ---- language -----------------------------------------------------------------------------------
/** `locale -a` prints `tr_TR.utf8` for `tr_TR.UTF-8`. */
export const localeKey = (name: string): string => name.toLowerCase().replace('utf-8', 'utf8');
/** `localectl status`: `System Locale: LANG=tr_TR.UTF-8`, more variables on lines below it. */
export const parseLang = (text: string): string =>
	/(?:^|\s)LANG="?([^"\s]+)/m.exec(text)?.[1] ?? 'C.UTF-8';

async function locales(): Promise<{ current: string; installed: string[]; all: string[] }> {
	const [status, supported, list] = await Promise.all([
		exec('localectl', ['status'], { timeoutMs: 10_000 }).catch(() => ({ stdout: '' })),
		platform().locales?.supported() ?? [],
		exec('localectl', ['list-locales'], { timeoutMs: 10_000 }).catch(() => ({ stdout: '' }))
	]);
	const current = parseLang(status.stdout);
	const installed = list.stdout.split('\n').filter(Boolean);
	return {
		current,
		installed,
		all: [...new Set(['C.UTF-8', current, ...installed, ...supported])]
	};
}

defineOp('system.setLocale', async ({ locale }) => {
	const { installed, all } = await locales();
	if (!all.includes(locale)) throw new AgentError('bad_request', `unknown locale ${locale}`);
	if (!new Set([...installed, 'C.UTF-8'].map(localeKey)).has(localeKey(locale)))
		await platform().locales?.generate(locale);
	const own = platform().locales;
	if (own) await own.use(locale);
	else await exec('localectl', ['set-locale', `LANG=${locale}`], { timeoutMs: 30_000 });
	return { ok: true as const };
});

/** The part of `system.settings` this file answers for. */
export async function hostSettings(): Promise<
	Pick<Settings, 'dns' | 'swappiness' | 'memoryGuard' | 'locale'>
> {
	const [d, swappiness, l] = await Promise.all([dns(), read('/proc/sys/vm/swappiness'), locales()]);
	return {
		dns: d,
		swappiness: Number(swappiness.trim() || 60),
		memoryGuard: guardOn(),
		locale: { current: l.current, all: l.all }
	};
}
