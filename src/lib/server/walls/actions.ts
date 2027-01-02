// The form "outgoing traffic" of an app or a stack.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import { bool, parseForm } from '#lib/server/platform/forms.js';
import * as m from '#lib/paraglide/messages.js';
import {
	destinationText,
	MAX_DESTINATIONS,
	parseDestination,
	type Destination,
	type WallKind
} from '#lib/shared/walls.js';
import { hasRecord, saveEgress } from './egress.js';

const form = z
	.object({
		id: z.string().min(1).max(100),
		limited: bool,
		allow: z.string().max(40_000).default('')
	})
	.strict();

/** The lines as destinations, each once; the first that is none says which. */
function readLines(text: string): { allow: Destination[] } | { error: string } {
	const lines = text.split(/[\n,]/).flatMap((l) => l.trim() || []);
	if (lines.length > MAX_DESTINATIONS)
		return { error: m.egress_error_many({ max: MAX_DESTINATIONS }) };
	const allow = new Map<string, Destination>();
	for (const line of lines) {
		const d = parseDestination(line);
		if (!d) return { error: m.egress_error_line({ line: line.slice(0, 80) }) };
		allow.set(destinationText(d), d);
	}
	return { allow: [...allow.values()] };
}

export const egressAction =
	(kind: WallKind) =>
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const p = await parseForm(event.request, form);
		if (!p.data) return invalid('egress', m.error_form_invalid(), p.fieldErrors);
		const { id, limited } = p.data;
		if (!hasRecord(kind, id)) return invalid('egress', m.egress_error_gone());
		const read = readLines(p.data.allow);
		if (limited && 'error' in read) return invalid('egress', read.error, { allow: read.error });
		const allow = limited && 'allow' in read ? read.allow : null;
		return guarded(
			event,
			kind === 'app' ? 'apps' : 'docker',
			{ log: 'egress.save', as: 'egress' },
			id,
			() => saveEgress(kind, id, allow),
			{ allow: allow?.map(destinationText) ?? 'all' }
		);
	};
