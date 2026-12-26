import { splitArgs } from '#lib/server/platform/argv.js';
import { describe, expect, it } from 'vitest';
import {
	networksCombine,
	suggestsKeepRunning,
	toggleNetwork,
	envNames,
	formatPorts,
	openToInternet,
	imageInUse,
	imageName,
	isRunning,
	stateKey,
	stateTone,
	parseEnvLine,
	parsePortLine,
	parseVolumeLine,
	textareaLines,
	containerForm,
	splitEnv
} from '#lib/docker.js';
import { IMAGE_REF, hubRepo, imageRef } from '#lib/docker.js';

describe('docker helpers', () => {
	it('maps engine states to tones and falls back to stopped', () => {
		expect(stateTone('running')).toBe('ok');
		expect(stateTone('restarting')).toBe('warn');
		expect(stateTone('dead')).toBe('err');
		expect(stateKey('removing')).toBe('exited');
		expect(isRunning('running')).toBe(true);
		expect(isRunning('exited')).toBe(false);
	});

	it('formats published ports and skips unpublished ones', () => {
		expect(
			formatPorts([
				{ host: 5432, container: 5432, proto: 'tcp' },
				{ host: 5432, container: 5432, proto: 'tcp' },
				{ host: null, container: 80, proto: 'tcp' },
				{ host: 53, container: 53, proto: 'udp' }
			])
		).toEqual(['5432→5432', '53→53/udp']);
	});

	it('names images and finds the ones containers use', () => {
		expect(imageName(['nginx:1.27', 'nginx:latest'], 'abc')).toBe('nginx:1.27');
		expect(imageName([], 'abc123')).toBe('abc123');
		const image = { id: 'aaaaaaaaaaaa', tags: ['postgres:18'] };
		expect(imageInUse(image, [{ image: 'postgres:18' }])).toBe(true);
		expect(imageInUse(image, [{ image: 'aaaaaaaa' }])).toBe(true);
		expect(imageInUse(image, [{ image: 'redis:8' }])).toBe(false);
	});

	it('keeps only environment variable names', () => {
		expect(envNames(['POSTGRES_PASSWORD=secret', 'A=b=c', 'FLAG'])).toEqual([
			'POSTGRES_PASSWORD',
			'A',
			'FLAG'
		]);
	});

	it('accepts image references and rejects shell characters', () => {
		for (const ok of ['nginx', 'nginx:1.27', 'ghcr.io/acme/app:1.0', 'valkey/valkey:9'])
			expect(IMAGE_REF.test(ok)).toBe(true);
		for (const bad of ['', 'a b', 'nginx;rm', '-x', 'a$(id)', 'A'.repeat(201)])
			expect(IMAGE_REF.test(bad)).toBe(false);
	});
});

describe('container form line parsers', () => {
	it('reads port, env and volume lines and rejects malformed ones', () => {
		expect(parsePortLine('9000:9000')).toEqual({ host: 9000, container: 9000, proto: 'tcp' });
		expect(parsePortLine(' 53:5353/udp ')).toEqual({ host: 53, container: 5353, proto: 'udp' });
		expect(parsePortLine('70000:80')).toBeNull();
		expect(parsePortLine('80')).toBeNull();
		expect(parseEnvLine('TZ=Europe/Istanbul')).toEqual(['TZ', 'Europe/Istanbul']);
		expect(parseEnvLine('A=b=c')).toEqual(['A', 'b=c']);
		expect(parseEnvLine('=x')).toBeNull();
		expect(parseEnvLine('1BAD=x')).toBeNull();
		expect(parseVolumeLine('portainer_data:/data')).toEqual({
			name: 'portainer_data',
			path: '/data'
		});
		expect(parseVolumeLine('bad name:/data')).toBeNull();
		expect(parseVolumeLine('vol:relative')).toBeNull();
		expect(textareaLines(' a \n\n b\r\n')).toEqual(['a', 'b']);
	});
});

