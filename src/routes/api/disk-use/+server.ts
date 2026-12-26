// What takes the main disk, for the dialog of the home page. Auth comes from the hooks.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { diskUse } from '#lib/server/host/disk-use.js';

export const GET: RequestHandler = async () => json(await diskUse());
