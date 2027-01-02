// Panel-side helpers for the file manager: path checks, download headers and the streaming bridges
// between HTTP bodies and the agent's chunked fs.download / fs.upload* ops.
import { basename, extname } from 'node:path';
import { z } from 'zod';
import { anyStill, type RealPaths, withPaths } from '#lib/server/apps/path-claims.js';
import { BusyError } from '#lib/server/platform/busy.js';
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import { formatBytes } from '#lib/format.js';
import { absPath } from '#lib/shared/agent/ops.js';
import { UNLIMITED_MS, UPLOAD_CHUNK_BYTES } from '#lib/shared/agent/protocol.js';

export const pathParam = absPath;

const MIME: Record<string, string> = {
	'.txt': 'text/plain; charset=utf-8',
	'.log': 'text/plain; charset=utf-8',
	'.md': 'text/markdown; charset=utf-8',
	'.json': 'application/json',
	'.html': 'text/html; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.ts': 'text/plain; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.pdf': 'application/pdf',
	'.zip': 'application/zip',
	'.gz': 'application/gzip',
	'.tgz': 'application/gzip',
	'.tar': 'application/x-tar'
};

export function mimeFor(path: string): string {
	return MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

/** Pictures a browser only draws. SVG is left out: opened on its own it is a document with scripts. */
const DRAWN = /^image\/(?!svg)/;

/** Asked for `inline` and a picture the page draws; anything else leaves the server as a file. */
export const drawnInline = (path: string, inline: boolean): boolean =>
	inline && DRAWN.test(mimeFor(path));

/**
 * How a file of the server is handed to the browser. The panel's own address serves it, so nothing
 * in it may ever run there: only pictures keep their type, and the sandbox holds for whatever opens.
 */
export function fileHeaders(path: string, inline: boolean): Record<string, string> {
	const type = mimeFor(path);
	const picture = type.startsWith('image/');
	return {
		'content-type': inline && picture ? type : 'application/octet-stream',
		'content-disposition': contentDisposition(path, drawnInline(path, inline)),
		'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
		'cache-control': 'no-store',
		'x-content-type-options': 'nosniff'
	};
}

/** RFC 6266 header with an ASCII fallback and a UTF-8 `filename*`. */
export function contentDisposition(path: string, inline = false): string {
	const name = basename(path) || 'download';
	const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
	return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export const uploadQuery = z
	.object({
		path: absPath,
		overwrite: z
			.enum(['0', '1'])
			.default('0')
			.transform((v) => v === '1'),
		// a page loaded before 1.62.4 names the size here too; the Content-Length header says it
		size: z
			.string()
			.regex(/^\d{1,16}$/)
			.optional()
	})
	.strict();

/** How much of a file is asked from the agent at a time, and so waits here for the browser. */
export const DOWNLOAD_PIECE = 1024 * 1024;

/**
 * A file of the server as a web stream, asked from the agent piece by piece as the reader takes
 * them; cancelling stops the call that runs. Before: the agent sent the whole file at the speed of
 * the disk and all of it waited here for a slow browser. `size` ends the stream there (the size the
 * response was announced with), whatever the file has grown to since.
 */
export function downloadStream(
	path: string,
	{
		size,
		from = agent,
		plain
	}: { size?: number; from?: Pick<typeof agent, 'call'>; plain?: boolean } = {}
): ReadableStream<Uint8Array> {
	const controller = new AbortController();
	let cancelled = false;
	let offset = 0;
	return new ReadableStream<Uint8Array>({
		async pull(ctrl) {
			const want = Math.min(DOWNLOAD_PIECE, size === undefined ? Infinity : size - offset);
			if (want <= 0) return ctrl.close();
			let got = 0;
			try {
				const piece = await from.call(
					'fs.download',
					{ path, offset, length: want, ...(plain ? { plain } : {}) },
					{
						timeoutMs: UNLIMITED_MS,
						signal: controller.signal,
						onEvent: (event, data) => {
							if (cancelled || event !== 'log') return;
							const chunk = Buffer.from((data as { chunk: string }).chunk, 'base64');
							got += chunk.length;
							ctrl.enqueue(chunk);
						}
					}
				);
				if (cancelled) return;
				offset += got;
				if (got === 0 || offset >= (size ?? piece.total)) ctrl.close();
			} catch (e) {
				if (!cancelled) ctrl.error(e);
			}
		},
		cancel() {
			cancelled = true;
			controller.abort();
		}
	});
}

const CHUNK = UPLOAD_CHUNK_BYTES;

export const realPathsBy =
	(a: Pick<typeof agent, 'call'>): RealPaths =>
	async (paths) =>
		(await a.call('fs.realpath', { paths: [...paths] })).paths;
const realPaths = realPathsBy(agent);

/**
 * One change of the file manager, refused in a folder a restore is saving or replacing. `long`: an
 * upload, which a restore may begin beside. For a quick one the agent is asked where the path
 * really is only while there is such a folder.
 */
export const touching = <T>(
	paths: readonly string[],
	work: () => Promise<T>,
	{ long = false }: { long?: boolean } = {}
): Promise<T> =>
	withPaths(
		{
			paths,
			real: long || anyStill() ? realPaths : (as) => Promise.resolve(as),
			kind: 'touch',
			refuse: (path) => new BusyError(m.files_error_restoring({ path }))
		},
		work
	);

/** Streams a request body to the agent as an upload; returns the final size. */
export async function uploadFromBody(
	body: ReadableStream<Uint8Array>,
	opts: { path: string; size: number; overwrite: boolean },
	to: Pick<typeof agent, 'call'> = agent
): Promise<number> {
	const { uploadId } = await to.call('fs.uploadBegin', {
		path: opts.path,
		size: opts.size,
		overwrite: opts.overwrite
	});
	const reader = body.getReader();
	let pending: Buffer[] = [];
	let pendingBytes = 0;
	const flush = async () => {
		if (!pendingBytes) return;
		const data = Buffer.concat(pending).toString('base64');
		pending = [];
		pendingBytes = 0;
		await to.call('fs.uploadChunk', { uploadId, data }, { timeoutMs: 120_000 });
	};
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			let buf = Buffer.from(value);
			while (buf.length) {
				const take = Math.min(buf.length, CHUNK - pendingBytes);
				pending.push(buf.subarray(0, take));
				pendingBytes += take;
				buf = buf.subarray(take);
				if (pendingBytes >= CHUNK) await flush();
			}
		}
		await flush();
		return (await to.call('fs.uploadEnd', { uploadId, abort: false }, { timeoutMs: 120_000 })).size;
	} catch (e) {
		await to.call('fs.uploadEnd', { uploadId, abort: true }).catch(() => undefined);
		throw e;
	}
}

