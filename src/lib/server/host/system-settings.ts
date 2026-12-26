// Server clock and identity settings (timezone, NTP, hostname) through the root agent.
import { pageReads, type Reads } from '#lib/server/platform/reads.js';
import { hostname as osHostname } from 'node:os';
import { rememberHostname } from '#lib/server/panel/own-hostnames.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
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
	const r = await agent.call('system.setDns', { servers }, { timeoutMs: 120_000 });
	if (r.silent.length > 0)
		throw new Error(m.server_settings_dns_silent({ servers: r.silent.join(', ') }));
	if (!r.ok) throw new Error(m.server_settings_dns_reverted());
}

export async function setPatchTime(p: {
	time: string;
	reboot: boolean;
	rebootTime: string;
}): Promise<void> {
	await agent.call('system.setPatchTime', p, { timeoutMs: 120_000 });
}

export async function setSwappiness(value: number): Promise<void> {
	await agent.call('system.setSwappiness', { value });
}

export async function setMemoryGuard(enabled: boolean): Promise<void> {
	await agent.call('system.setMemoryGuard', { enabled });
}

export const LOCALE_JOB = 'system.locale';

/** Generates and sets the system language: `locale-gen` can take minutes, so it runs as a job. */
export function setLocale(locale: string): Job {
	return startJob(
		LOCALE_JOB,
		async (emit, signal) => {
			emit(`locale-gen ${locale}`);
			await agent.call('system.setLocale', { locale }, { timeoutMs: 360_000, signal });
			emit(`LANG=${locale}`);
		},
		{ exclusive: true, cancellable: true }
	);
}

export async function setTimezone(timezone: string): Promise<void> {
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
			const r = await agent.call('system.setSwap', { sizeBytes }, { timeoutMs: 30 * 60_000 });
			emit(`swap is now ${r.totalBytes} bytes`);
			return { ok: true, totalBytes: r.totalBytes };
		},
		{ exclusive: true }
	);
}

export async function setAutoUpdates(enabled: boolean): Promise<void> {
	await agent.call('system.setAutoUpdates', { enabled });
}

/** The machine goes down; the agent usually dies before it answers, which is not an error. */
export async function powerOff(): Promise<void> {
	try {
		await agent.call('system.poweroff', {}, { timeoutMs: 10_000 });
	} catch (err) {
		if (err instanceof AgentError && err.code === 'forbidden') throw err;
	}
}

/** Sets the name; resolves with the reason when the server's own /etc/hosts could not follow. */
export async function setHostname(hostname: string): Promise<string | null> {
	const before = osHostname();
	const r = await agent.call('system.setHostname', { hostname });
	// the backups taken under the old name stay this server's own
	if (before !== hostname) rememberHostname(before);
	return r.warning ?? null;
}
