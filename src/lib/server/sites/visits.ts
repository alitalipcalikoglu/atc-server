// The access log of a site: what the page asks for and what the agent reads from Caddy's file.
import { z } from 'zod';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { VISIT_FOUND, VISIT_STATUSES, type VisitsView } from '#lib/visits.js';

/** Records on one look; a filter finds older ones. */
const VISITS_SHOWN = 500;

const filterSchema = z.object({
	status: z
		.enum([...VISIT_STATUSES, VISIT_FOUND])
		.optional()
		.catch(undefined),
	q: z.string().trim().min(1).max(200).optional().catch(undefined)
});

/** The visits the URL asks for; anything malformed in it is dropped rather than refused. */
export async function visitsView(
	site: string,
	params: URLSearchParams,
	a: AgentLike = agent
): Promise<VisitsView> {
	const filter = filterSchema.parse({
		status: params.get('status') || undefined,
		q: params.get('q') || undefined
	});
	const { status, q } = filter;
	const read = await a
		.call('caddy.access.read', {
			site,
			q,
			...(status === VISIT_FOUND ? { found: true } : { status }),
			limit: VISITS_SHOWN
		})
		.catch(() => null);
	return {
		filter,
		rows: read ? read.rows.map((r, id) => ({ ...r, id, at: new Date(r.at).toISOString() })) : null,
		cut: read?.cut ?? false,
		full: read?.rows.length === VISITS_SHOWN
	};
}

/** `gone`: Caddy does not write to the file any more, so it goes too. */
export const clearVisits = async (
	site: string,
	gone: boolean,
	a: AgentLike = agent
): Promise<void> => void (await a.call('caddy.access.clear', { site, gone }));
