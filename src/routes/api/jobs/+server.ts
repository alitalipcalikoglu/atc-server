// The background-job tray: every job the registry still holds (running first, newest after),
// without their lines. Auth comes from the hooks like every other /api route.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listJobs } from '#lib/server/jobs.js';

export const GET: RequestHandler = () => json({ jobs: listJobs() });
