import { z } from 'zod';
import { audit } from '#lib/server/audit.js';
import { parseForm } from '#lib/server/forms.js';
import { setSetting } from '#lib/server/settings.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions } from './$types';

const NAME_MAX = 40;

export const actions: Actions = {
	saveName: async ({ request, getClientAddress }) => {
		const schema = z
			.object({
				appName: z
					.string()
					.trim()
					.min(1, m.error_required())
					.max(NAME_MAX, m.error_max_length({ max: NAME_MAX }))
			})
			.strict();
		const parsed = await parseForm(request, schema);
		// Plain 200 data (not fail(400)) keeps the browser console free of failed-request errors.
		if (!parsed.data) return { fieldErrors: parsed.fieldErrors, values: parsed.values };
		setSetting('app_name', parsed.data.appName);
		audit(
			'admin',
			'settings.app_name.update',
			'app_name',
			{ value: parsed.data.appName },
			getClientAddress()
		);
		return { saved: true as const, values: { appName: parsed.data.appName } };
	}
};
