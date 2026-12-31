import { describe, expect, it } from 'vitest';
import { repoOf } from '#lib/shared/image-ref.js';
import { pinDoubts, pinnedRef, pinsOf, sameImage } from './image-pins.js';
import { notPinned, pullsAnew, resolvedImages } from '#lib/server/docker/compose-config.js';
import { pinImages, serviceImages, unpinned } from '#lib/server/docker/compose-pins.js';

const D = (c: string) => `sha256:${c.repeat(64)}`;

describe('image pins', () => {
	// with the image store of Docker 29 an image built here has a digest too, under a name no
	// registry can be asked for
	it('leaves an image built from a repository by its own name', () => {
		const image = 'localhost/atc-build/blog:20261228-101500';
		const imageDigests = [`localhost/atc-build/blog@${D('a')}`];
		expect(pinsOf([{ name: 'blog-blog-1', image, labels: {}, imageDigests }])).toEqual({});
	});

	it('finds the digest of the image a container was created from', () => {
		expect(repoOf('nginx:1.27')).toBe('nginx');
		expect(repoOf('reg.example.com:5000/a/b:2@sha256:x')).toBe('reg.example.com:5000/a/b');
		expect(repoOf('reg.example.com:5000/a/b')).toBe('reg.example.com:5000/a/b');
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

	// regression: an image without a digest was left out in silence, and of copies that run different
	// images the first one's stood for all of them
	it('knows an image without a digest by its id for a way back, and says what stays unsure', () => {
		const c = (service: string, image: string, more: object) => ({
			...{ name: `shop-${service}`, image, labels: { 'com.docker.compose.service': service } },
			...{ imageDigests: [] as string[], ...more }
		});
		const own = [
			c('web', 'nginx:1', { imageDigests: [`nginx@${D('a')}`] }),
			c('web', 'nginx:1', { imageDigests: [`nginx@${D('b')}`] }),
			c('tool', 'mine:1', { imageId: D('c') }),
			c('odd', 'other:1', {})
		];
		expect(pinsOf(own)).toEqual({ web: `nginx@${D('a')}` });
		expect(pinsOf(own, { here: true })).toEqual({ web: `nginx@${D('a')}`, tool: D('c') });
		expect(pinDoubts(own)).toEqual({ loose: ['odd'], mixed: ['web'] });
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
		const out = pinImages(yaml, { web: `nginx@${D('d')}` });
		expect(out).toEqual({
			yaml: yaml.replace(`    image: "nginx:\${TAG:-1}" # the site`, `    image: nginx@${D('d')}`),
			missed: [],
			lines: [
				{ was: `    image: "nginx:\${TAG:-1}" # the site`, now: `    image: nginx@${D('d')}` }
			]
		});
		// and back, with what was edited meanwhile left as it is
		expect(unpinned(out.yaml, out.lines)).toBe(yaml);
		const edited = out.yaml.replace("ports: ['80']", "ports: ['81']");
		expect(unpinned(edited, out.lines)).toBe(yaml.replace("'80'", "'81'"));
		// compose makes nothing for a service the file does not have
		expect(pinImages('volumes: {}\n', { web: 'x' })).toEqual({
			yaml: 'volumes: {}\n',
			missed: [],
			lines: []
		});
	});

	// regression: a service whose image comes from an anchor (`<<: *base`) or `extends` has no image
	// line of its own; it was left on its tag and taken back with the tag's new image
	it('pins services whose image comes from an anchor, extends or a build, with a key of their own', () => {
		const yaml = `x-base: &base
  image: shop:1
  restart: always
services:
  web:
    <<: *base
    ports: ['80']
  worker:
    extends:
      file: common.yaml
      service: base
  built:
    build: .
  inline: *base
  flow: { <<: *base }
`;
		const own = pinImages(yaml, { web: `shop@${D('a')}`, built: `shop@${D('a')}` });
		expect(unpinned(own.yaml, own.lines)).toBe(yaml);
		expect(serviceImages(yaml)).toEqual({});
		expect(serviceImages("services:\n  a:\n    image: 'x:1' # y\n  b:\n    image: ${I}\n")).toEqual(
			{
				a: 'x:1'
			}
		);
		const out = pinImages(yaml, {
			web: `shop@${D('a')}`,
			worker: `shop@${D('b')}`,
			built: `x@${D('c')}`,
			inline: `shop@${D('d')}`,
			flow: `shop@${D('e')}`,
			gone: `shop@${D('f')}`
		});
		expect(out.missed).toEqual(['inline', 'flow']);
		expect(out.yaml).toContain(`  web:\n    image: shop@${D('a')}\n    <<: *base\n`);
		expect(out.yaml).toContain(`  worker:\n    image: shop@${D('b')}\n    extends:\n`);
		expect(out.yaml).toContain(`  built:\n    image: x@${D('c')}\n    build: .\n`);
		// the anchor itself and the lines on one line stay as written
		expect(out.yaml).toContain('x-base: &base\n  image: shop:1\n');
		expect(out.yaml).toContain('  inline: *base\n  flow: { <<: *base }\n');
	});

	// regression: a quoted service name (`"worker":`) was not seen: neither pinned nor named as missed
	it('pins services whose names are quoted', () => {
		const yaml = `services:\n  "worker":\n    image: w:1\n  'db':\n    build: .\n`;
		const out = pinImages(yaml, { worker: `w@${D('a')}`, db: `d@${D('b')}` });
		expect(out.missed).toEqual([]);
		expect(out.yaml).toBe(
			`services:\n  "worker":\n    image: w@${D('a')}\n  'db':\n    image: d@${D('b')}\n    build: .\n`
		);
	});

	it('names each service that compose would not start with its pin', () => {
		const resolved = resolvedImages(
			JSON.stringify({
				services: { web: { image: `w@${D('a')}` }, worker: { image: 'w:1' }, built: {} }
			})
		);
		expect(resolved).toEqual({ web: `w@${D('a')}`, worker: 'w:1', built: null });
		expect(
			notPinned(resolved, { web: `w@${D('a')}`, worker: `w@${D('a')}`, built: 'x', gone: 'y' })
		).toEqual(['worker', 'built']);
	});
});

// regression: a service from an `include`d file keeps its tag; it may start only when the tag still
// names the image of the backup here
describe('a tag in place of a pin', () => {
	const images = [
		{ id: 'aaaaaaaaaaaa', tags: ['nginx:1'], digests: [`nginx@${D('a')}`] },
		{ id: 'bbbbbbbbbbbb', tags: ['shop:latest'], digests: [] }
	];
	it('counts only while it names the very image', () => {
		expect(sameImage(images, 'nginx:1', `nginx@${D('a')}`)).toBe(true);
		expect(sameImage(images, 'docker.io/library/nginx:1', `nginx@${D('a')}`)).toBe(true);
		expect(sameImage(images, 'index.docker.io/library/nginx:1', `nginx@${D('a')}`)).toBe(true);
		expect(sameImage(images, 'shop', `sha256:${'b'.repeat(64)}`)).toBe(true);
		expect(sameImage(images, 'shop:latest', 'bbbbbbbbbbbb')).toBe(true);
		expect(sameImage(images, 'nginx:1', `nginx@${D('c')}`)).toBe(false);
		expect(sameImage(images, 'nginx:2', `nginx@${D('a')}`)).toBe(false);
		expect(sameImage(images, null, `nginx@${D('a')}`)).toBe(false);
	});
	it('does not count for a service that pulls or builds at each start', () => {
		const services = {
			a: { image: 'x' },
			b: { image: 'x', pull_policy: 'always' },
			c: { image: 'x', pull_policy: 'missing' }
		};
		expect([...pullsAnew(JSON.stringify({ services }))]).toEqual(['b']);
	});
});
