// Form actions of the file manager. The Files page registers them as they are; a page that embeds
// the manager next to its own actions registers them under a prefix (`fileActions('fs_')`).
import { claimRealPaths, type RealPaths } from '#lib/server/path-claims.js';
import type { RequestEvent } from '@sveltejs/kit';
import { invalidateListings } from '#lib/server/files-view.js';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { audit } from '#lib/server/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	COMPRESS_JOB,
	COPY_JOB,
	DELETE_JOB,
	EXTRACT_JOB,
	MOVE_JOB,
	PERMS_JOB,
	runCompress,
	runExtract,
	runTransfer
} from '#lib/server/files.js';
import { parseForm } from '#lib/server/forms.js';
import { handOver, startJob } from '#lib/server/jobs.js';
import { ARCHIVE_FORMATS, baseName, joinPath, normalizePath, parentPath } from '#lib/files.js';
import { absPath } from '#lib/shared/agent/ops.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import * as m from '#lib/paraglide/messages.js';

const errMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const nameField = z
	.string()
	.trim()
	.min(1)
	.max(255)
	.refine((n) => !n.includes('/') && !n.includes('\0') && n !== '.' && n !== '..');
const flag = z.enum(['0', '1']).default('0');
const owner = z
	.string()
	.trim()
	.regex(/^[A-Za-z0-9_.-]{1,64}$/);
const dirName = z.object({ dir: absPath, name: nameField }).strict();

export type FileOutcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| { kind: string; ok: false; error: string; fieldErrors?: Record<string, string> };

/**
 * Parses the form, runs `work`, audits success and failure. Audit rows are written for every
 * mutation; a failed parse only returns the field errors.
 */
async function mutate<S extends z.ZodType>(
	event: RequestEvent,
	kind: string,
	schema: S,
	target: (data: z.output<S>) => string,
	work: (
		data: z.output<S>
	) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void
): Promise<FileOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, schema);
	if (!parsed.data) {
		return {
			kind,
			ok: false,
			error: m.files_error_invalid(),
			fieldErrors: Object.fromEntries(
				Object.keys(parsed.fieldErrors ?? {}).map((k) => [k, m.files_error_field()])
			)
		};
	}
	const actor = event.locals.user!.username;
	const at = target(parsed.data);
	try {
		const extra = (await work(parsed.data)) ?? {};
		audit(actor, `files.${kind}`, at, undefined, event.getClientAddress());
		return { kind, ok: true, ...extra };
	} catch (err) {
		audit(actor, `files.${kind}.failed`, at, { error: errMessage(err) }, event.getClientAddress());
		return { kind, ok: false, error: errMessage(err) };
	}
}

export const mkdirAction = (event: RequestEvent) =>
	mutate(
		event,
		'mkdir',
		dirName,
		(d) => joinPath(d.dir, d.name),
		async (d) => {
			const path = joinPath(d.dir, d.name);
			await agent.call('fs.mkdir', { path });
			return { path };
		}
	);

export const touchAction = (event: RequestEvent) =>
	mutate(
		event,
		'touch',
		dirName,
		(d) => joinPath(d.dir, d.name),
		async (d) => {
			const path = joinPath(d.dir, d.name);
			await agent.call('fs.write', { path, content: '', encoding: 'utf8', createOnly: true });
			return { path };
		}
	);

export const renameAction = (event: RequestEvent) =>
	mutate(
		event,
		'rename',
		z.object({ from: absPath, name: nameField }).strict(),
		(d) => d.from,
		async (d) => {
			const to = joinPath(parentPath(d.from), d.name);
			await agent.call('fs.rename', { from: d.from, to, overwrite: false });
			return { to };
		}
	);

const realPaths: RealPaths = async (paths) =>
	(await agent.call('fs.realpath', { paths: [...paths] })).paths;

/**
 * A file job that holds `paths` (as written and where they are on disk) while it runs: refused at once when another one is at work on the
 * same paths, or inside or above them.
 */
async function pathJob(
	kind: string,
	paths: readonly string[],
	run: Parameters<typeof startJob>[1]
) {
	const claim = await claimRealPaths(paths, realPaths);
	if ('busy' in claim) throw new Error(m.files_error_busy({ path: claim.busy }));
	const { release } = claim;
	try {
		return startJob(
			kind,
			async (emit, signal) => {
				try {
					return await run(emit, signal);
				} finally {
					release();
				}
			},
			{ cancellable: true }
		);
	} catch (err) {
		release();
		throw err;
	}
}

/** Work that is not finished within a moment goes on as a job the page follows. */
async function quickOrJob(
	kind: string,
	paths: readonly string[],
	run: Parameters<typeof startJob>[1]
): Promise<{ jobId?: string }> {
	const { jobId } = await handOver(await pathJob(kind, paths, run));
	return jobId ? { jobId } : {};
}
const runToDisk = async (from: string, to: string, move: boolean) => ({
	to,
	...(await quickOrJob(move ? MOVE_JOB : COPY_JOB, [from, to], (emit, signal) =>
		runTransfer(emit, { from, to, move }, signal)
	))
});

