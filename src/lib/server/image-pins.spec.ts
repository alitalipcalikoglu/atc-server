import { describe, expect, it } from 'vitest';
import { imageRepo, pinnedRef, pinsOf } from './image-pins.js';
import { pinImages } from './store/compose-import.js';

const D = (c: string) => `sha256:${c.repeat(64)}`;

describe('image pins', () => {
	it('finds the digest of the image a container was created from', () => {
		expect(imageRepo('nginx:1.27')).toBe('nginx');
		expect(imageRepo('reg.example.com:5000/a/b:2@sha256:x')).toBe('reg.example.com:5000/a/b');
		expect(imageRepo('reg.example.com:5000/a/b')).toBe('reg.example.com:5000/a/b');
		expect(pinnedRef('docker.io/library/nginx:1', [`other@${D('a')}`, `nginx@${D('b')}`])).toBe(
			`nginx@${D('b')}`
		);
		// built or loaded here: no digest to pin
		expect(pinnedRef('local/app:dev', [])).toBeNull();
		expect(
			pinsOf([
				{
					name: 'shop-web-1',
					image: 'nginx:1',
					labels: { 'com.docker.compose.service': 'web' },
					imageDigests: [`nginx@${D('c')}`]
				},
				{ name: 'box', image: 'alpine', labels: {}, imageDigests: undefined }
			])
		).toEqual({ web: `nginx@${D('c')}` });
	});

	it('pins the image lines of a compose file and keeps the rest as written', () => {
		const yaml = `# shop
services:
  web:
    image: "nginx:\${TAG:-1}" # the site
    ports: ['80']
  db:
    image: postgres:17
  built:
    build: .
`;
		const out = pinImages(yaml, { web: `nginx@${D('d')}`, built: `x@${D('e')}` });
		expect(out).toBe(
			yaml.replace(`    image: "nginx:\${TAG:-1}" # the site`, `    image: nginx@${D('d')}`)
		);
		expect(pinImages('volumes: {}\n', { web: 'x' })).toBe('volumes: {}\n');
	});
});
