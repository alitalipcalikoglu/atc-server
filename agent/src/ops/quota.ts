// Disk limits per app user, through the kernel's user quota. ext4 takes journaled user quota
// on a live remount (no reboot): `usrjquota=aquota.user,jqfmt=vfsv1` in fstab and on the mount,
// then quotacheck builds the usage file and quotaon starts enforcing. Other file systems are
// reported as such instead of half set up (docs/research/app-disk-quota.md).
import { replaceSystemFile } from '../os/system-file.ts';
import { APPS_DIR } from '../../../src/lib/shared/paths.ts';
import { copyFile, readFile } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { hasProgram } from '../os/files.ts';
import { platform } from '../os/index.ts';
import { jobStep } from './stream.ts';
import { log } from '../log.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';

/** Where the apps live: the file system holding it is the one that gets quota. */
const QUOTA_OPTIONS = ['usrjquota=aquota.user', 'jqfmt=vfsv1'];
const FSTAB = '/etc/fstab';

/** True when the mount options already turn user quota on, in any of its spellings. */
export const hasUserQuota = (options: string): boolean =>
	options.split(',').some((o) => /^(usrquota|usrjquota=.+|quota|uquota)$/.test(o));

/**
 * fstab with user quota added to the line of `mountpoint`; null when no line mounts it (the
 * system mounts it some other way, and a reboot would drop the setting). Comments and every
 * other line stay byte for byte.
 */
