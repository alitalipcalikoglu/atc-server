// Server-sent events of what changed (src/lib/server/platform/live.ts): one stream per open panel tab.
import type { RequestHandler } from './$types';
import { subscribeLive } from '#lib/server/platform/live.js';
import { sseResponse } from '#lib/server/platform/sse.js';

export const GET: RequestHandler = ({ request, locals }) =>
	sseResponse(request, ({ send }) => subscribeLive((e) => send(e.type, e), locals.session?.id));
