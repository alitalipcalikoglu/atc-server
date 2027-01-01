// An image built from a Dockerfile of a repository. The files come from somebody else: Docker's
// client reads them as root, so what it is told to read must lie in the folder itself, and the
// commands of the Dockerfile run in containers that are held to the limits of background work.
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { cleanup } from '../cancel.ts';
import { exec } from '../exec.ts';
import { BUILT_PREFIX } from '../../../src/lib/shared/built-image.ts';
import { contentOf, type ImageFacts } from '../image-content.ts';
import { readSaved } from '../saved-image.ts';
import { composeEnv } from '../registry-accounts.ts';
import { WORKER_SLICE } from '../worker.ts';
import { DOCKER_BIN } from './docker-engine.ts';
import { defineOp, type OpContext } from './registry.ts';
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
defineOp('docker.image.saved', ({ path }) => readSaved(path));

const image = (...args: string[]) => exec(DOCKER_BIN, ['image', ...args], { timeoutMs: 120_000 });
/** What a name stands for here; null when it stands for nothing. */
const factsOf = (ref: string): Promise<ImageFacts | null> =>
	image('inspect', '--format', '{{json .}}', ref).then(
		(r) => JSON.parse(r.stdout) as ImageFacts,
		() => null
	);
const ARCH = process.arch === 'x64' ? 'amd64' : process.arch;
/** Loads the file and holds what came of it to what the file said it was. */
async function loadWhole(path: string, tag: string, content: string, ctx: OpContext) {
	const code = await stream(DOCKER_BIN, ['load', '--input', path], ctx, LOAD_LIMIT_MS);
	if (code !== 0) throw new AgentError('exec_failed', `docker load exited with ${code}`, { code });
	const now = await factsOf(tag);
	if (!now) throw new AgentError('not_found', `${path} does not hold ${tag}`);
	if (now.Architecture !== ARCH)
		throw new AgentError(
			'not_found',
			`${tag} was made for ${now.Architecture ?? 'another processor'}, not this server`
		);
	if (contentOf(now) !== content)
		throw new AgentError('exec_failed', `what Docker loaded as ${tag} is not what ${path} holds`);
}
const TRIAL = 'atc-image-trial';
/** A container of it, never started: the engine puts all of its layers on top of each other. */
async function tryContainer(tag: string): Promise<void> {
	const away = () =>
		exec(DOCKER_BIN, ['container', 'rm', '--force', TRIAL], { timeoutMs: 60_000 }).catch(
			() => null
		);
	await away();
	try {
		await exec(
			DOCKER_BIN,
			['container', 'create', '--name', TRIAL, '--network', 'none', '--entrypoint', '/trial', tag],
			{ timeoutMs: 10 * 60_000 }
		);
	} finally {
		await cleanup(away);
	}
}

/**
 * The engine gives an image the name it was saved with, over the one that has it. That one waits under
 * a name of its own meanwhile and has it back whatever happens, also when the agent stops in between
 * (the next load puts it back first).
 */
defineOp('docker.image.load', async ({ path, tag, as, content, trial }, ctx) => {
	const saved = await readSaved(path);
	if (saved.tag !== tag)
		throw new AgentError('bad_request', `${path} is not a file with the image ${tag} alone`);
	if (saved.content === null)
		throw new AgentError('bad_request', `the image in ${path} is not whole: ${saved.problem}`);
	if (content !== undefined && saved.content !== content)
		throw new AgentError('bad_request', `${path} holds another image than the backup was made of`);
	const waits = tag.replace(BUILT_PREFIX, 'localhost/atc-waits/');
	const putBack = async () => {
		await image('tag', waits, tag);
		await image('rm', waits);
	};
	if (await factsOf(waits)) await putBack();
	const before = await factsOf(tag);
	const same = before !== null && contentOf(before) === saved.content;
	if (same && !trial) return { ok: true as const, image: tag };
	const other = before !== null && !same;
	if (other && (trial || as === undefined))
		throw new AgentError('conflict', `${tag} is the name of another image here`);
	if (other) await image('tag', tag, waits);
	let stays = false;
	try {
		await loadWhole(path, tag, saved.content, ctx);
		if (trial) await tryContainer(tag);
		else if (other) await image('tag', tag, as!);
		stays = !trial;
	} finally {
		// cancelled as well: the image that was there waited on under another name
		await cleanup(async () => {
			// under its name nothing would be built for this processor any more
			if (!same && (other || !stays)) await image('rm', '--force', tag).catch(() => null);
			if (other) await putBack();
		}, 5 * 60_000);
	}
	return { ok: true as const, image: other ? as! : tag };
});
