// Server clock and identity settings (timezone, NTP, hostname) through the root agent; a fake
// state under ATC_E2E_FAKE_STATS=1 so the E2E suite can change them without a real agent.
import { pageReads, type Reads } from '#lib/server/platform/reads.js';
import { hostname as osHostname } from 'node:os';
import { rememberHostname } from '#lib/server/panel/own-hostnames.js';
import { fake } from '#lib/server/fake.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { standsFor } from '#lib/server/agent/checked.js';
import { agent } from '#lib/server/agent/client.js';
import { startJob, type Job } from '#lib/server/platform/jobs.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';
import type { PatchRun } from '#lib/patches.js';
import { publicIp, serverNote, type PublicIp } from '#lib/server/panel/server-identity.js';
import { listUpdates } from '#lib/server/host/system.js';

/** Everything on the Server › Settings tab: the agent's answer and what the panel adds to it. */
export type SystemSettings = OpResult<'system.settings'> & {
	note: string;
	publicIp: PublicIp | null;
	patchRuns: PatchRun[];
	pendingPatches: string[] | null;
};
export const SWAP_JOB = 'system.swap';

const fakeState = {
	hostname: 'atc-demo',
	timezone: 'Etc/UTC',
	ntp: true,
	ntpSynchronized: true,
	network: [
		{
			name: 'enp0s5',
			state: 'up',
			mac: '00:1c:42:5f:a3:21',
			ipv4: ['10.211.55.6/24'],
			ipv6: ['fdb2:2c26:f4e4::21c/64']
		},
		{ name: 'docker0', state: 'down', mac: '02:42:ac:11:00:01', ipv4: ['172.17.0.1/16'], ipv6: [] }
	],
	swap: {
		totalBytes: 4 * 1024 ** 3,
		usedBytes: 120 * 1024 ** 2,
		file: '/swap.img'
	} as SystemSettings['swap'],
	autoUpdates: {
		installed: true,
		enabled: true,
		lastRunAt: '2026-12-16T03:35:02.000Z',
		nextRunAt: '2026-12-17T03:53:52.000Z',
		time: '06:00' as string | null,
		autoReboot: false,
		rebootTime: null as string | null,
		rebootRequired: true
	},
	identity: {
		os: 'Ubuntu 22.04.5 LTS',
		supportEnd: '2027-06-01',
		extendedSupportEnd: '2032-04-21',
		extendedSupportName: 'Ubuntu Pro',
		virtualization: 'kvm',
		vendor: 'QEMU',
		product: 'Standard PC'
	},
	dns: { available: true, own: [] as string[], network: ['10.211.55.1'] },
	swappiness: 60,
	memoryGuard: true,
	locale: {
		current: 'en_US.UTF-8',
		all: ['C.UTF-8', 'en_US.UTF-8', 'de_DE.UTF-8', 'tr_TR.UTF-8']
	}
};
const FAKE_RUNS: PatchRun[] = [
	{ startedAt: '2026-12-16T03:35:01.000Z', result: 'nothing', packages: [], kept: [], error: null },
	{
		startedAt: '2026-12-15T06:44:26.000Z',
		result: 'download',
		packages: [],
		kept: [],
		error: null
	},
	{
		startedAt: '2026-12-15T03:08:26.000Z',
		result: 'installed',
		packages: [{ name: 'sudo', from: '1.9.9-1ubuntu2.7', to: '1.9.9-1ubuntu2.8' }],
		kept: [{ name: 'grub-common', reason: 'config' }],
		error: null
	},
	{
		startedAt: '2026-12-14T03:12:10.000Z',
		result: 'failed',
		packages: [],
		kept: [{ name: 'openssl', reason: 'failed' }],
		error: 'installArchives() failed'
	}
];
const FAKE_ZONES = [
	'Etc/UTC',
	'Europe/Istanbul',
	'Europe/Berlin',
	'America/New_York',
	'Asia/Tokyo'
];

export async function loadSystemSettings(
	reads: Reads = pageReads('system')
): Promise<SystemSettings | null> {
	const pending = listUpdates(false).then(
		(u) => u.packages.filter((p) => p.security).map((p) => p.name),
		() => null
	);
	const own = async (base: OpResult<'system.settings'>, runs: PatchRun[]) => ({
		...base,
		note: serverNote(),
		publicIp: publicIp(base.network),
		patchRuns: runs,
		pendingPatches: await pending
	});
	if (fake())
		return own(
			standsFor('system.settings', {
				...fakeState,
				localTime: new Date().toISOString(),
				timezones: FAKE_ZONES
			}),
			FAKE_RUNS
		);
	try {
		const [base, patches] = await Promise.all([
			agent.call('system.settings', {}),
			// a history that could not be read is not an empty one: the page says so
			reads.or(agent.call('system.patchRuns', {}), { runs: [] }, 'system.patchRuns')
		]);
		return await own(base, patches.runs);
	} catch {
		return null;
	}
}

