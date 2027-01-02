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
	MAX_NEAR,
	parseDestination,
	type Destination,
	type WallKind
} from '#lib/shared/walls.js';
import { destinationLines, hasRecord, reachItems, saveLimit } from './limits.js';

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
			() => saveLimit(kind, id, 'egress', allow && destinationLines(allow)),
			{ allow: allow ? destinationLines(allow) : 'all' }
		);
	};

const reachForm = z
	.object({
		id: z.string().min(1).max(100),
		limited: bool,
		given: z.string().max(40_000).default(''),
		ports: z.string().max(1000).default('')
	})
	.strict();

export const reachAction =
	(kind: WallKind) =>
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const p = await parseForm(event.request, reachForm);
		if (!p.data) return invalid('reach', m.error_form_invalid(), p.fieldErrors);
		const { id, limited } = p.data;
		if (!hasRecord(kind, id)) return invalid('reach', m.egress_error_gone());
		const ports = p.data.ports.split(/[\s,]+/).filter(Boolean);
		const wrong = ports.find((x) => !/^\d{1,5}$/.test(x) || Number(x) < 1 || Number(x) > 65_535);
		if (limited && wrong !== undefined) {
			const said = m.reach_error_port({ port: wrong.slice(0, 20) });
			return invalid('reach', said, { ports: said });
		}
		const picked = reachItems(JSON.stringify(p.data.given.split(',')));
		const items = [...new Set([...picked, ...ports.map((x) => `port:${Number(x)}`)])];
		if (items.length > MAX_NEAR) return invalid('reach', m.egress_error_many({ max: MAX_NEAR }));
		return guarded(
			event,
			kind === 'app' ? 'apps' : 'docker',
			{ log: 'reach.save', as: 'reach' },
			id,
			() => saveLimit(kind, id, 'reach', limited ? items : null),
			{ given: limited ? items : 'all' }
		);
	};
