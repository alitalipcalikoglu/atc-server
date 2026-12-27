import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { setReadableCookie } from '#lib/server/auth/cookies.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { THEME_COOKIE } from '#lib/server/panel/theme.js';
import { safeNext } from '#lib/server/platform/routes.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = () => redirect(303, '/');

const themeSchema = z
	.object({
		theme: z.enum(['light', 'dark']),
		redirect: z.string().max(2048).default('/')
	})
	.strict();

// Public (it also serves the sign-in pages), so it lives outside the protected layout group.
export const actions: Actions = {
	default: async ({ request, cookies }) => {
		const parsed = await parseForm(request, themeSchema);
		if (!parsed.data) return { fieldErrors: parsed.fieldErrors };
		setReadableCookie(cookies, THEME_COOKIE, parsed.data.theme, 60 * 60 * 24 * 365);
		// a page of the panel, whatever was sent (before: a tab after the slash led to another site)
		redirect(303, safeNext(parsed.data.redirect));
	}
};