const LINE_EVENT = (event: string, data: unknown, emit: (line: string) => void): void => {
	if (event === 'log') {
		const line = (data as { line?: unknown } | null)?.line;
		if (typeof line === 'string') emit(line);
	} else if (event === 'progress') {
		const p = data as { entries?: unknown; total?: unknown } | null;
		if (typeof p?.entries === 'number') {
			emit(typeof p.total === 'number' ? `${p.entries} / ${p.total}` : String(p.entries));
		}
	}
};

/** Job body for kind `files.extract`: runs fs.extract and forwards its log and progress lines. */
export async function runExtract(
	emit: (line: string) => void,
	params: { archive: string; dest: string; stripTop: boolean },
	signal?: AbortSignal
): Promise<{ ok: true; entries: number; bytes: number }> {
	emit(`${params.archive} -> ${params.dest}`);
	return agent.call('fs.extract', params, {
		timeoutMs: UNLIMITED_MS,
		signal,
		onEvent: (event, data) => LINE_EVENT(event, data, emit)
	});
}

/** Job body for kind `files.compress`. */
export async function runCompress(
	emit: (line: string) => void,
	params: { paths: string[]; archive: string; format: 'zip' | 'tar.gz' },
	signal?: AbortSignal
): Promise<{ ok: true; size: number }> {
	emit(`${params.paths.length} -> ${params.archive}`);
	return agent.call('fs.compress', params, {
		timeoutMs: UNLIMITED_MS,
		signal,
		onEvent: (event, data) => LINE_EVENT(event, data, emit)
	});
}

/** Job body for kinds `files.copy` and `files.move`: one line per changed percentage. */
export async function runTransfer(
	emit: (line: string) => void,
	params: { from: string; to: string; move: boolean },
	signal?: AbortSignal
): Promise<{ ok: true; bytes: number; files: number }> {
	emit(`${params.from} -> ${params.to}`);
	let last = -1;
	const r = await agent.call('fs.transfer', params, {
		timeoutMs: UNLIMITED_MS,
		signal,
		onEvent: (event, data) => {
			if (event !== 'progress') return;
			const { bytes, total } = data as { bytes: number; total: number };
			const pct = total > 0 ? Math.floor((bytes / total) * 100) : 0;
			if (pct === last) return;
			last = pct;
			emit(`${pct}% · ${formatBytes(bytes)} / ${formatBytes(total)}`);
		}
	});
	// said in the outcome: a move takes the source, and with it the only place they were kept
	if (r.skipped)
		emit(
			`warning: the target disk did not keep the owner, mode or times of ${r.skipped.count} entries (${r.skipped.reason})`
		);
	return r;
}

export const DELETE_JOB = 'files.delete';
export const PERMS_JOB = 'files.perms';
export const COPY_JOB = 'files.copy';
export const MOVE_JOB = 'files.move';
export const EXTRACT_JOB = 'files.extract';
export const COMPRESS_JOB = 'files.compress';
