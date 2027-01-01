// The PHP versions of hosted apps: the packages of the system, and beside them a folder per version
// with the names an app's shell finds (`php`, `composer`).
import {
	chmod,
	lstat,
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	symlink,
	writeFile
} from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { defineOp, type OpContext } from './registry.ts';
import { jobStep } from './stream.ts';
import { downloadSummed } from '../download.ts';
import { putInPlace } from '../part-file.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { writeDurable } from '../os/system-file.ts';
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
/** The packages of it that were there before, written before the first of the panel's comes. */
const BEFORE = '.packages-before.json';
/** Whether nginx was there before the first version, for all of them; none for an older install. */
const NGINX_BEFORE = join(PHP_DIR, '.nginx-before.json');

const packages = (): PhpPackages => {
	const { php } = platform();
	if (!php) throw new AgentError('exec_failed', 'PHP cannot be installed on this system');
	return php;
};
/** apt does one thing at a time, and both share the folder. */
const inTurn = <T>(fn: () => Promise<T>) => oneAtATime('php', fn);

const isThere = (path: string): Promise<boolean> =>
	lstat(path).then(
		() => true,
		() => false
	);
/** The versions with a program of ours: one the administrator installed is not the panel's to offer. */
async function ours(): Promise<PhpVersion[]> {
	const there = await Promise.all(PHP_VERSION_IDS.map((v) => isThere(join(PHP_DIR, v, 'bin/php'))));
	return PHP_VERSION_IDS.filter((_, i) => there[i]);
}

/** Written once: a second try after a failed install finds packages of the first one there. */
async function noteBefore(version: PhpVersion): Promise<void> {
	const dir = join(PHP_DIR, version);
	const file = join(dir, BEFORE);
	if (await isThere(file)) return;
	// a version installed by a panel that did not write this down is all the panel's
	const known = await isThere(join(dir, 'bin'));
	const { foreign, ...before } = known
		? { foreign: false, packages: [], masked: false }
		: await packages().before(version);
	await mkdir(dir, { recursive: true, mode: 0o755 });
	if (foreign) await writeFile(join(dir, FOREIGN), '');
	await writeDurable(file, JSON.stringify(before));
}
const beforeSchema = z.object({ packages: z.array(z.string()), masked: z.boolean() });
/** A note; null when none was written. One that cannot be read is an error: it may say what must stay. */
async function noted<S extends z.ZodType>(file: string, schema: S): Promise<z.output<S> | null> {
	const text = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
		if (e.code === 'ENOENT') return null;
		throw e;
	});
	if (text === null) return null;
	try {
		return schema.parse(JSON.parse(text));
	} catch (e) {
		throw new AgentError('exec_failed', `${file} does not say what was there before`, {
			why: (e as Error).message.slice(0, 200)
		});
	}
}
const versionBefore = async (version: PhpVersion): Promise<z.output<typeof beforeSchema>> =>
	(await noted(
		join(PHP_DIR, version, BEFORE),
		// a list by itself: written by a panel that did not ask about the service
		z.union([
			beforeSchema,
			z.array(z.string()).transform((names) => ({ packages: names, masked: false }))
		])
	)) ?? { packages: [], masked: false };
const nginxSchema = z.object({ installed: z.boolean(), masked: z.boolean() });
/** Only while there is no version yet: later nobody can tell whose nginx it is. */
async function noteNginx(): Promise<void> {
	const versions = (await readdir(PHP_DIR).catch(() => [])).filter((n) => /^\d/.test(n));
	if (versions.length || (await isThere(NGINX_BEFORE))) return;
	const before = await packages().nginxBefore();
	await mkdir(PHP_DIR, { recursive: true, mode: 0o755 });
	await writeDurable(NGINX_BEFORE, JSON.stringify(before));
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
			await putInPlace(part, file);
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
			await noteNginx();
			await noteBefore(version);
			await packages().install(version, jobStep(ctx), log);
			// the program last: a version whose packages are half there is not offered
			await link(version, 'php', `/usr/bin/php${version}`);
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
		// without a folder the panel installed nothing of it: whatever is there is somebody else's
		if (!(await isThere(dir)))
			throw new AgentError('not_found', `PHP ${version} was not installed by the panel`);
		if (!(await isThere(join(dir, FOREIGN))))
			await packages().remove(version, jobStep(ctx), await versionBefore(version));
		await rm(dir, { recursive: true, force: true });
		if (!(await ours()).length) {
			const nginx = await noted(NGINX_BEFORE, nginxSchema).catch(() => null);
			// one whose install broke off keeps what is known of it
			if (!(await readdir(PHP_DIR)).some((n) => PHP_VERSION_IDS.some((v) => v === n)))
				await rm(PHP_DIR, { recursive: true, force: true });
			await packages().forget(jobStep(ctx), nginx);
		}
		return { ok: true as const };
	})
);

/** Agent start: a new release of the panel may bring a newer Composer, and what patches cover. */
export const renewComposer = (): Promise<void> =>
	inTurn(async () => {
		if (!(await ours()).length) return;
		await packages().patch(true);
		await composer({ emit: () => undefined, signal: AbortSignal.timeout(300_000) });
	});
