// Form-action bodies of the Docker › Stacks tab: compose files are validated by the agent, every
// compose verb runs as a job the dialog follows.
import { STACK_JOB, stackWork } from '#lib/server/docker/stack-turn.js';
import { errMessage } from '#lib/shared/error-message.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import {
	composeServices,
	createStack,
	deleteStack,
	dropStack,
	getStack,
	isBuilt,
	MAX_COMPOSE_BYTES,
	stackJob,
	StackError,
	updateStack
} from '#lib/server/docker/stacks.js';
import { ownStack } from '#lib/server/docker/own-stacks.js';
import { STACK_NAME, STACK_VERBS } from '#lib/docker.js';
import { getInstall, removeInstall } from '#lib/server/store/store.js';
import { needHeavyPlace } from '#lib/server/platform/heavy-jobs.js';
import { JobConflictError } from '#lib/server/platform/jobs.js';
import { BusyError } from '#lib/server/platform/busy.js';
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
	if (e instanceof JobConflictError) return invalid(kind, m.docker_stack_error_running());
	if (e instanceof BusyError) return invalid(kind, e.message);
	return invalid(kind, errMessage(e));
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
	const own = ownStack(name);
	if (own) return invalid('createStack', m.docker_error_invalid(), { name: own });
	let row;
	try {
		// before anything is written: a job that cannot start would leave a stack that never ran
		needHeavyPlace(`${STACK_JOB}:${name}`);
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
	// the job did not start: the stack that was made for it is taken back
	if (!outcome.ok) await dropStack(row);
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
	const own = ownStack(name);
	if (own) return invalid('updateStack', own);
	if (stackWork(name)) return invalid('updateStack', m.docker_stack_error_running());
	if (isBuilt(name)) return invalid('updateStack', m.images_error_own_file());
	try {
		const row = getStack(name);
		// before the file is written: with the line full the page said it failed, and the new file was
		// in place all the same for the next start
		needHeavyPlace(`${STACK_JOB}:${name}`);
		await updateStack(row, compose, undefined, undefined, () => {
			const begun = stackWork(name);
			if (begun) throw new JobConflictError(begun.kind, begun.id);
		});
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
	// an install or update of the store that is at work on this stack: a second hand on it made
	// the update fail after it had written its file, and its way back with it
	const own = ownStack(name);
	if (own) return invalid('stackVerb', own);
	if (stackWork(name)) return invalid('stackVerb', m.docker_stack_error_running());
	try {
		const row = getStack(name);
		const outcome = startAudited(
			event,
			AREA,
			`stack.${verb}`,
			name,
			() => stackJob(row, verb, { removeVolumes }),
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
	const own = ownStack(name);
	if (own) return invalid('deleteStack', own);
	if (stackWork(name)) return invalid('deleteStack', m.docker_stack_error_running());
	try {
		const row = getStack(name);
		// an app of the store: its site and its record go with it, and its answers stay with its data
		const install = getInstall(name);
		const outcome = startAudited(
			event,
			AREA,
			'stack.delete',
			name,
			() =>
				install
					? removeInstall(install, removeVolumes, undefined, { forget })
					: deleteStack(row, removeVolumes, { forget }),
			m.docker_stack_error_running(),
			{ removeVolumes, forget }
		);
		return outcome.ok ? { ...outcome, name } : outcome;
	} catch (e) {
		return stackErrorOutcome('deleteStack', e);
	}
}
