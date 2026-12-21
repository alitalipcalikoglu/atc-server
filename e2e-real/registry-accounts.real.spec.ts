// A private registry on this server: the panel's account signs the engine's pull, the stacks and the
// check for new versions in, and without it every one of them is refused.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agent } from '../src/lib/server/agent/client.js';

const NAME = 'atc-real-registry';
const HOST = '127.0.0.1:15000';
const IMAGE = `${HOST}/team/private:1`;
const login = { host: HOST, user: 'ci', password: 'throw-away-word' };
const dir = mkdtempSync(join(tmpdir(), 'atc-registry-'));
const stack = '/srv/stacks/atc-real-private';
const docker = (...args: string[]) =>
	execFileSync('docker', args, { env: { ...process.env, DOCKER_CONFIG: dir } }).toString();
const compose = (verb: 'up' | 'down') =>
	agent.call(
		'docker.compose',
		{ project: 'atc-real-private', dir: stack, file: 'compose.yml', verb, removeVolumes: false },
		{ timeoutMs: 300_000 }
	);

beforeAll(async () => {
	const hash = execFileSync('caddy', ['hash-password', '--algorithm', 'bcrypt'], {
		input: `${login.password}\n`
	})
		.toString()
		.trim();
	writeFileSync(join(dir, 'htpasswd'), `${login.user}:${hash}\n`);
	docker(
		...['run', '-d', '--name', NAME, '-p', `${HOST}:5000`, '-v', `${dir}:/auth:ro`],
		...['-e', 'REGISTRY_AUTH=htpasswd', '-e', 'REGISTRY_AUTH_HTPASSWD_REALM=private'],
		...['-e', 'REGISTRY_AUTH_HTPASSWD_PATH=/auth/htpasswd', 'registry:2']
	);
	// the login of the test itself, in its own folder: the agent must not be helped by it
	const auth = Buffer.from(`${login.user}:${login.password}`).toString('base64');
	writeFileSync(join(dir, 'config.json'), JSON.stringify({ auths: { [HOST]: { auth } } }));
	docker('pull', '-q', 'busybox:stable');
	docker('tag', 'busybox:stable', IMAGE);
	for (let i = 0; ; i++)
		try {
			docker('push', '-q', IMAGE);
			break;
		} catch (e) {
			if (i > 20) throw e;
			await new Promise((r) => setTimeout(r, 500));
		}
	docker('rmi', IMAGE);
	execFileSync('mkdir', ['-p', stack]);
	writeFileSync(
		join(stack, 'compose.yml'),
		`services:\n  one:\n    image: ${IMAGE}\n    command: ["sleep", "600"]\n`
	);
});
afterAll(async () => {
	await compose('down').catch(() => undefined);
	await agent.call('docker.registries.set', { accounts: [] }).catch(() => undefined);
	docker('rm', '-f', '-v', NAME);
	rmSync(stack, { recursive: true, force: true });
	rmSync(dir, { recursive: true, force: true });
});

describe('private registry', () => {
	it('is refused without an account and with a wrong password', async () => {
		await agent.call('docker.registries.set', { accounts: [] });
		await expect(agent.call('docker.image.pull', { image: IMAGE })).rejects.toThrow();
		await expect(compose('up')).rejects.toThrow();
		await expect(
			agent.call('docker.registry.check', { ...login, password: 'no' })
		).rejects.toMatchObject({ code: 'forbidden' });
	});

	it('pulls, updates and starts a stack with the account', async () => {
		await agent.call('docker.registry.check', login);
		await agent.call('docker.registries.set', { accounts: [login] });
		await agent.call('docker.image.pull', { image: IMAGE }, { timeoutMs: 120_000 });
		const { images } = await agent.call('docker.image.updates', { images: [IMAGE] });
		expect(images[0]).toMatchObject({ update: false, error: null });
		expect(images[0].remote).toBe(images[0].local);
		expect(await agent.call('docker.image.config', { image: IMAGE })).toMatchObject({
			supported: true
		});
		docker('rmi', IMAGE);
		await compose('up');
		expect(docker('ps', '--format', '{{.Image}}')).toContain(IMAGE);
	});
});