/** Saves the DNS servers; those that do not answer are refused by name. */
export async function setDns(servers: string[]): Promise<void> {
	// 192.0.2.0/24 is the documentation range: the fake host's servers that never answer
	const silent = servers.filter((s) => s.startsWith('192.0.2.'));
	const r = fake()
		? { ok: silent.length === 0, silent }
		: await agent.call('system.setDns', { servers }, { timeoutMs: 120_000 });
	if (r.silent.length > 0)
		throw new Error(m.server_settings_dns_silent({ servers: r.silent.join(', ') }));
	if (!r.ok) throw new Error(m.server_settings_dns_reverted());
	if (fake()) fakeState.dns.own = servers;
}

export async function setPatchTime(p: {
	time: string;
	reboot: boolean;
	rebootTime: string;
}): Promise<void> {
	if (fake()) {
		Object.assign(fakeState.autoUpdates, {
			time: p.time,
			autoReboot: p.reboot,
			rebootTime: p.rebootTime
		});
		return;
	}
	await agent.call('system.setPatchTime', p, { timeoutMs: 120_000 });
}

export async function setSwappiness(value: number): Promise<void> {
	if (fake()) fakeState.swappiness = value;
	else await agent.call('system.setSwappiness', { value });
}

export async function setMemoryGuard(enabled: boolean): Promise<void> {
	if (fake()) fakeState.memoryGuard = enabled;
	else await agent.call('system.setMemoryGuard', { enabled });
}

export const LOCALE_JOB = 'system.locale';

/** Generates and sets the system language: `locale-gen` can take minutes, so it runs as a job. */
export function setLocale(locale: string): Job {
	return startJob(
		LOCALE_JOB,
		async (emit, signal) => {
			emit(`locale-gen ${locale}`);
			if (fake()) fakeState.locale.current = locale;
			else await agent.call('system.setLocale', { locale }, { timeoutMs: 360_000, signal });
			emit(`LANG=${locale}`);
		},
		{ exclusive: true, cancellable: true }
	);
}

export async function setTimezone(timezone: string): Promise<void> {
	if (fake()) {
		if (!FAKE_ZONES.includes(timezone)) throw new Error(`unknown timezone ${timezone}`);
		fakeState.timezone = timezone;
		return;
	}
	await agent.call('system.setTimezone', { timezone });
	followTimezone(timezone);
}

/**
 * Node reads the time zone when the process starts and does not see it change: the schedules shown
 * as "server time", the nightly work and the days and weeks of the retention went on in the old
 * zone until the panel was started again. Assigning TZ makes Node read the zone anew.
 */
export function followTimezone(timezone: string): void {
	process.env.TZ = timezone;
}

export async function setNtp(enabled: boolean): Promise<void> {
	if (fake()) {
		fakeState.ntp = enabled;
		fakeState.ntpSynchronized = enabled;
		return;
	}
	await agent.call('system.setNtp', { enabled });
}

/** Resizes (or removes, with 0) the swap file as a job: fallocate on a big file takes a while. */
export function setSwap(sizeBytes: number): Job {
	return startJob(
		SWAP_JOB,
		async (emit) => {
			emit(
				sizeBytes === 0
					? 'swapoff + remove swap file'
					: `new swap file of ${sizeBytes} bytes on, then the old one off`
			);
			if (fake()) {
				fakeState.swap = {
					totalBytes: sizeBytes,
					usedBytes: 0,
					file: sizeBytes ? '/swapfile' : null
				};
				emit(`swap is now ${sizeBytes} bytes`);
				return { ok: true, totalBytes: sizeBytes };
			}
			const r = await agent.call('system.setSwap', { sizeBytes }, { timeoutMs: 30 * 60_000 });
			emit(`swap is now ${r.totalBytes} bytes`);
			return { ok: true, totalBytes: r.totalBytes };
		},
		{ exclusive: true }
	);
}

export async function setAutoUpdates(enabled: boolean): Promise<void> {
	if (fake()) {
		fakeState.autoUpdates.enabled = enabled;
		return;
	}
	await agent.call('system.setAutoUpdates', { enabled });
}

/** The machine goes down; the agent usually dies before it answers, which is not an error. */
export async function powerOff(): Promise<void> {
	if (fake()) return;
	try {
		await agent.call('system.poweroff', {}, { timeoutMs: 10_000 });
	} catch (err) {
		if (err instanceof AgentError && err.code === 'forbidden') throw err;
	}
}

/** Sets the name; resolves with the reason when the server's own /etc/hosts could not follow. */
export async function setHostname(hostname: string): Promise<string | null> {
	if (fake()) {
		fakeState.hostname = hostname;
		return null;
	}
	const before = osHostname();
	const r = await agent.call('system.setHostname', { hostname });
	// the backups taken under the old name stay this server's own
	if (before !== hostname) rememberHostname(before);
	return r.warning ?? null;
}
