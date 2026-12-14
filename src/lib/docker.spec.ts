import { describe, expect, it } from 'vitest';
import {
	envNames,
	formatPorts,
	imageInUse,
	imageName,
	isRunning,
	stateKey,
	stateTone
} from './docker.js';
import { IMAGE_REF } from './docker.js';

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
