// The files of a new WordPress: the release wordpress.org publishes, with the panel's wp-config.php
// put in front of it. Both are gzipped tar archives, which may follow each other in one stream, so
// the 40 MB go through the panel without being held.
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { z } from 'zod';

/** The folder of the app its visitors reach. It is kept across deploys: WordPress updates itself. */
export const WORDPRESS_DIR = 'wordpress';

const CONFIG = `<?php
// Written by ATC Server. The values are on the environment variables page of the app.
define('DB_NAME', getenv('WORDPRESS_DB_NAME'));
define('DB_USER', getenv('WORDPRESS_DB_USER'));
define('DB_PASSWORD', getenv('WORDPRESS_DB_PASSWORD'));
define('DB_HOST', getenv('WORDPRESS_DB_HOST'));
define('DB_CHARSET', 'utf8mb4');
define('DB_COLLATE', '');
$table_prefix = getenv('WORDPRESS_TABLE_PREFIX') ?: 'wp_';

foreach (['AUTH', 'SECURE_AUTH', 'LOGGED_IN', 'NONCE'] as $name) {
	define($name . '_KEY', hash_hmac('sha256', $name . '_KEY', getenv('WORDPRESS_SECRET')));
	define($name . '_SALT', hash_hmac('sha256', $name . '_SALT', getenv('WORDPRESS_SECRET')));
}

// The address is the one the visitor used, so a domain can be added or changed at any time.
// WORDPRESS_URL fixes it.
$url = getenv('WORDPRESS_URL');
if (!$url && !empty($_SERVER['HTTP_HOST']))
	$url = (empty($_SERVER['HTTPS']) ? 'http://' : 'https://') . $_SERVER['HTTP_HOST'];
if ($url) {
	define('WP_HOME', rtrim($url, '/'));
	define('WP_SITEURL', rtrim($url, '/'));
}
unset($url, $name);

define('FS_METHOD', 'direct');
define('WP_DEBUG', false);

if (!defined('ABSPATH')) define('ABSPATH', __DIR__ . '/');
require_once ABSPATH . 'wp-settings.php';
`;
/** A second name at the top of the archive: the folder of the release would be taken off otherwise. */
const NOTE = `WordPress is in the folder "${WORDPRESS_DIR}", which every release shares.\n`;

/** One plain file as tar writes it. */
function tarFile(name: string, text: string): Buffer {
	const data = Buffer.from(text);
	const head = Buffer.alloc(512);
	const put = (at: number, value: string) => head.write(value, at, 'ascii');
	const octal = (value: number, width: number) => value.toString(8).padStart(width, '0');
	put(0, name);
	put(100, `${octal(0o644, 7)}\0`);
	put(108, `${octal(0, 7)}\0`);
	put(116, `${octal(0, 7)}\0`);
	put(124, `${octal(data.length, 11)}\0`);
	put(136, `${octal(Math.floor(Date.now() / 1000), 11)}\0`);
	// the sum is taken with spaces in its own place
	put(148, '        ');
	put(156, '0');
	put(257, 'ustar\x0000');
	put(
		148,
		`${octal(
			head.reduce((sum, byte) => sum + byte, 0),
			6
		)}\0 `
	);
	return Buffer.concat([head, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

const offers = z.object({ offers: z.array(z.object({ version: z.string() })).min(1) });
const VERSION = /^\d+(\.\d+){1,2}$/;
const LOCALES: Record<string, string> = { tr: 'tr_TR/' };

export type WordpressArchive = {
	version: string;
	size: number;
	/** Fails at its end when what came is not what wordpress.org published. */
	body: ReadableStream<Uint8Array>;
};

/** The newest release in the language of the panel. */
export async function wordpressArchive(
	language: string,
	get: typeof fetch = fetch
): Promise<WordpressArchive> {
	const ask = async (url: string, ms: number): Promise<Response> => {
		const res = await get(url, { signal: AbortSignal.timeout(ms), redirect: 'error' });
		if (!res.ok || !res.body) throw new Error(`${new URL(url).host} answered ${res.status}`);
		return res;
	};
	const known = await ask('https://api.wordpress.org/core/version-check/1.7/', 20_000);
	const { version } = offers.parse(await known.json()).offers[0];
	if (!VERSION.test(version)) throw new Error('api.wordpress.org named no release');
	const url = `https://downloads.wordpress.org/release/${LOCALES[language] ?? ''}wordpress-${version}.tar.gz`;
	const sum = (await (await ask(`${url}.sha1`, 20_000)).text()).trim();
	if (!/^[0-9a-f]{40}$/.test(sum)) throw new Error('wordpress.org gave no checksum');
	const res = await ask(url, 900_000);
	const length = Number(res.headers.get('content-length'));
	if (!Number.isInteger(length) || length <= 0) throw new Error('wordpress.org gave no size');
	const own = gzipSync(
		Buffer.concat([tarFile('README.txt', NOTE), tarFile(`${WORDPRESS_DIR}/wp-config.php`, CONFIG)])
	);
	const source = res.body as unknown as AsyncIterable<Uint8Array>;
	async function* parts(): AsyncGenerator<Uint8Array> {
		yield own;
		const hash = createHash('sha1');
		for await (const part of source) {
			hash.update(part);
			yield part;
		}
		if (hash.digest('hex') !== sum)
			throw new Error('the checksum of the WordPress archive does not match');
	}
	const body = Readable.toWeb(Readable.from(parts())) as ReadableStream<Uint8Array>;
	return { version, size: own.length + length, body };
}
