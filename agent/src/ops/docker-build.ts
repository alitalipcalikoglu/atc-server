// An image built from a Dockerfile of a repository. The files come from somebody else: Docker's
// client reads them as root, so what it is told to read must lie in the folder itself, and the
// commands of the Dockerfile run in containers that are held to the limits of background work.
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exec } from '../exec.ts';
import { savedName } from '../saved-image.ts';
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

/** Out of a backup: the very image that ran, not one made again from the same files. */
defineOp('docker.image.saved', async ({ path }) => ({ tag: await savedName(path) }));

defineOp('docker.image.load', async ({ path, tag }, ctx) => {
	if ((await savedName(path)) !== tag)
		throw new AgentError('bad_request', `${path} is not a file with the image ${tag} alone`);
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
