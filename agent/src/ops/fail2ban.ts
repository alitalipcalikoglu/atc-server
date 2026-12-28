// fail2ban: the panel's jail settings, what it banned, and a ban or its end by hand.
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdir, readFile } from 'node:fs/promises';
import type { OpParams, OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { cleanup } from '../cancel.ts';
import { exec } from '../exec.ts';
import { log } from '../log.ts';
import { exists, hasProgram } from '../os/files.ts';
import { platform } from '../os/index.ts';
import { forgetStarts } from '../os/units.ts';
import { orTakenBack, writeOnTrial, writeRootFile } from '../root-file.ts';
import { sshdConfig } from '../sshd-settings.ts';
import { defineOp } from './registry.ts';
import { jobStep } from './stream.ts';

export const JAIL_FILE = '/etc/fail2ban/jail.d/atc.local';

/** `fail2ban-client status <jail>` text. */
export function parseJailStatus(
	name: string,
	text: string
): OpResult<'fail2ban.status'>['jails'][number] {
	const num = (label: string) => Number(new RegExp(`${label}:\\s*(\\d+)`).exec(text)?.[1] ?? 0);
	const banned = /Banned IP list:\s*(.*)$/m.exec(text)?.[1]?.trim() ?? '';
	return {
		name,
		currentlyFailed: num('Currently failed'),
		totalFailed: num('Total failed'),
		currentlyBanned: num('Currently banned'),
		totalBanned: num('Total banned'),
		bannedIps: banned ? banned.split(/\s+/) : []
	};
}

export function parseJailList(text: string): string[] {
	const m = /Jail list:\s*(.*)$/m.exec(text);
	return m?.[1]
		? m[1]
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean)
		: [];
}

export function jailLocal(c: OpParams<'fail2ban.config.set'>, sshPorts: readonly number[]): string {
	return [
		'# Written by ATC Server; edit through the panel.',
		'[sshd]',
		'enabled  = true',
		'backend  = systemd',
		`port     = ${sshPorts.join(',')}`,
		`maxretry = ${c.maxretry}`,
		`findtime = ${c.findtime}`,
		`bantime  = ${c.bantime}`,
		...(c.ignoreip.length ? [`ignoreip = ${[...LOOPBACK, ...c.ignoreip].join(' ')}`] : []),
		''
	].join('\n');
}
/** fail2ban's own default for `ignoreip`; written first so setting the option keeps it. */
const LOOPBACK = ['127.0.0.1/8', '::1'];

export function parseJailLocal(text: string): OpParams<'fail2ban.config.set'> | null {
	const get = (k: string) => new RegExp(`^${k}\\s*=\\s*(\\S+)`, 'm').exec(text)?.[1];
	const maxretry = get('maxretry');
	const findtime = get('findtime');
	const bantime = get('bantime');
	if (!maxretry || !findtime || !bantime) return null;
	const ignoreip = (/^ignoreip\s*=\s*(.*)$/m.exec(text)?.[1] ?? '')
		.split(/[\s,]+/)
		.filter((ip) => ip && !LOOPBACK.includes(ip));
	return { maxretry: Number(maxretry), findtime, bantime, ignoreip };
}

/** Right after a (re)start fail2ban-client fails until the server socket is up; wait for it. */
async function waitForFail2ban(maxMs = 15_000): Promise<boolean> {
	const until = Date.now() + maxMs;
	for (;;) {
		const r = await exec('fail2ban-client', ['ping'], { timeoutMs: 5_000, okCodes: [0, 255] });
		if (r.code === 0) return true;
		if (Date.now() > until) return false;
		await sleep(500);
	}
}

/**
 * fail2ban must answer after `what`, or `what` did not work: an install, a switch-on and a new
 * configuration used to say "done" over a service that never came up. The
 * last line of its journal goes with the error: it is where fail2ban says why.
 */
async function needFail2ban(what: string): Promise<void> {
	if (await waitForFail2ban()) return;
	const last = await exec('journalctl', ['-u', 'fail2ban', '-n', '1', '-o', 'cat', '--no-pager'], {
		timeoutMs: 10_000,
		okCodes: [0, 1]
	}).then(
		(r) => r.stdout.trim(),
		() => ''
	);
	throw new AgentError('exec_failed', notAnswering(what, last), { reason: 'fail2ban_silent' });
}
export const notAnswering = (what: string, lastLine: string): string =>
	`fail2ban does not answer after ${what}${lastLine ? `: ${lastLine.slice(0, 300)}` : ''}`;

/**
 * Keeps fail2ban's SSH jail on the ports sshd listens on: after the port moved it went on blocking
 * addresses on the old one only. Also at agent start, for a port changed before this existed or by
 * hand. Only the file the panel wrote is touched. True when it had to change.
 */
export async function syncJailPorts(
	os: {
		read: () => Promise<string>;
		write: (text: string) => Promise<void>;
		ports: () => Promise<number[]>;
		/** Loads the file into a fail2ban that runs; nothing to do for one that does not. */
		reload: () => Promise<void>;
	} = {
		read: () => readFile(JAIL_FILE, 'utf8').catch(() => ''),
		write: (text) => writeRootFile(JAIL_FILE, text),
		ports: async () => (await sshdConfig()).ports,
		reload: async () => {
			const up = await exec('systemctl', ['is-active', 'fail2ban'], { okCodes: [0, 3, 4] });
			if (up.code === 0) await reloadFail2ban();
		}
	}
): Promise<boolean> {
	const text = await os.read();
	const config = parseJailLocal(text);
	if (!config) return false;
	const next = jailLocal(config, await os.ports());
	if (next === text) return false;
	await os.write(next);
	try {
		await os.reload();
	} catch (e) {
		// The file is how the next look knows that something is owed: left as written, every later
		// one found it "already right" and the service kept the old port for good
		await os
			.write(text)
			.catch((err: unknown) => log.error({ err }, 'fail2ban: the SSH jail file was not put back'));
		throw e;
	}
	log.info('fail2ban: the SSH jail follows the new port');
	return true;
}
export const jailNotSynced = (err: unknown): void =>
	log.error({ err }, 'fail2ban: the SSH jail still guards the old port');

