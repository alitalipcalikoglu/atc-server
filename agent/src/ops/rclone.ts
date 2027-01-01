// rclone as a pinned official binary, like restic: it serves the SFTP, S3 and WebDAV disks. The Ubuntu
// package is years behind. Research: docs/research/remote-disks.md.
import { access, constants, mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { downloadVerified, goArch } from '../download.ts';
import { putInPlace } from '../part-file.ts';
import { exec } from '../exec.ts';
import { perProgram } from '../per-program.ts';
import { log } from '../log.ts';
import { defineOp, type OpContext } from './registry.ts';

export const RCLONE_VERSION = '1.76.1';
export const RCLONE_BIN = process.env.RCLONE_BIN ?? '/opt/atc-server/bin/rclone';
const RELEASES = `https://github.com/rclone/rclone/releases/download/v${RCLONE_VERSION}`;
/** SHA-256 of the release's assets, from its SHA256SUMS; a new version brings new lines (a test asks). */
export const RCLONE_SUMS: Record<string, string> = {
	'rclone-v1.76.1-linux-amd64.zip':
		'76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31',
	'rclone-v1.76.1-linux-arm64.zip':
		'3eef4b7ed3f71f9d8c37ab63939caafb35f61441819bb91c53b4ce5c1181c698'
};

const versionOf = perProgram(async (bin) => {
	const r = await exec(bin, ['version'], { timeoutMs: 10_000 });
	return /rclone v(\S+)/.exec(r.stdout)?.[1] ?? null;
});
export async function rcloneVersion(): Promise<string | null> {
	try {
		await access(RCLONE_BIN, constants.X_OK);
		return await versionOf(RCLONE_BIN);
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
		await downloadVerified(RELEASES, `${name}.zip`, zip, ctx, RCLONE_SUMS);
		// running mounts keep the old file open; the rename only affects the next start
		await exec('sh', ['-c', 'unzip -p "$1" "$2" > "$3"', 'sh', zip, `${name}/rclone`, unpacked], {
			timeoutMs: 120_000
		});
		await exec('chmod', ['0755', unpacked]);
		await putInPlace(unpacked, RCLONE_BIN);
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
