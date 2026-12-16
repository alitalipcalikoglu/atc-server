import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { invalidateListings } from '#lib/server/files-view.js';
import { audit } from '#lib/server/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { config } from '#lib/server/config.js';
import { parseForm } from '#lib/server/forms.js';
import { BACK_RE, EDIT_MAX_BYTES, isImageName } from '#lib/files.js';
import { absPath } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';

export type EditState = 'text' | 'binary' | 'image' | 'too_large';

export const load: PageServerLoad = async (event) => {
	requireSudo(event);
	const parsed = absPath.safeParse(event.url.searchParams.get('path'));
	const backParam = event.url.searchParams.get('back') ?? '';
	const base = {
		path: parsed.success ? parsed.data : '/',
		/** The listing that opened the editor, when it was not the Files page. */
		back: BACK_RE.test(backParam) ? backParam : null,
		socketPath: config.AGENT_SOCKET,
		agentDown: false,
		loadError: (parsed.success ? null : m.files_error_invalid()) as string | null,
		state: 'text' as EditState,
		size: 0,
		mtime: '',
		content: ''
	};
	if (!parsed.success) return base;
	try {
		const r = await agent.call('fs.read', { path: parsed.data, maxBytes: EDIT_MAX_BYTES });
		base.size = r.size;
		base.mtime = r.mtime;
		if (r.binary && isImageName(parsed.data)) base.state = 'image';
		else if (r.truncated) base.state = 'too_large';
		else if (r.binary) base.state = 'binary';
		else base.content = r.content;
	} catch (err) {
		if (err instanceof AgentError) base.loadError = err.message;
		else base.agentDown = true;
	}
	return base;
};

const saveSchema = z
	.object({
		path: absPath,
		content: z.string().max(EDIT_MAX_BYTES * 2),
		expectedMtime: z.string().max(40),
		force: z.enum(['0', '1']).default('0')
	})
	.strict();

export const actions: Actions = {
	save: async (event) => {
		requireSudo(event);
		const parsed = await parseForm(event.request, saveSchema);
		if (!parsed.data)
			return { kind: 'save' as const, ok: false as const, error: m.files_error_invalid() };
		const { path, content, expectedMtime, force } = parsed.data;
		const actor = event.locals.user!.username;
		try {
			const r = await agent.call('fs.write', {
				path,
				content,
				encoding: 'utf8',
				createOnly: false,
				...(force === '1' ? {} : { expectedMtime })
			});
			invalidateListings();
			audit(
				actor,
				'files.write',
				path,
				{ size: r.size, forced: force === '1' },
				event.getClientAddress()
			);
			return { kind: 'save' as const, ok: true as const, size: r.size, mtime: r.mtime };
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
				error: err instanceof Error ? err.message : String(err)
			};
		}
	}
};
