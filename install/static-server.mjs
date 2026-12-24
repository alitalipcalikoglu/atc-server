// Serves the files a project was built into (Astro, Vite, a Next.js export…), for apps that have
// nothing to start themselves. Runs as the app's user: static-server.mjs <folder>, PORT from the panel.
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

const TYPES = {
	'.avif': 'image/avif',
	'.css': 'text/css; charset=utf-8',
	'.gif': 'image/gif',
	'.htm': 'text/html; charset=utf-8',
	'.html': 'text/html; charset=utf-8',
	'.ico': 'image/x-icon',
	'.jpeg': 'image/jpeg',
	'.jpg': 'image/jpeg',
	'.js': 'text/javascript; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.map': 'application/json; charset=utf-8',
	'.md': 'text/markdown; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.mp3': 'audio/mpeg',
	'.mp4': 'video/mp4',
	'.pdf': 'application/pdf',
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
	'.txt': 'text/plain; charset=utf-8',
	'.wasm': 'application/wasm',
	'.webm': 'video/webm',
	'.webmanifest': 'application/manifest+json',
	'.webp': 'image/webp',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.xml': 'application/xml; charset=utf-8'
};

const root = await realpath(resolve(process.argv[2] ?? '.'));

/** The file behind a path inside the folder; null when there is none (links out of it count as none). */
async function find(path) {
	try {
		const file = await realpath(join(root, path));
		if (file !== root && !file.startsWith(root + sep)) return null;
		const info = await stat(file);
		return info.isFile() ? { file, info } : null;
	} catch {
		return null;
	}
}
const isFolder = (path) =>
	stat(join(root, path)).then(
		(s) => s.isDirectory(),
		() => false
	);

function send(req, res, status, { file, info }) {
	const headers = {
		'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
		'x-content-type-options': 'nosniff',
		'cache-control': 'no-cache',
		'last-modified': info.mtime.toUTCString(),
		etag: `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`,
		'accept-ranges': 'bytes'
	};
	if (status === 200 && req.headers['if-none-match'] === headers.etag)
		return res.writeHead(304, headers).end();
	let [start, end] = [0, info.size - 1];
	const range = status === 200 && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
	if (range && (range[1] || range[2])) {
		start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
		if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
		if (start > end) return res.writeHead(416, { 'content-range': `bytes */${info.size}` }).end();
		status = 206;
		headers['content-range'] = `bytes ${start}-${end}/${info.size}`;
	}
	res.writeHead(status, { ...headers, 'content-length': end - start + 1 });
	if (req.method === 'HEAD' || info.size === 0) return res.end();
	const body = createReadStream(file, { start, end }).on('error', () => res.destroy());
	// `pipe` only lets go of the file when the visitor leaves; it stayed open until the process
	// ended, one for every download given up and every jump in a video
	res.on('close', () => body.destroy());
	body.pipe(res);
}

/**
 * Names with a dot in front are never part of a site, at any depth; the one exception is the folder
 * of well-known addresses at the top. The panel's rule (src/lib/shared/site-hidden.ts), written out
 * here because this file runs alone, with the app's own Node; a test holds the two together.
 */
function hiddenInSite(path) {
	const names = path.split('/').filter((name) => name !== '');
	return names.some((name, i) => name.startsWith('.') && !(i === 0 && name === '.well-known'));
}

const server = createServer(async (req, res) => {
	if (req.method !== 'GET' && req.method !== 'HEAD')
		return res.writeHead(405, { allow: 'GET, HEAD' }).end();
	const [raw, query] = req.url.split(/\?(.*)/s);
	let path;
	try {
		path = decodeURIComponent(raw);
	} catch {
		return res.writeHead(400).end();
	}
	if (path.includes('\0') || hiddenInSite(path)) return res.writeHead(404).end();
	const name = path.replace(/\/+$/, '');
	const exact = path.endsWith('/') ? null : await find(path);
	if (exact) return send(req, res, 200, exact);
	const index = await find(`${name}/index.html`);
	if (index && name && !path.endsWith('/') && (await isFolder(name))) {
		// one leading slash only: "//host/" would lead to another site
		const to = `${raw.replace(/^\/+/, '/')}/${query ? `?${query}` : ''}`;
		return res.writeHead(308, { location: to }).end();
	}
	const page = index ?? (name ? await find(`${name}.html`) : null);
	if (page) return send(req, res, 200, page);
	const missing = await find('404.html');
	if (missing) return send(req, res, 404, missing);
	// without a page for it, an address that is no file belongs to the router in the browser
	const app = extname(name) ? null : await find('index.html');
	if (app) return send(req, res, 200, app);
	res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
});
server.listen(Number(process.env.PORT), '127.0.0.1');
