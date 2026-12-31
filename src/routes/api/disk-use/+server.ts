// What takes the main disk, for the dialog of the home page. Auth comes from the hooks.
import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { diskUse } from '#lib/server/panel/disk-use.js';

export const GET: RequestHandler = async () =>
	json((await diskUse()) satisfies Replies['disk-use']);
