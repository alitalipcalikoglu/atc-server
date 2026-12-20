// Form-action bodies of the Docker › Stacks tab: compose files are validated by the agent, every
// compose verb runs as a job the dialog follows.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { invalid, startAudited, type Outcome } from '#lib/server/action-kit.js';
import { parseForm } from '#lib/server/forms.js';
import {
	composeServices,
	createStack,
	deleteStack,
	getStack,
	MAX_COMPOSE_BYTES,
	stackJob,
	StackError,
	updateStack
} from '#lib/server/stacks.js';
import { STACK_NAME, STACK_VERBS } from '#lib/docker.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'docker';
const nameField = z.string().trim().regex(STACK_NAME);
const composeField = z.string().min(1).max(MAX_COMPOSE_BYTES);

function stackErrorOutcome(kind: string, e: unknown): Outcome {
	if (e instanceof StackError) {
		if (e.code === 'exists')
			return invalid(kind, m.docker_error_invalid(), { name: m.docker_stack_error_exists() });
		if (e.code === 'not_found') return invalid(kind, m.docker_error_not_found());
		return invalid(kind, m.docker_error_invalid(), {
			compose: m.docker_stack_error_compose({ detail: e.message })
		});
	}
	return invalid(kind, e instanceof Error ? e.message : String(e));
}

/** Writes the file, then `up` runs as a job. */
export async function createStackAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ name: z.string().trim(), compose: composeField }).strict()
	);
	if (!parsed.data)
		return invalid('createStack', m.docker_error_invalid(), {
			compose: m.docker_stack_error_compose_empty()
		});
	const { name, compose } = parsed.data;
	if (!nameField.safeParse(name).success)
		return invalid('createStack', m.docker_error_invalid(), { name: m.docker_stack_error_name() });
	let row;
	try {
		row = await createStack(name, compose);
	} catch (e) {
		return stackErrorOutcome('createStack', e);
	}
	const outcome = startAudited(
		event,
		AREA,
		'stack.create',
		name,
		() => stackJob(row, 'up'),
		m.docker_stack_error_running(),
		{ services: composeServices(compose).length }
	);
	return outcome.ok ? { ...outcome, name } : outcome;
}

/** Rewrites the file after validation, then `up` applies it. */
export async function updateStackAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ name: nameField, compose: composeField }).strict()
	);
	if (!parsed.data)
		return invalid('updateStack', m.docker_error_invalid(), {
			compose: m.docker_stack_error_compose_empty()
		});
	const { name, compose } = parsed.data;
	try {
		const row = getStack(name);
		await updateStack(row, compose);
		const outcome = startAudited(
			event,
			AREA,
			'stack.update',
			name,
			() => stackJob(row, 'up'),
			m.docker_stack_error_running()
		);
		return outcome.ok ? { ...outcome, name } : outcome;
	} catch (e) {
		return stackErrorOutcome('updateStack', e);
	}
}

export async function stackVerbAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				name: nameField,
				verb: z.enum(STACK_VERBS),
				removeVolumes: z.enum(['1']).optional()
			})
			.strict()
	);
	if (!parsed.data) return invalid('stackVerb', m.docker_error_invalid());
	const { name, verb } = parsed.data;
	const removeVolumes = parsed.data.removeVolumes === '1';
	try {
		const row = getStack(name);
		const outcome = startAudited(
			event,
			AREA,
			`stack.${verb}`,
			name,
			() => stackJob(row, verb, removeVolumes),
			m.docker_stack_error_running(),
			removeVolumes ? { removeVolumes } : undefined
		);
		return outcome.ok ? { ...outcome, name, verb } : outcome;
	} catch (e) {
		return stackErrorOutcome('stackVerb', e);
	}
}

export async function deleteStackAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				name: nameField,
				removeVolumes: z.enum(['1']).optional(),
				forget: z.enum(['1']).optional()
			})
			.strict()
	);
	if (!parsed.data) return invalid('deleteStack', m.docker_error_invalid());
	const { name } = parsed.data;
	const removeVolumes = parsed.data.removeVolumes === '1';
	const forget = parsed.data.forget === '1';
	try {
		const row = getStack(name);
		const outcome = startAudited(
			event,
			AREA,
			'stack.delete',
			name,
			() => deleteStack(row, removeVolumes, { forget }),
			m.docker_stack_error_running(),
			{ removeVolumes, forget }
		);
		return outcome.ok ? { ...outcome, name } : outcome;
	} catch (e) {
		return stackErrorOutcome('deleteStack', e);
	}
}
