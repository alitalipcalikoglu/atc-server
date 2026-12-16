// Server clock and identity settings (timezone, NTP, hostname) through the root agent; a fake
// state under ATC_E2E_FAKE_STATS=1 so the E2E suite can change them without a real agent.
import { AgentError } from '#lib/shared/agent/protocol.js';
import { agent } from '#lib/server/agent/client.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import type { OpResult } from '#lib/shared/agent/ops.js';

export type SystemSettings = OpResult<'system.settings'>;
export const SWAP_JOB = 'system.swap';

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';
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
		autoReboot: false,
		rebootRequired: true
	}
};
const FAKE_ZONES = [
	'Etc/UTC',
	'Europe/Istanbul',
	'Europe/Berlin',
	'America/New_York',
	'Asia/Tokyo'
];

export async function loadSystemSettings(): Promise<SystemSettings | null> {
	if (fake()) return { ...fakeState, localTime: new Date().toISOString(), timezones: FAKE_ZONES };
	try {
		return await agent.call('system.settings', {});
	} catch {
		return null;
	}
}

export async function setTimezone(timezone: string): Promise<void> {
	if (fake()) {
		if (!FAKE_ZONES.includes(timezone)) throw new Error(`unknown timezone ${timezone}`);
		fakeState.timezone = timezone;
		return;
	}
	await agent.call('system.setTimezone', { timezone });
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
					: `fallocate ${sizeBytes} bytes, mkswap, swapon`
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

export async function setHostname(hostname: string): Promise<void> {
	if (fake()) {
		fakeState.hostname = hostname;
		return;
	}
	await agent.call('system.setHostname', { hostname });
}
