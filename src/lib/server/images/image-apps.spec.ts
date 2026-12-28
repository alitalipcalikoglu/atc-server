import { describe, expect, it } from 'vitest';
import { composeServices } from '#lib/server/docker/stacks.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { BUILT_IMAGE, builtImage } from '#lib/shared/built-image.js';
import {
	builderOf,
	composeOf,
	freeName,
	getImageApp,
	imageIn,
	imageSettings,
	imageSource,
	insertImageApp,
	saveSettings,
	settingsSchema,
	volumeName
} from './image-apps.js';

const source = { kind: 'git', url: 'https://git.test/acme/blog.git', branch: 'main' } as const;
const settings = (over: object = {}) => settingsSchema.parse({ port: 3000, ...over });
type Model = {
	services: Record<string, Record<string, unknown>>;
	volumes?: Record<string, unknown>;
	networks?: Record<string, unknown>;
};
const model = (over: object, name = 'blog'): Model =>
	JSON.parse(composeOf(name, settings(over), builtImage(name, '20261228-101500'))) as Model;

describe('the compose file of a built app', () => {
	it('starts the image that was made here, and asks no registry for it', () => {
		const text = composeOf('blog', settings(), builtImage('blog', '20261228-101500'));
		expect(composeServices(text)).toEqual(['blog']);
		const service = (JSON.parse(text) as Model).services.blog;
		expect(service).toMatchObject({
			image: 'localhost/atc-build/blog:20261228-101500',
			pull_policy: 'never',
			environment: { PORT: '3000' },
			expose: ['3000']
		});
		expect(service).not.toHaveProperty('ports');
		expect(imageIn('blog', text)).toBe('localhost/atc-build/blog:20261228-101500');
		expect(imageIn('blog', 'services:\n  blog:\n    image: x')).toBeNull();
	});

	it('gives the values as they were typed: a $ is no variable of Compose', () => {
		const { environment } = model({ env: { PASS: 'a$b${C}', PORT: '1' } }).services.blog;
		expect(environment).toEqual({ PASS: 'a$$b$${C}', PORT: '3000' });
	});

	it('keeps each folder in a volume that has the same name whatever else is on the list', () => {
		const one = model({ volumes: ['/app/data'] });
		const two = model({ volumes: ['/app/uploads', '/app/data'], networks: ['atc'], memoryMb: 512 });
		const name = volumeName('/app/data');
		expect(one.services.blog.volumes).toEqual([`${name}:/app/data`]);
		expect(two.services.blog.volumes).toContain(`${name}:/app/data`);
		expect(Object.keys(two.volumes ?? {})).toContain(name);
		// two paths that read the same without their signs are two volumes
		expect(volumeName('/app-data')).not.toBe(name);
		expect(two.networks).toEqual({ atc: { external: true } });
		expect(two.services.blog).toMatchObject({ mem_limit: '512m', networks: ['default', 'atc'] });
	});
});

describe('settings', () => {
	it.each([
		[{ port: 0 }],
		[{ port: 70_000 }],
		[{ dockerfile: '../Dockerfile' }],
		[{ folder: '/etc' }],
		[{ volumes: ['data'] }],
		[{ volumes: ['/app/../etc'] }],
		[{ volumes: ['/'] }],
		[{ networks: ['host'] }],
		[{ healthPath: 'health' }],
		[{ healthPath: '/a b' }],
		[{ env: { 'A-B': 'x' } }],
		[{ memoryMb: 4 }]
	])('refuses %o', (over) => {
		expect(settingsSchema.safeParse({ port: 3000, ...over }).success).toBe(false);
	});

	it('are kept with the variables encrypted, and read back as they were', () => {
		const db = testDb();
		expect(freeName('blog', db)).toBe(true);
		insertImageApp('blog', source, settings(), db);
		expect(freeName('blog', db)).toBe(false);
		expect(freeName('Blog!', db)).toBe(false);
		const next = settings({ env: { KEY: 'gizli' }, volumes: ['/data'], healthPath: '/up' });
		saveSettings('blog', next, db);
		const row = getImageApp('blog', db)!;
		expect(row.envEnc).not.toContain('gizli');
		expect(imageSettings(row)).toEqual(next);
		expect(imageSource(row)).toMatchObject(source);
	});
});

describe('names', () => {
	it('fit what the system takes, however long the app is called', () => {
		const long = 'a'.repeat(63);
		expect(builderOf(long).name.length).toBeLessThanOrEqual(32);
		expect(builderOf(long).name).not.toBe(builderOf(`${long.slice(0, 62)}b`).name);
		expect(builtImage(long, '20261228-101500')).toMatch(BUILT_IMAGE);
	});
});
