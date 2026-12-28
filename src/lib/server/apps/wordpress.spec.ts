import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runInstaller, wordpressEnv, wordpressInput } from './wordpress.js';
import { wordpressArchive } from './wordpress-files.js';

let dir = '';
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'wp-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** wordpress.org with one release, and what was asked of it. */
function published(change: { sum?: string; version?: string } = {}) {
	mkdirSync(join(dir, 'src/wordpress'), { recursive: true });
	writeFileSync(join(dir, 'src/wordpress/index.php'), '<?php // theirs');
	execFileSync('tar', ['-czf', join(dir, 'wp.tar.gz'), '-C', join(dir, 'src'), 'wordpress']);
	const archive = readFileSync(join(dir, 'wp.tar.gz'));
	const asked: string[] = [];
	const get = ((url: string) => {
		asked.push(url);
		if (url.startsWith('https://api.'))
			return Promise.resolve(Response.json({ offers: [{ version: change.version ?? '7.2' }] }));
		if (url.endsWith('.sha1'))
			return Promise.resolve(
				new Response(change.sum ?? createHash('sha1').update(archive).digest('hex'))
			);
		return Promise.resolve(
			new Response(archive, { headers: { 'content-length': String(archive.length) } })
		);
	}) as typeof fetch;
	return { asked, get };
}

describe('the files of a new WordPress', () => {
	it('are the published ones with the config of the panel beside them, in one archive', async () => {
		const { asked, get } = published();
		const { version, size, body } = await wordpressArchive('tr', get);
		const bytes = Buffer.from(await new Response(body).arrayBuffer());
		expect(version).toBe('7.2');
		expect(bytes).toHaveLength(size);
		expect(asked.at(-1)).toBe('https://downloads.wordpress.org/release/tr_TR/wordpress-7.2.tar.gz');
		writeFileSync(join(dir, 'out.tar.gz'), bytes);
		mkdirSync(join(dir, 'out'));
		execFileSync('tar', ['-xzf', join(dir, 'out.tar.gz'), '-C', join(dir, 'out')]);
		// two names at the top: the folder is not taken off when the release is unpacked
		expect(readdirSync(join(dir, 'out')).sort()).toEqual(['README.txt', 'wordpress']);
		expect(readdirSync(join(dir, 'out/wordpress')).sort()).toEqual(['index.php', 'wp-config.php']);
		expect(readFileSync(join(dir, 'out/wordpress/wp-config.php'), 'utf8')).toContain(
			"getenv('WORDPRESS_DB_PASSWORD')"
		);
	});

	it('fail when they are not what was published', async () => {
		const { get } = published({ sum: 'a'.repeat(40) });
		const { body } = await wordpressArchive('en', get);
		await expect(new Response(body).arrayBuffer()).rejects.toThrow();
		await expect(wordpressArchive('en', published({ version: '../x' }).get)).rejects.toThrow(
			'named no release'
		);
	});
});

describe('setting it up', () => {
	const admin = {
		name: 'Blog',
		adminUser: 'boss',
		adminEmail: 'a@b.co',
		adminPassword: 'x'.repeat(12)
	};

	it('reaches the database by its loopback port, with a secret of its own', () => {
		const db = { port: 5001, dbName: 'blog', dbUser: 'blog' };
		const env = wordpressEnv(db, 'p', 'wp_');
		expect(env).toMatchObject({ WORDPRESS_DB_HOST: '127.0.0.1:5001', WORDPRESS_DB_PASSWORD: 'p' });
		expect(env.WORDPRESS_SECRET).not.toBe(wordpressEnv(db, 'p', 'wp_').WORDPRESS_SECRET);
	});

	it('is done only once the login page opens instead of the installer', async () => {
		const answers = (login: Response) =>
			((url: string) =>
				Promise.resolve(url.includes('install.php') ? new Response('ok') : login)) as typeof fetch;
		await runInstaller(1, admin, answers(new Response('<form id="loginform">')));
		const still = new Response(null, {
			status: 302,
			headers: { location: '/wp-admin/install.php' }
		});
		await expect(runInstaller(1, admin, answers(still))).rejects.toThrow('WordPress');
	});

	it('takes no short password and no name WordPress would change', () => {
		const of = (over: object) =>
			wordpressInput.safeParse({ phpVersion: '8.5', ...admin, ...over }).success;
		expect(of({})).toBe(true);
		expect(of({ adminPassword: 'short' })).toBe(false);
		expect(of({ adminUser: 'a b' })).toBe(false);
		expect(of({ adminEmail: 'nobody' })).toBe(false);
	});
});
