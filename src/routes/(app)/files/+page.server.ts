import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { audit } from '#lib/server/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { config } from '#lib/server/config.js';
import { COMPRESS_JOB, EXTRACT_JOB, runCompress, runExtract } from '#lib/server/files.js';
import { parseForm } from '#lib/server/forms.js';
import { startJob } from '#lib/server/jobs.js';
import {
	ARCHIVE_FORMATS,
	PAGE_SIZE,
	SORT_KEYS,
	baseName,
	joinPath,
	normalizePath,
	parentPath,
	sortEntries,
	type ListQuery
} from '#lib/files.js';
import { absPath } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';

const querySchema = z.object({
	path: absPath.transform(normalizePath).catch('/'),
	hidden: z.enum(['0', '1']).catch('1'),
	sort: z.enum(SORT_KEYS).catch('name'),
	order: z.enum(['asc', 'desc']).catch('asc'),
	page: z.coerce.number().int().min(1).max(100_000).catch(1)
});

const errMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const load: PageServerLoad = async (event) => {
	requireSudo(event);
	const raw = Object.fromEntries(event.url.searchParams);
	const q = querySchema.parse(raw);
	const query: ListQuery = { ...q, hidden: q.hidden === '1' };
	const base = {
		query,
		socketPath: config.AGENT_SOCKET,
		agentDown: false,
		/** `not_found` and `forbidden` keep the breadcrumb usable; anything else is shown as is. */
		loadError: null as { code: string; message: string } | null,
		dir: null as Awaited<ReturnType<typeof statDir>> | null,
		total: 0,
		entries: [] as Awaited<ReturnType<typeof listDir>>
	};
	try {
		const [dir, list] = await Promise.all([statDir(query.path), listDir(query.path, query.hidden)]);
		const sorted = sortEntries(list, query.sort, query.order);
		base.dir = dir;
		base.total = sorted.length;
		base.entries = sorted.slice((query.page - 1) * PAGE_SIZE, query.page * PAGE_SIZE);
	} catch (err) {
		if (err instanceof AgentError) base.loadError = { code: err.code, message: err.message };
		else base.agentDown = true;
	}
	return base;
};

const statDir = (path: string) => agent.call('fs.stat', { path });
const listDir = async (path: string, hidden: boolean) =>
	(await agent.call('fs.list', { path, hidden })).entries;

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

type Outcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| { kind: string; ok: false; error: string; fieldErrors?: Record<string, string> };

/**
 * Parses the form, runs `work`, audits success and failure. Audit rows are written for every
 * mutation; a failed parse only returns the field errors.
 */
async function mutate<S extends z.ZodType>(
	event: Parameters<Actions[string]>[0],
	kind: string,
	schema: S,
	target: (data: z.output<S>) => string,
	work: (
		data: z.output<S>
	) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void
): Promise<Outcome> {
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

export const actions: Actions = {
	mkdir: (event) =>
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
		),

	touch: (event) =>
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
		),

	rename: (event) =>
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
		),

	move: (event) =>
		mutate(
			event,
			'move',
			z.object({ from: absPath, dest: absPath }).strict(),
			(d) => d.from,
			async (d) => {
				const to = joinPath(normalizePath(d.dest), baseName(d.from));
				await agent.call('fs.rename', { from: d.from, to, overwrite: false });
				return { to };
			}
		),

	copy: (event) =>
		mutate(
			event,
			'copy',
			z.object({ from: absPath, to: absPath }).strict(),
			(d) => d.from,
			async (d) => {
				await agent.call('fs.copy', { from: d.from, to: normalizePath(d.to) });
			}
		),

	delete: (event) =>
		mutate(
			event,
			'delete',
			z.object({ path: absPath, recursive: flag }).strict(),
			(d) => d.path,
			async (d) => {
				await agent.call('fs.delete', { paths: [d.path], recursive: d.recursive === '1' });
			}
		),

	perms: (event) =>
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
			async (d) => {
				const recursive = d.recursive === '1';
				if (recursive || d.mode !== d.origMode) {
					await agent.call('fs.chmod', { path: d.path, mode: parseInt(d.mode, 8), recursive });
				}
				if (recursive || d.user !== d.origUser || d.group !== d.origGroup) {
					await agent.call('fs.chown', { path: d.path, user: d.user, group: d.group, recursive });
				}
			}
		),

	extract: (event) =>
		mutate(
			event,
			'extract',
			z.object({ archive: absPath, dest: absPath, stripTop: flag }).strict(),
			(d) => d.archive,
			(d) => {
				const params = {
					archive: d.archive,
					dest: normalizePath(d.dest),
					stripTop: d.stripTop === '1'
				};
				const job = startJob(EXTRACT_JOB, (emit) => runExtract(emit, params));
				return { jobId: job.id };
			}
		),

	compress: (event) =>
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
			(d) => {
				const paths = z.array(absPath).min(1).max(1000).parse(JSON.parse(d.paths));
				const archive = joinPath(d.dir, `${d.name}.${d.format}`);
				const job = startJob(COMPRESS_JOB, (emit) =>
					runCompress(emit, { paths, archive, format: d.format })
				);
				return { jobId: job.id, archive };
			}
		),

	search: async (event) => {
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
};