describe('containerForm', () => {
	it('turns the inspect result into textarea lines and a known restart policy', () => {
		const f = containerForm({
			image: 'nginx:1.27',
			ports: [
				{ host: 8080, container: 80, proto: 'tcp' },
				{ host: 53, container: 53, proto: 'udp' },
				{ host: null, container: 443, proto: 'tcp' }
			],
			env: ['PATH=/usr/bin', 'TZ=UTC', 'DB_PASSWORD=x'],
			imageEnv: ['PATH=/usr/bin'],
			cmd: ['sh', '-c', 'echo "a b"\nsleep 5'],
			mounts: [
				{ type: 'volume', source: 'data', destination: '/data' },
				{ type: 'bind', source: '/srv', destination: '/srv' }
			],
			restartPolicy: 'weird',
			networks: ['atc', 'shared']
		});
		expect(f.ports).toBe('8080:80\n53:53/udp');
		expect(f.env).toBe('TZ=UTC\nDB_PASSWORD=x');
		expect(f.volumes).toBe('data:/data');
		expect(splitArgs(f.command)).toEqual(['sh', '-c', 'echo "a b"\nsleep 5']);
		expect(f.restartPolicy).toBe('unless-stopped');
		expect(f.networks).toEqual(['atc', 'shared']);
	});
});

describe('splitEnv', () => {
	it('splits on the first = and flags secret-looking keys', () => {
		expect(splitEnv(['A=1=2', 'POSTGRES_PASSWORD=pw', 'FLAG'])).toEqual([
			{ key: 'A', value: '1=2', secret: false },
			{ key: 'POSTGRES_PASSWORD', value: 'pw', secret: true },
			{ key: 'FLAG', value: '', secret: false }
		]);
	});

	it('tells a Docker Hub repository from a registry path or a bare tag', () => {
		expect(hubRepo('nginx')).toBe('nginx');
		expect(hubRepo('nginx:1.27')).toBe('nginx');
		expect(hubRepo('nginx/unit@sha256:abc')).toBe('nginx/unit');
		expect(hubRepo('ghcr.io/acme/app:1.0')).toBeNull();
		expect(hubRepo('n')).toBeNull();
		expect(hubRepo('Nginx')).toBeNull();
		expect(imageRef('redis', '7.4')).toBe('redis:7.4');
		expect(imageRef('redis', '')).toBe('redis');
	});
});

describe('container networks', () => {
	it('adds and removes networks, and keeps host and none on their own', () => {
		expect(toggleNetwork(['atc'], 'shared')).toEqual(['atc', 'shared']);
		expect(toggleNetwork(['atc', 'shared'], 'atc')).toEqual(['shared']);
		expect(toggleNetwork(['atc', 'shared'], 'host')).toEqual(['host']);
		expect(toggleNetwork(['host'], 'atc')).toEqual(['atc']);
		expect(networksCombine(['atc', 'shared'])).toBe(true);
		expect(networksCombine(['atc', 'none'])).toBe(false);
	});
});

// Docker forwards published ports before ufw is asked
it('finds the running containers whose ports are open on every address', () => {
	const at = (ip: string | null, state = 'running') => ({
		name: `c-${ip}`,
		state,
		ports: [{ ip, host: 8080, container: 80, proto: 'tcp' }]
	});
	const found = openToInternet([
		at('0.0.0.0'),
		at('::'),
		at('127.0.0.1'),
		at('::1'),
		at('0.0.0.0', 'exited'),
		{
			name: 'inside',
			state: 'running',
			ports: [{ ip: null, host: null, container: 5432, proto: 'tcp' }]
		}
	]);
	expect(found).toEqual([
		{ name: 'c-0.0.0.0', ports: ['8080→80'] },
		{ name: 'c-::', ports: ['8080→80'] }
	]);
});

// audit 2026-12-23: a Docker that was there before the panel stops every container when it restarts
describe('the suggestion to keep containers running while Docker restarts', () => {
	it('is made only where it can be followed', () => {
		expect(suggestsKeepRunning({ running: true, keepsRunning: false, swarm: false })).toBe(true);
		expect(suggestsKeepRunning({ running: true, keepsRunning: false })).toBe(true);
		// on already, in a swarm (where it cannot be used), stopped, or an agent that does not say
		expect(suggestsKeepRunning({ running: true, keepsRunning: true })).toBe(false);
		expect(suggestsKeepRunning({ running: true, keepsRunning: false, swarm: true })).toBe(false);
		expect(suggestsKeepRunning({ running: false, keepsRunning: false })).toBe(false);
		expect(suggestsKeepRunning({ running: true })).toBe(false);
	});
});
