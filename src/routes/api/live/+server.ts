// Server-sent events of what changed (src/lib/server/live.ts): one stream per open panel tab.
import type { RequestHandler } from './$types';
import { subscribeLive } from '#lib/server/live.js';
import { sseResponse } from '#lib/server/sse.js';

export const GET: RequestHandler = ({ request, locals }) =>
	sseResponse(request, ({ send }) => subscribeLive((e) => send(e.type, e), locals.session?.id));
