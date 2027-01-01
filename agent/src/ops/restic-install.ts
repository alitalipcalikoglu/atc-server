// The pinned official binary of restic: its download, its checksum, whether it is there.
import { constants } from 'node:fs';
import { access, chmod, mkdir, rm } from 'node:fs/promises';
import { downloadVerified, goArch } from '../download.ts';
import { putInPlace } from '../part-file.ts';
import { exec } from '../exec.ts';
import { perProgram } from '../per-program.ts';
import { log } from '../log.ts';
import { defineOp, type OpContext } from './registry.ts';
import { RESTIC_BIN } from './restic-run.ts';

export const RESTIC_VERSION = '0.20.0';

const RELEASES = `https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}`;
/** SHA-256 of the release's assets, from its SHA256SUMS; a new version brings new lines (a test asks). */
export const RESTIC_SUMS: Record<string, string> = {
	'restic_0.20.0_linux_amd64.bz2':
		'0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7',
	'restic_0.20.0_linux_arm64.bz2':
		'1188daded239bccb5952a01d2ad33e77a0d3dc34f9d9fc1e7fdda618d44938ef'
};

/** The release asset name and the matching line in SHA256SUMS. */
export function assetFor(machine: string): string {
	return `restic_${RESTIC_VERSION}_linux_${goArch(machine)}.bz2`;
}

const versionOf = perProgram(async (bin) => {
	const r = await exec(bin, ['version'], { timeoutMs: 10_000 });
	return /restic (\S+)/.exec(r.stdout)?.[1] ?? null;
});
export async function installedVersion(): Promise<string | null> {
	try {
		await access(RESTIC_BIN, constants.X_OK);
		return await versionOf(RESTIC_BIN);
	} catch {
		return null;
	}
}

defineOp('restic.status', async () => {
	const version = await installedVersion();
	return { installed: version !== null, version };
});

/** Downloads the pinned restic release, checks its sum and puts it in place; the version. */
export async function installRestic(ctx: Pick<OpContext, 'emit' | 'signal'>): Promise<string> {
	const machine = (await exec('uname', ['-m'])).stdout.trim();
	const file = assetFor(machine);
	const binDir = RESTIC_BIN.slice(0, RESTIC_BIN.lastIndexOf('/'));
	await mkdir(binDir, { recursive: true, mode: 0o755 });
	const tmp = `${binDir}/.${file}.part`;
	await downloadVerified(RELEASES, file, tmp, ctx, RESTIC_SUMS);
	const unpacked = `${binDir}/.restic.new`;
	await exec('sh', ['-c', `bzip2 -dc "$1" > "$2"`, 'sh', tmp, unpacked], { timeoutMs: 120_000 });
	await rm(tmp, { force: true });
	await chmod(unpacked, 0o755);
	await putInPlace(unpacked, RESTIC_BIN);
	const version = (await installedVersion()) ?? RESTIC_VERSION;
	log.info({ version }, 'restic installed');
	return version;
}

defineOp('restic.install', async (_p, ctx: OpContext) => ({
	ok: true as const,
	version: await installRestic(ctx)
}));