export const moveAction = (event: RequestEvent) =>
	mutate(
		event,
		'move',
		z.object({ from: absPath, dest: absPath }).strict(),
		(d) => d.from,
		(d) => runToDisk(d.from, joinPath(normalizePath(d.dest), baseName(d.from)), true)
	);

export const copyAction = (event: RequestEvent) =>
	mutate(
		event,
		'copy',
		z.object({ from: absPath, dest: absPath, name: nameField }).strict(),
		(d) => d.from,
		(d) => runToDisk(d.from, joinPath(normalizePath(d.dest), d.name), false)
	);

export const deleteAction = (event: RequestEvent) =>
	mutate(
		event,
		'delete',
		z.object({ path: absPath, recursive: flag }).strict(),
		(d) => d.path,
		(d) =>
			quickOrJob(DELETE_JOB, [d.path], (emit, signal) => {
				emit(d.path);
				return agent.call(
					'fs.delete',
					{ paths: [d.path], recursive: d.recursive === '1' },
					{ timeoutMs: UNLIMITED_MS, signal }
				);
			})
	);

export const permsAction = (event: RequestEvent) =>
	mutate(
		event,
		'perms',
		z
			.object({
				path: absPath,
				mode: z.string().regex(/^[0-7]{3,4}$/),
				user: owner,
				group: owner,
				recursive: flag,
				origMode: z.string().regex(/^[0-7]{3,4}$/),
				origUser: z.string().max(64),
				origGroup: z.string().max(64)
			})
			.strict(),
		(d) => d.path,
		(d) =>
			quickOrJob(PERMS_JOB, [d.path], async (emit, signal) => {
				const { path, user, group } = d;
				const recursive = d.recursive === '1';
				const opts = { timeoutMs: UNLIMITED_MS, signal };
				emit(path);
				if (recursive || d.mode !== d.origMode)
					await agent.call('fs.chmod', { path, mode: parseInt(d.mode, 8), recursive }, opts);
				if (recursive || user !== d.origUser || group !== d.origGroup)
					await agent.call('fs.chown', { path, user, group, recursive }, opts);
			})
	);

export const extractAction = (event: RequestEvent) =>
	mutate(
		event,
		'extract',
		z.object({ archive: absPath, dest: absPath, stripTop: flag }).strict(),
		(d) => d.archive,
		async (d) => {
			const params = {
				archive: d.archive,
				dest: normalizePath(d.dest),
				stripTop: d.stripTop === '1'
			};
			const job = await pathJob(EXTRACT_JOB, [params.archive, params.dest], (emit, signal) =>
				runExtract(emit, params, signal)
			);
			return { jobId: job.id };
		}
	);

export const compressAction = (event: RequestEvent) =>
	mutate(
		event,
		'compress',
		z
			.object({
				dir: absPath,
				name: nameField,
				format: z.enum(ARCHIVE_FORMATS),
				// JSON array of absolute paths
				paths: z.string().max(200_000)
			})
			.strict(),
		(d) => joinPath(d.dir, d.name),
		async (d) => {
			const paths = z.array(absPath).min(1).max(1000).parse(JSON.parse(d.paths));
			const archive = joinPath(d.dir, `${d.name}.${d.format}`);
			const job = await pathJob(COMPRESS_JOB, [...paths, archive], (emit, signal) =>
				runCompress(emit, { paths, archive, format: d.format }, signal)
			);
			return { jobId: job.id, archive };
		}
	);

export async function searchAction(event: RequestEvent) {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ dir: absPath, query: z.string().trim().min(1).max(200) }).strict()
	);
	if (!parsed.data) {
		return { kind: 'search' as const, ok: false as const, error: m.files_error_invalid() };
	}
	try {
		const r = await agent.call('fs.search', {
			path: parsed.data.dir,
			query: parsed.data.query,
			limit: 200
		});
		const results = await Promise.all(
			r.matches.map(async (path) => ({
				path,
				type: (await agent.call('fs.stat', { path }).catch(() => null))?.type ?? 'other'
			}))
		);
		return { kind: 'search' as const, ok: true as const, results, truncated: r.truncated };
	} catch (err) {
		return { kind: 'search' as const, ok: false as const, error: errMessage(err) };
	}
}

/** Every file action keyed by `<prefix><name>`; the dialogs post to the same names. */
export function fileActions(
	prefix = ''
): Record<string, (event: RequestEvent) => Promise<unknown>> {
	// every action but search changes a directory: the listing cache is dropped afterwards
	const fresh =
		(act: (event: RequestEvent) => Promise<unknown>) =>
		async (event: RequestEvent): Promise<unknown> => {
			try {
				return await act(event);
			} finally {
				invalidateListings();
			}
		};
	return {
		[`${prefix}mkdir`]: fresh(mkdirAction),
		[`${prefix}touch`]: fresh(touchAction),
		[`${prefix}rename`]: fresh(renameAction),
		[`${prefix}move`]: fresh(moveAction),
		[`${prefix}copy`]: fresh(copyAction),
		[`${prefix}delete`]: fresh(deleteAction),
		[`${prefix}perms`]: fresh(permsAction),
		[`${prefix}extract`]: fresh(extractAction),
		[`${prefix}compress`]: fresh(compressAction),
		[`${prefix}search`]: searchAction
	};
}
