// The PHP versions of hosted apps: the packages of the system, and beside them a folder per version
// with the names an app's shell finds (`php`, `composer`).
import { chmod, mkdir, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineOp, type OpContext } from './registry.ts';
import { jobStep } from './stream.ts';
import { downloadSummed } from '../download.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { platform } from '../os/index.ts';
import type { PhpPackages } from '../os/types.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { PROGRAM_DIR } from '../../../src/lib/shared/paths.ts';
import { PHP_VERSION_IDS, type PhpVersion } from '../../../src/lib/shared/php.ts';

export const PHP_DIR = process.env.ATC_PHP_DIR ?? `${PROGRAM_DIR}/php`;
export const COMPOSER_VERSION = '2.11.4';
/** getcomposer.org/download/<version>/composer.phar */
const COMPOSER_SHA256 = '564e8ef1c09f08d3e3244b652e61379ee5153a8ea014debce0490ac9f81ec8de';
const composerFile = `composer-${COMPOSER_VERSION}.phar`;
/** Its packages were there before the panel's: they stay when the version is removed here. */
const FOREIGN = '.installed-by-administrator';

const packages = (): PhpPackages => {
	const { php } = platform();
	if (!php) throw new AgentError('exec_failed', 'PHP cannot be installed on this system');
	return php;
};
/** apt does one thing at a time, and both share the folder. */
const inTurn = <T>(fn: () => Promise<T>) => oneAtATime('php', fn);

/** The versions with a folder of ours: one the administrator installed is not the panel's to offer. */
async function ours(): Promise<PhpVersion[]> {
	const names = new Set(await readdir(PHP_DIR).catch(() => [] as string[]));
	return PHP_VERSION_IDS.filter((v) => names.has(v));
}

defineOp('php.list', async () => {
	const versions = await ours();
	if (!versions.length || !platform().php) return { versions: [] };
	const releases = await packages().releases(versions);
	return {
		versions: versions.flatMap((version) => {
			const release = releases.get(version);
			return release ? [{ version, release }] : [];
		})
	};
});

/** Composer of this release of the panel, and the names in the folder of every version. */
async function composer(ctx: Pick<OpContext, 'emit' | 'signal'>): Promise<void> {
	const file = join(PHP_DIR, composerFile);
	if (!(await stat(file).catch(() => null))) {
		const part = `${file}.part`;
		try {
			await downloadSummed(
				`https://getcomposer.org/download/${COMPOSER_VERSION}`,
				'composer.phar',
				part,
				COMPOSER_SHA256,
				ctx
			);
			await chmod(part, 0o755);
			await rename(part, file);
		} finally {
			await rm(part, { force: true });
		}
	}
	for (const version of await ours()) await link(version, 'composer', `../../${composerFile}`);
	for (const name of await readdir(PHP_DIR))
		if (/^composer-.*\.phar$/.test(name) && name !== composerFile) await rm(join(PHP_DIR, name));
}

/** Put in place whole: an app may be starting the program this moment. */
async function link(version: string, name: string, to: string): Promise<void> {
	const bin = join(PHP_DIR, version, 'bin');
	await mkdir(bin, { recursive: true, mode: 0o755 });
	const fresh = join(bin, `.${name}.new`);
	await rm(fresh, { force: true });
	await symlink(to, fresh);
	await rename(fresh, join(bin, name));
}

defineOp('php.install', ({ version }, ctx) =>
	inTurn(async () => {
		const known = await packages().releases([version]);
		if (!known.has(version) || !(await ours()).includes(version)) {
			const log = (line: string) => ctx.emit('log', { line });
			const { foreign } = await packages().install(version, jobStep(ctx), log);
			// the folder last: a version whose packages are half there is not offered
			await link(version, 'php', `/usr/bin/php${version}`);
			if (foreign) await writeFile(join(PHP_DIR, version, FOREIGN), '');
		}
		await composer(ctx);
		const release = (await packages().releases([version])).get(version);
		if (!release) throw new AgentError('exec_failed', `PHP ${version} is not there after all`);
		return { ok: true as const, release };
	})
);

defineOp('php.remove', ({ version }, ctx) =>
	inTurn(async () => {
		const dir = join(PHP_DIR, version);
		const foreign = await stat(join(dir, FOREIGN)).catch(() => null);
		if (!foreign) await packages().remove(version, jobStep(ctx));
		await rm(dir, { recursive: true, force: true });
		if (!(await ours()).length) {
			await rm(PHP_DIR, { recursive: true, force: true });
			await packages().forget(jobStep(ctx));
		}
		return { ok: true as const };
	})
);

/** Agent start: a new release of the panel may bring a newer Composer. */
export const renewComposer = (): Promise<void> =>
	inTurn(async () => {
		if ((await ours()).length)
			await composer({ emit: () => undefined, signal: AbortSignal.timeout(300_000) });
	});