export function fstabWithQuota(text: string, mountpoint: string): string | null {
	let found = false;
	const lines = text.split('\n').map((line) => {
		// source, target, type, then the options; the line's own spacing is kept
		const f = /^(\s*[^#\s]\S*\s+(\S+)\s+\S+\s+)(\S+)(.*)$/.exec(line);
		if (!f || f[2] !== mountpoint) return line;
		found = true;
		const [, head, , options, tail] = f as unknown as [string, string, string, string, string];
		if (hasUserQuota(options)) return line;
		return head + [options, ...QUOTA_OPTIONS].join(',') + tail;
	});
	return found ? lines.join('\n') : null;
}

export type QuotaUse = { usedKb: number; limitKb: number; files: number };

/** `repquota -u -O csv` → usage and hard block limit (KiB) per user. */
export function parseRepquotaCsv(text: string): Record<string, QuotaUse> {
	const out: Record<string, QuotaUse> = {};
	const [head, ...rows] = text.trim().split('\n');
	const cols = (head ?? '').split(',');
	const at = (name: string) => cols.indexOf(name);
	const user = at('User');
	const used = at('BlockUsed');
	const hard = at('BlockHardLimit');
	const files = at('FileUsed');
	if (user < 0 || used < 0 || hard < 0) return out;
	for (const row of rows) {
		const f = row.split(',');
		if (!f[user]) continue;
		out[f[user]] = {
			usedKb: Number(f[used]) || 0,
			limitKb: Number(f[hard]) || 0,
			files: Number(f[files]) || 0
		};
	}
	return out;
}

/** `quotaon -p -u <mount>` prints "user quota on <mount> (<dev>) is on|off". */
export const userQuotaOn = (text: string): boolean => /user quota on .* is on\s*$/m.test(text);

/**
 * What `findmnt --verify` calls an error, each with the mount it is about. Warnings are left out: a
 * swap file or a disk that cannot be read right now gets one on every server.
 */
export function fstabErrors(text: string): string[] {
	const out: string[] = [];
	let target = '';
	for (const line of text.split('\n')) {
		const e = /^\s+\[E\]\s*(.+)$/.exec(line);
		if (e) out.push(`${target}: ${e[1]}`);
		else if (/^\S/.test(line)) target = line.trim();
	}
	const parse = /^(\d+) parse errors?/m.exec(text);
	if (parse && parse[1] !== '0') out.push(`${parse[1]} lines cannot be read`);
	return out;
}

/**
 * The errors of the fstab in use. Asked before and after our change: only one that we added is a
 * reason to take it back. With one the server lived with already (a disk that is not plugged in any
 * more) disk limits could not be switched on at all (found by their first real test, 2026-12-25).
 */
async function verifiedFstab(): Promise<string[]> {
	const r = await exec('findmnt', ['--verify', '--tab-file', FSTAB], {
		timeoutMs: 30_000,
		okCodes: [0, 1]
	});
	return fstabErrors(`${r.stdout}\n${r.stderr}`);
}

type Mount = { target: string; source: string; fstype: string; options: string };

async function mountOf(path: string): Promise<Mount> {
	const r = await exec('findmnt', ['-J', '-T', path, '-o', 'TARGET,SOURCE,FSTYPE,OPTIONS']);
	const fs = (JSON.parse(r.stdout) as { filesystems: Mount[] }).filesystems[0];
	if (!fs) throw new AgentError('not_found', `no mount holds ${path}`);
	return fs;
}

async function inContainer(): Promise<boolean> {
	const r = await exec('systemd-detect-virt', ['-c'], { okCodes: [0, 1] }).catch(() => null);
	return !!r && r.code === 0;
}

type Status = OpResult<'quota.status'>;

async function status(): Promise<Status> {
	const m = await mountOf(APPS_DIR).catch(() => mountOf('/'));
	const tools = await hasProgram('setquota');
	const base = { mount: m.target, fstype: m.fstype, tools };
	if (await inContainer()) return { ...base, state: 'unsupported', reason: 'container' };
	if (m.fstype === 'xfs') return { ...base, state: 'unsupported', reason: 'xfs' };
	if (!/^ext[34]$/.test(m.fstype)) return { ...base, state: 'unsupported', reason: 'fstype' };
	if (!tools || !hasUserQuota(m.options)) return { ...base, state: 'off' };
	const p = await exec('quotaon', ['-p', '-u', m.target], { okCodes: [0, 1, 2] });
	return { ...base, state: userQuotaOn(p.stdout) ? 'on' : 'off' };
}

defineOp('quota.status', () => status());

defineOp('quota.enable', async (_p, ctx) => {
	const step = jobStep(ctx);
	const now = await status();
	if (now.state === 'unsupported')
		throw new AgentError('conflict', `disk limits are not available here (${now.reason})`);
	if (now.state === 'on') {
		ctx.emit('log', { line: `user quota is already on for ${now.mount}` });
		return { ok: true as const };
	}
	if (!now.tools) {
		await platform().packages.install(['quota'], step);
	}
	const m = await mountOf(now.mount);
	if (!hasUserQuota(m.options)) {
		const before = await readFile(FSTAB, 'utf8');
		const after = fstabWithQuota(before, m.target);
		if (after === null)
			throw new AgentError(
				'conflict',
				`${m.target} is not mounted from /etc/fstab; its options cannot be kept across a reboot`
			);
		// the old file stays beside it, and comes back if the remount refuses the options
		const known = await verifiedFstab();
		const backup = `${FSTAB}.atc-${Date.now()}`;
		await copyFile(FSTAB, backup);
		await replaceSystemFile(FSTAB, after);
		ctx.emit('log', { line: `added ${QUOTA_OPTIONS.join(',')} to ${m.target} in ${FSTAB}` });
		ctx.emit('log', { line: `previous file kept as ${backup}` });
		try {
			const added = (await verifiedFstab()).filter((e) => !known.includes(e));
			if (added.length > 0) throw new AgentError('exec_failed', `${FSTAB}: ${added.join('; ')}`);
			await step('mount', ['-o', `remount,${QUOTA_OPTIONS.join(',')}`, m.target], {
				timeoutMs: 60_000
			});
		} catch (err) {
			await replaceSystemFile(FSTAB, before);
			ctx.emit('log', { line: `restored ${FSTAB}` });
			throw err;
		}
	}
	// builds aquota.user from what each user owns now: minutes on a large disk
	await step('quotacheck', ['-u', '-c', '-m', m.target], { timeoutMs: 6 * 3600_000 });
	await step('quotaon', ['-u', m.target], { timeoutMs: 60_000 });
	log.warn({ mount: m.target }, 'user quota switched on');
	ctx.emit('log', { line: `user quota is on for ${m.target}` });
	return { ok: true as const };
});

async function mustBeOn(): Promise<Status> {
	const s = await status();
	if (s.state !== 'on') throw new AgentError('conflict', 'user quota is not on');
	return s;
}

/**
 * Takes the disk limit off an account, where limits are on. The kernel keeps a limit by the
 * account's number: one that stayed after its account was deleted went to whoever was given the
 * number next, a new app with a limit nobody set (audit 2026-12-23). Never fails: a limit that
 * could not be taken off must not keep an account from being made or removed.
 */
export async function dropQuota(user: string): Promise<boolean> {
	try {
		const s = await status();
		if (s.state !== 'on') return false;
		await exec('setquota', ['-u', user, '0', '0', '0', '0', s.mount], { timeoutMs: 30_000 });
		return true;
	} catch {
		return false;
	}
}

defineOp('quota.set', async ({ user, limitMb }) => {
	const s = await mustBeOn();
	const kb = limitMb === null ? 0 : limitMb * 1024;
	await exec('setquota', ['-u', user, '0', String(kb), '0', '0', s.mount], { timeoutMs: 30_000 });
	return { ok: true as const };
});

defineOp('quota.usage', async ({ settled }) => {
	const s = await mustBeOn();
	// what was written a moment ago counts once it reaches the disk; who looks every few minutes
	// (the alert rule) does not flush the whole file system for it (audit 2026-12-23)
	if (settled !== false)
		await exec('sync', ['-f', s.mount], { timeoutMs: 60_000 }).catch(() => null);
	const r = await exec('repquota', ['-u', '-O', 'csv', s.mount], { timeoutMs: 60_000 });
	return { users: parseRepquotaCsv(r.stdout) };
});
