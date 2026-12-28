// The file editor: reading a file for it, and the form action that saves.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { errMessage } from '#lib/shared/error-message.js';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { touching } from '#lib/server/host/files.js';
import { invalidateListings } from '#lib/server/host/files-view.js';
import { audit } from '#lib/server/platform/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { config } from '#lib/server/config.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { EDIT_MAX_BYTES, isImageName } from '#lib/files.js';
import { absPath } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import * as m from '#lib/paraglide/messages.js';
import type { RequestEvent } from '@sveltejs/kit';

export type EditState = 'text' | 'binary' | 'image' | 'too_large' | 'encoding';

export type EditFile = {
	path: string;
	socketPath: string;
	agentDown: boolean;
	loadError: string | null;
	state: EditState;
	size: number;
	mtime: string;
	/** The agent's version of the file, '' from an older agent: the save then compares `mtime`. */
	version: string;
	content: string;
};

export async function readForEdit(path: string | null): Promise<EditFile> {
	const parsed = absPath.safeParse(path);
	const base: EditFile = {
		path: parsed.success ? parsed.data : '/',
		socketPath: config.AGENT_SOCKET,
		agentDown: false,
		loadError: parsed.success ? null : m.files_error_invalid(),
		state: 'text',
		size: 0,
		mtime: '',
		version: '',
		content: ''
	};
	if (!parsed.success) return base;
	try {
		const r = await agent.call('fs.read', { path: parsed.data, maxBytes: EDIT_MAX_BYTES });
		base.size = r.size;
		base.mtime = r.mtime;
		base.version = r.version ?? '';
		if (r.binary && isImageName(parsed.data)) base.state = 'image';
		else if (r.truncated) base.state = 'too_large';
		else if (r.binary) base.state = 'binary';
		else if (r.lossy) base.state = 'encoding';
		else base.content = r.content;
	} catch (err) {
		if (err instanceof AgentError) base.loadError = err.message;
		else base.agentDown = true;
	}
	return base;
}

const saveSchema = z
	.object({
		path: absPath,
		content: z.string().max(EDIT_MAX_BYTES * 2),
		expectedMtime: z.string().max(40),
		expectedVersion: z.string().max(80).default(''),
		force: z.enum(['0', '1']).default('0')
	})
	.strict();

export async function saveFileAction(event: RequestEvent) {
	requireSudo(event);
	const parsed = await parseForm(event.request, saveSchema);
	if (!parsed.data)
		return { kind: 'save' as const, ok: false as const, error: m.files_error_invalid() };
	const { path, content, expectedMtime, expectedVersion, force } = parsed.data;
	const expected = expectedVersion ? { expectedVersion } : { expectedMtime };
	const actor = signedIn(event).username;
	try {
		const r = await touching([path], () =>
			agent.call('fs.write', {
				path,
				content,
				encoding: 'utf8',
				createOnly: false,
				...(force === '1' ? {} : expected)
			})
		);
		invalidateListings();
		audit(
			actor,
			'files.write',
			path,
			{ size: r.size, forced: force === '1' },
			event.getClientAddress()
		);
		return {
			kind: 'save' as const,
			ok: true as const,
			size: r.size,
			mtime: r.mtime,
			version: r.version ?? ''
		};
	} catch (err) {
		audit(actor, 'files.write.failed', path, { error: String(err) }, event.getClientAddress());
		if (err instanceof AgentError && err.code === 'conflict') {
			return {
				kind: 'save' as const,
				ok: false as const,
				conflict: true as const,
				error: m.files_edit_conflict()
			};
		}
		return {
			kind: 'save' as const,
			ok: false as const,
			error: errMessage(err)
		};
	}
}
