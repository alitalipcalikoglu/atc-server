// An image built from a Dockerfile of a repository. The files come from somebody else: Docker's
// client reads them as root, so what it is told to read must lie in the folder itself, and the
// commands of the Dockerfile run in containers that are held to the limits of background work.
import { lstat, realpath } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { z } from 'zod';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exec } from '../exec.ts';
import { composeEnv } from '../registry-accounts.ts';
import { WORKER_SLICE } from '../worker.ts';
import { DOCKER_BIN } from './docker-engine.ts';
import { defineOp } from './registry.ts';
import { stream } from './stream.ts';

/** As for the images of a stack (docker-compose.ts): silence ends a build, not its length. */
const BUILD_IDLE_MS = 15 * 60_000;
const BUILD_LIMIT_MS = 12 * 60 * 60_000;
/** The engine says nothing while it unpacks a large layer. */
const LOAD_LIMIT_MS = 2 * 60 * 60_000;

/**
 * The Dockerfile and what Docker reads beside it by name, each a plain file of the folder: a link
 * named `Dockerfile` would have root read, and print, a file of the server.
 */
async function ownFiles(context: string, dockerfile: string): Promise<void> {
	const root = await realpath(context).catch(() => null);
	if (root === null) throw new AgentError('not_found', `${context}: no such folder`);
	const plain = async (name: string): Promise<boolean> => {
		const path = join(root, name);
		const st = await lstat(path).catch(() => null);
		if (st === null) return false;
		if (!st.isFile() || (await realpath(path)) !== path)
			throw new AgentError('forbidden', `${name} is not a file of the repository itself`);
		return true;
	};
	if (!(await plain(dockerfile)))
		throw new AgentError('not_found', `${dockerfile}: no such file in the repository`);
	await plain(`${dockerfile}.dockerignore`);
	await plain('.dockerignore');
}

/**
 * Where the containers of the build run. BuildKit takes the path of a control group, the older
 * builder (no buildx on the server) the name systemd knows it by.
 */
const buildGroup = (kit: boolean): string => (kit ? `/system.slice/${WORKER_SLICE}` : WORKER_SLICE);
const hasBuildKit = (): Promise<boolean> =>
	exec(DOCKER_BIN, ['buildx', 'version'], { timeoutMs: 20_000 }).then(
		() => true,
		() => false
	);

/** The image a step begins with, as BuildKit says it: `#5 [1/3] FROM docker.io/library/node:22@sha256:…` */
const FROM = /^#\d+ \[[^\]]*\] FROM (\S+?)@(sha256:[0-9a-f]{64})(\s|$)/;
export const baseIn = (line: string): [name: string, digest: string] | null => {
	const [, name, digest] = FROM.exec(line) ?? [];
	return name && digest ? [name, digest] : null;
};

defineOp('docker.image.build', async ({ context, dockerfile, tag, pull, bases }, ctx) => {
	await ownFiles(context, dockerfile);
	const kit = await hasBuildKit();
	// the images it began with then, whatever their names stand for by now. Only BuildKit can: never
	// others in their place without a word
	const pins = Object.entries(bases ?? {});
	if (pins.length && !kit)
		throw new AgentError(
			'bad_request',
			'this Docker has no BuildKit (the buildx plugin), and only that can begin with the base images of an earlier build'
		);
	const args = [
		'build',
		'--cgroup-parent',
		buildGroup(kit),
		// a clean-up of unused images leaves the versions a rollback goes back to
		'--label',
		'atc.build=1',
		// the older builder leaves the container of a step that failed; BuildKit has none
		'--force-rm',
		...(pull ? ['--pull'] : []),
		...pins.flatMap(([name, digest]) => [
			'--build-context',
			`${name}=docker-image://${name}@${digest}`
		]),
		'--file',
		join(context, dockerfile),
		'--tag',
		tag,
		context
	];
	const env = { ...(await composeEnv()), BUILDKIT_PROGRESS: 'plain' };
	const used = new Map<string, string>(pins);
	const heard: typeof ctx = {
		...ctx,
		emit: (event, data) => {
			const base = event === 'log' ? baseIn((data as { line: string }).line) : null;
			if (base && used.size < 50 && !used.has(base[0])) used.set(...base);
			ctx.emit(event, data);
		}
	};
	const code = await stream(DOCKER_BIN, args, heard, BUILD_LIMIT_MS, env, undefined, {
		idleMs: BUILD_IDLE_MS
	});
	if (code !== 0) throw new AgentError('exec_failed', `docker build exited with ${code}`, { code });
	// the older builder does not tell: that is not "none"
	return { ok: true as const, image: tag, ...(kit ? { bases: Object.fromEntries(used) } : {}) };
});

