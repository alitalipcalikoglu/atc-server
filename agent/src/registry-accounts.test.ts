import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
	accountFor,
	composeEnv,
	engineAuth,
	registryOf,
	saveAccounts,
	type AccountPaths
} from './registry-accounts.ts';

let paths: AccountPaths;
beforeEach(async () => {
	const dir = await mkdtemp(join(tmpdir(), 'atc-reg-'));
	paths = {
		file: join(dir, 'a/accounts.json'),
		configDir: join(dir, 'docker'),
		own: join(dir, 'own')
	};
});
const hub = { host: 'docker.io', user: 'me', password: 'p+w/?' };
const own = { host: 'registry.example.com:5000', user: 'ci', password: 'x' };

describe('registry accounts', () => {
	it('finds the registry an image name leads to', () => {
		expect(registryOf('nginx')).toBe('docker.io');
		expect(registryOf('team/app:1')).toBe('docker.io');
		expect(registryOf('index.docker.io/team/app')).toBe('docker.io');
		expect(registryOf('ghcr.io/a/b@sha256:1')).toBe('ghcr.io');
		expect(registryOf('registry.example.com:5000/a:1')).toBe('registry.example.com:5000');
	});

	it('gives a pull only the login of its own registry', async () => {
		await saveAccounts([hub, own], paths);
		expect((await stat(paths.file)).mode & 0o777).toBe(0o600);
		const header = (await engineAuth('team/app', paths))['X-Registry-Auth'] ?? '';
		expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
			username: 'me',
			password: 'p+w/?',
			serveraddress: 'https://index.docker.io/v1/'
		});
		expect(await engineAuth('ghcr.io/a/b', paths)).toEqual({});
		expect((await accountFor('registry.example.com:5000', paths))?.user).toBe('ci');
	});

	it('gives compose the logins beside what root has, and takes everything away again', async () => {
		expect(await composeEnv(paths)).toEqual({});
		await mkdir(paths.own, { recursive: true });
		await writeFile(
			join(paths.own, 'config.json'),
			JSON.stringify({
				auths: { 'quay.io': { auth: 'b2xk' } },
				credsStore: 'pass',
				credHelpers: { 'registry.example.com:5000': 'x', 'gcr.io': 'gcloud' },
				proxies: { default: {} }
			})
		);
		await saveAccounts([own], paths);
		expect(await composeEnv(paths)).toEqual({ DOCKER_CONFIG: paths.configDir });
		const file = join(paths.configDir, 'config.json');
		expect((await stat(file)).mode & 0o777).toBe(0o600);
		const cfg = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
		expect(cfg).toMatchObject({
			auths: {
				'quay.io': { auth: 'b2xk' },
				'registry.example.com:5000': { auth: Buffer.from('ci:x').toString('base64') }
			},
			credHelpers: { 'gcr.io': 'gcloud' },
			proxies: { default: {} }
		});
		expect(cfg.credsStore).toBeUndefined();
		await saveAccounts([], paths);
		await expect(stat(file)).rejects.toThrow();
		expect(await composeEnv(paths)).toEqual({});
	});

	// regression: with other accounts left, compose's copy kept the login of a removed one on the
	// disk until the next compose run
	it("takes a removed login out of compose's copy at once", async () => {
		await saveAccounts([hub, own], paths);
		await composeEnv(paths);
		const file = join(paths.configDir, 'config.json');
		expect(await readFile(file, 'utf8')).toContain(Buffer.from('me:p+w/?').toString('base64'));
		await saveAccounts([own], paths);
		await expect(stat(file)).rejects.toThrow();
		await composeEnv(paths);
		expect(await readFile(file, 'utf8')).not.toContain(Buffer.from('me:p+w/?').toString('base64'));
	});
});
