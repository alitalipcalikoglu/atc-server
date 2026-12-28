// An image built from a Dockerfile of a repository. The files come from somebody else: Docker's
// client reads them as root, so what it is told to read must lie in the folder itself, and the
// commands of the Dockerfile run in containers that are held to the limits of background work.
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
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
async function buildGroup(): Promise<string> {
	const kit = await exec(DOCKER_BIN, ['buildx', 'version'], { timeoutMs: 20_000 }).then(
		() => true,
		() => false
	);
	return kit ? `/system.slice/${WORKER_SLICE}` : WORKER_SLICE;
}

defineOp('docker.image.build', async ({ context, dockerfile, tag, pull }, ctx) => {
	await ownFiles(context, dockerfile);
	const args = [
		'build',
		'--cgroup-parent',
		await buildGroup(),
		// a clean-up of unused images leaves the versions a rollback goes back to
		'--label',
		'atc.build=1',
		// the older builder leaves the container of a step that failed; BuildKit has none
		'--force-rm',
		...(pull ? ['--pull'] : []),
		'--file',
		join(context, dockerfile),
		'--tag',
		tag,
		context
	];
	const env = { ...(await composeEnv()), BUILDKIT_PROGRESS: 'plain' };
	const code = await stream(DOCKER_BIN, args, ctx, BUILD_LIMIT_MS, env, undefined, {
		idleMs: BUILD_IDLE_MS
	});
	if (code !== 0) throw new AgentError('exec_failed', `docker build exited with ${code}`, { code });
	return { ok: true as const, image: tag };
});