const savedList = z
	.array(z.object({ RepoTags: z.array(z.string()).nullish() }))
	.max(50)
	.transform((all) => all.map((i) => i.RepoTags ?? []));
const savedIndex = z.object({
	manifests: z.array(z.object({ annotations: z.record(z.string(), z.string()).nullish() })).max(50)
});

/**
 * Loading gives every name in the file to an image, also one that is taken: a file with `postgres:17`
 * in it would put its own image in the place of that one. So it must hold one image, under the name
 * asked for. Read as the engine reads it: the list of the file, and the index a containerd store uses.
 */
async function holdsOnly(path: string, tag: string): Promise<void> {
	const tar = async (...args: string[]): Promise<string> =>
		(await exec('tar', args, { timeoutMs: 30 * 60_000, maxOutputBytes: 1024 * 1024 })).stdout;
	const refuse = (): never => {
		throw new AgentError('bad_request', `${path} is not a file with the image ${tag} alone`);
	};
	const names = (await tar('--list', '--file', path)).split('\n').filter(Boolean);
	// a second entry of one name, or the same one spelled otherwise, would be read in its place
	const asked = ['manifest.json', 'index.json'].filter((name) => {
		const as = names.filter((n) => posix.normalize(n) === name);
		if (as.length > 1 || (as.length === 1 && as[0] !== name)) refuse();
		return as.length === 1;
	});
	const read = async (name: string): Promise<unknown> => {
		const text = await tar('--extract', '--to-stdout', '--file', path, name);
		try {
			return JSON.parse(text) as unknown;
		} catch {
			return refuse();
		}
	};
	if (!asked.includes('manifest.json')) refuse();
	const list = savedList.safeParse(await read('manifest.json'));
	if (!list.success || list.data.length !== 1 || list.data[0]?.join() !== tag) refuse();
	if (!asked.includes('index.json')) return;
	const index = savedIndex.safeParse(await read('index.json'));
	const own = [tag, tag.slice(tag.lastIndexOf(':') + 1)];
	const named = index.success
		? index.data.manifests.flatMap(({ annotations: a }) => {
				const name = a?.['io.containerd.image.name'];
				const ref = a?.['org.opencontainers.image.ref.name'];
				return [
					...(name === undefined ? [] : [name === tag]),
					ref === undefined || own.includes(ref)
				];
			})
		: [false];
	if (named.includes(false)) refuse();
}

/** Out of a backup: the very image that ran, not one made again from the same files. */
defineOp('docker.image.load', async ({ path, tag }, ctx) => {
	await holdsOnly(path, tag);
	const code = await stream(DOCKER_BIN, ['load', '--input', path], ctx, LOAD_LIMIT_MS);
	if (code !== 0) throw new AgentError('exec_failed', `docker load exited with ${code}`, { code });
	const inspect = ['image', 'inspect', '--format', '{{.Architecture}}', tag];
	const arch = await exec(DOCKER_BIN, inspect, { timeoutMs: 30_000 }).then(
		(r) => r.stdout.trim(),
		() => null
	);
	if (arch === (process.arch === 'x64' ? 'amd64' : process.arch)) return { ok: true as const };
	// under its name nothing would be built for this processor any more
	await exec(DOCKER_BIN, ['image', 'rm', '--force', tag], { timeoutMs: 60_000 }).catch(() => null);
	throw new AgentError(
		'not_found',
		arch === null ? `${path} does not hold ${tag}` : `${tag} was made for ${arch}, not this server`
	);
});
