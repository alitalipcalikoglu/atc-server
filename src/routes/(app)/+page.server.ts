import { existsSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { config } from '#lib/server/config.js';
import { isMigrated } from '#lib/server/db/index.js';
import { parseForm } from '#lib/server/forms.js';
import { THEME_COOKIE } from '#lib/server/theme.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const fsStat = await statfs('/');
	const total = fsStat.blocks * fsStat.bsize;
	const free = fsStat.bavail * fsStat.bsize;
	return {
		uptimeSeconds: Math.floor(os.uptime()),
		load1: os.loadavg()[0] ?? 0,
		cores: os.availableParallelism(),
		disk: { total, free, usedPercent: total > 0 ? Math.round(((total - free) / total) * 100) : 0 },
		install: {
			dbMigrated: isMigrated(),
			agentSocket: existsSync(config.AGENT_SOCKET),
			agentSocketPath: config.AGENT_SOCKET
		}
	};
};

const themeSchema = z
	.object({
		theme: z.enum(['light', 'dark']),
		redirect: z
			.string()
			.max(2048)
			.regex(/^\/(?!\/)/)
			.default('/')
	})
	.strict();

export const actions: Actions = {
	theme: async ({ request, cookies }) => {
		const parsed = await parseForm(request, themeSchema);
		if (!parsed.data) return fail(400, { fieldErrors: parsed.fieldErrors });
		cookies.set(THEME_COOKIE, parsed.data.theme, {
			path: '/',
			httpOnly: false,
			sameSite: 'lax',
			secure: config.SESSION_SECURE,
			maxAge: 60 * 60 * 24 * 365
		});
		redirect(303, parsed.data.redirect);
	}
};
