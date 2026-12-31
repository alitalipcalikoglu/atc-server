// The form of an application (AppFields.svelte) as `appInput` data.
import { diskLimitMb } from '#lib/apps.js';
import { parseEnv } from '#lib/env-text.js';
import { type AppInput, parseSharedPaths, RESERVED_ENV } from '#lib/server/apps/app-input.js';
import { cleanFolder, SOURCE_FIELDS } from '#lib/server/apps/source-input.js';
import { splitArgs } from '#lib/server/platform/argv.js';
import { parseForm } from '#lib/server/platform/forms.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';

const num = (s: string | undefined): number | undefined =>
	s === undefined || s.trim() === '' ? undefined : Number(s);

const PHP_FIELDS = ['phpVersion', 'phpDir', 'phpMemory', 'phpUpload', 'phpSeconds', 'phpChildren'];
const FORM_FIELDS = new Set<string>([
	'sharedPaths',
	'name',
	...SOURCE_FIELDS,
	'rootDir',
	'startMode',
	'startCommand',
	'staticDir',
	'script',
	'args',
	'nodeVersion',
	'nodeVersionWas',
	'runtime',
	...PHP_FIELDS,
	'wpDatabase',
	'wpUser',
	'wpEmail',
	'wpPassword',
	'wpConfirm',
	'instances',
	'execMode',
	'healthPath',
	'healthTimeoutSec',
	'healthStatuses',
	'maxMemoryMb',
	'diskLimit',
	'diskLimitUnit',
	'env',
	'id',
	'seen'
]);

const phpInput = (raw: Record<string, string>): Record<string, unknown> => ({
	version: raw.phpVersion,
	dir: cleanFolder(raw.phpDir ?? ''),
	memory: num(raw.phpMemory),
	upload: num(raw.phpUpload),
	seconds: num(raw.phpSeconds),
	children: num(raw.phpChildren)
});

/** The posted fields; null when there is one the form does not have. */
export async function readRaw(event: RequestEvent): Promise<Record<string, string> | null> {
	const parsed = await parseForm(event.request, z.record(z.string(), z.string().max(65_536)));
	if (!parsed.data || Object.keys(parsed.data).some((k) => !FORM_FIELDS.has(k))) return null;
	return parsed.data;
}

/** What was posted laid over what is saved: a field that is not in the form keeps its value. */
export function overlay(raw: Record<string, string>, base: Partial<AppInput>): unknown {
	const instances = num(raw.instances) ?? base.instances ?? 1;
	const input: Record<string, unknown> = { ...base };
	if (raw.name !== undefined) input.name = raw.name;
	if (raw.rootDir !== undefined) input.rootDir = cleanFolder(raw.rootDir);
	// one way of starting at a time: what belongs to the others is emptied
	if (raw.startMode !== undefined) {
		input.script = raw.startMode === 'script' ? (raw.script ?? '') : '';
		input.startCommand = raw.startMode === 'command' ? (raw.startCommand ?? '') : '';
		input.staticDir = raw.startMode === 'static' ? cleanFolder(raw.staticDir ?? '') || '.' : '';
	}
	if (raw.args !== undefined) input.args = splitArgs(raw.args);
	if (raw.instances !== undefined) input.instances = instances;
	if (raw.execMode !== undefined || raw.instances !== undefined)
		input.execMode = instances > 1 && raw.execMode === 'cluster' ? 'cluster' : 'fork';
	// not touched in the form: the first deploy may have pinned one since the page was opened
	if (raw.nodeVersion !== undefined && raw.nodeVersion !== raw.nodeVersionWas)
		input.nodeVersion = raw.nodeVersion || null;
	if (raw.runtime !== undefined) {
		const php = raw.runtime === 'php';
		input.php = php ? phpInput(raw) : null;
		if (php) Object.assign(input, { script: '', startCommand: '', staticDir: '', args: [] });
		if (php) Object.assign(input, { instances: 1, execMode: 'fork' });
	}
	if (raw.sharedPaths !== undefined) input.sharedPaths = parseSharedPaths(raw.sharedPaths);
	if (raw.env !== undefined) input.env = parseEnv(raw.env).env;
	if (raw.healthPath !== undefined) input.healthPath = raw.healthPath.trim() || null;
	if (raw.healthStatuses !== undefined) input.healthStatuses = raw.healthStatuses;
	if (raw.healthTimeoutSec !== undefined) {
		const s = num(raw.healthTimeoutSec);
		input.healthTimeoutMs = s === undefined ? undefined : s * 1000;
	}
	if (raw.maxMemoryMb !== undefined) {
		const mb = num(raw.maxMemoryMb);
		input.maxMemory = mb === undefined ? null : `${mb}M`;
	}
	if (raw.diskLimit !== undefined)
		input.diskLimitMb = diskLimitMb(raw.diskLimit, raw.diskLimitUnit ?? 'GB');
	return input;
}

export type EnvProblems = { reserved: string[]; badLines: number[] };

/** Lines the editor must refuse: reserved keys (set by the panel) and lines that are no KEY=value. */
export function envProblems(text: string): EnvProblems {
	const { env, badLines } = parseEnv(text);
	return { reserved: Object.keys(env).filter((k) => RESERVED_ENV.has(k)), badLines };
}