async function reloadFail2ban(): Promise<void> {
	await exec('fail2ban-client', ['reload'], { timeoutMs: 60_000 }).catch(async () => {
		await forgetStarts('fail2ban');
		await exec('systemctl', ['restart', 'fail2ban'], { timeoutMs: 60_000 });
	});
	await needFail2ban('its settings were loaded again');
}

defineOp('fail2ban.status', async () => {
	const installed = await hasProgram('fail2ban-client');
	const config = parseJailLocal(await readFile(JAIL_FILE, 'utf8').catch(() => ''));
	if (!installed) return { installed: false, active: false, config, jails: [] };
	const active =
		(await exec('systemctl', ['is-active', 'fail2ban'], { okCodes: [0, 3] })).stdout.trim() ===
		'active';
	if (!active) return { installed: true, active: false, config, jails: [] };
	const list = async () =>
		parseJailList((await exec('fail2ban-client', ['status'], { timeoutMs: 15_000 })).stdout);
	const jails = await list().catch(async () => {
		// just started: its socket is not there yet
		await waitForFail2ban();
		return list();
	});
	const out = await Promise.all(
		jails.map(async (j) =>
			parseJailStatus(
				j,
				(await exec('fail2ban-client', ['status', j], { timeoutMs: 15_000 })).stdout
			)
		)
	);
	return { installed: true, active: true, config, jails: out };
});

defineOp('fail2ban.install', async (_p, ctx) => {
	const step = jobStep(ctx);
	const { packages, fail2banPackages } = platform();
	await packages.refresh(step);
	await packages.install(fail2banPackages, step);
	const { ports } = await sshdConfig();
	if (!(await exists(JAIL_FILE))) {
		await mkdir('/etc/fail2ban/jail.d', { recursive: true });
		await writeRootFile(
			JAIL_FILE,
			jailLocal({ maxretry: 5, findtime: '10m', bantime: '1h', ignoreip: [] }, ports)
		);
		ctx.emit('log', { line: `wrote ${JAIL_FILE}` });
	}
	await step('systemctl', ['enable', 'fail2ban'], { timeoutMs: 60_000 });
	// the package has just started it; stopped before it answers, it hangs until systemd kills it
	const up = await exec('systemctl', ['is-active', 'fail2ban'], { okCodes: [0, 3, 4] });
	if (up.code === 0) await waitForFail2ban();
	await forgetStarts('fail2ban');
	await step('systemctl', ['restart', 'fail2ban'], { timeoutMs: 60_000 });
	await needFail2ban('the install');
	ctx.emit('log', { line: 'fail2ban is answering' });
	return { ok: true as const };
});

defineOp('fail2ban.set', async ({ active }) => {
	if (!(await hasProgram('fail2ban-client')))
		throw new AgentError('not_found', 'fail2ban is not installed');
	if (active) {
		await forgetStarts('fail2ban');
		await exec('systemctl', ['enable', '--now', 'fail2ban'], { timeoutMs: 60_000 });
		await needFail2ban('it was switched on');
	} else {
		await exec('systemctl', ['disable', '--now', 'fail2ban'], { timeoutMs: 60_000 });
	}
	log.warn({ active }, 'fail2ban switched');
	const now = await exec('systemctl', ['is-active', 'fail2ban'], { okCodes: [0, 3] });
	return { ok: true as const, active: now.stdout.trim() === 'active' };
});

defineOp('fail2ban.config.set', async (c) => {
	const { ports } = await sshdConfig();
	await mkdir('/etc/fail2ban/jail.d', { recursive: true });
	// before: a refused file stayed on disk while the service ran on with the old one, and
	// its next start would not have come up
	const { restore } = await writeOnTrial(JAIL_FILE, jailLocal(c, ports));
	await orTakenBack(JAIL_FILE, restore, async () => {
		const test = await exec('fail2ban-client', ['-t'], { timeoutMs: 30_000, okCodes: [0, 255] });
		if (test.code !== 0)
			throw new AgentError('bad_request', `fail2ban rejected the config: ${test.stderr.trim()}`);
	});
	try {
		await reloadFail2ban();
	} catch (e) {
		// it did not come up with the new file: back to the one it ran with, and up again
		await cleanup(async () => {
			await restore();
			await reloadFail2ban().catch((err: unknown) =>
				log.error({ err }, 'fail2ban: not running after its settings were put back')
			);
		});
		throw e;
	}
	// an address put on the list is let in now, not only from its next ban on
	// one that is still banned is named: its owner was told "saved" and stayed locked out
	const notUnbanned: string[] = [];
	for (const ip of c.ignoreip.filter((a) => !a.includes('/'))) {
		const r = await exec('fail2ban-client', ['unban', ip], {
			timeoutMs: 15_000,
			okCodes: [0, 255]
		}).catch(() => null);
		if (r?.code !== 0) notUnbanned.push(ip);
	}
	return { ok: true as const, notUnbanned };
});

defineOp('fail2ban.ban', async ({ jail, ip, unban }) => {
	await exec('fail2ban-client', ['set', jail, unban ? 'unbanip' : 'banip', ip], {
		timeoutMs: 15_000
	});
	return { ok: true as const };
});
