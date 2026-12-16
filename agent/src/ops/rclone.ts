// rclone as a pinned official binary, like restic: it serves the SFTP, S3 and WebDAV disks. The Ubuntu
// package is years behind. Research: docs/research/remote-disks.md.
import { access, constants, mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { downloadVerified, goArch } from '../download.ts';
import { exec } from '../exec.ts';
import { log } from '../log.ts';
import { defineOp, type OpContext } from './registry.ts';

export const RCLONE_VERSION = '1.76.1';
export const RCLONE_BIN = process.env.RCLONE_BIN ?? '/opt/atc-server/bin/rclone';
const RELEASES = `https://github.com/rclone/rclone/releases/download/v${RCLONE_VERSION}`;

export async function rcloneVersion(): Promise<string | null> {
	try {
		await access(RCLONE_BIN, constants.X_OK);
		const r = await exec(RCLONE_BIN, ['version'], { timeoutMs: 10_000 });
		return /rclone v(\S+)/.exec(r.stdout)?.[1] ?? null;
	} catch {
		return null;
	}
}

export async function installRclone(ctx: Pick<OpContext, 'emit' | 'signal'>): Promise<string> {
	const name = `rclone-v${RCLONE_VERSION}-linux-${goArch((await exec('uname', ['-m'])).stdout.trim())}`;
	const dir = dirname(RCLONE_BIN);
	await mkdir(dir, { recursive: true, mode: 0o755 });
	const zip = `${dir}/.${name}.zip.part`;
	const unpacked = `${dir}/.rclone.new`;
	try {
		await downloadVerified(RELEASES, `${name}.zip`, zip, ctx);
		// running mounts keep the old file open; the rename only affects the next start
		await exec('sh', ['-c', 'unzip -p "$1" "$2" > "$3"', 'sh', zip, `${name}/rclone`, unpacked], {
			timeoutMs: 120_000
		});
		await exec('chmod', ['0755', unpacked]);
		await rename(unpacked, RCLONE_BIN);
	} finally {
		await rm(zip, { force: true });
		await rm(unpacked, { force: true });
	}
	const version = (await rcloneVersion()) ?? RCLONE_VERSION;
	log.info({ version }, 'rclone installed');
	return version;
}

defineOp('rclone.install', async (_p, ctx) => ({
	ok: true as const,
	version: await installRclone(ctx)
}));
