// What a stack keeps in its own folder besides the panel's files, for the dialog that deletes it.
import type { Replies } from '#lib/api-replies.js';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { getStack, stackData, StackError } from '#lib/server/docker/stacks.js';
import { STACK_NAME } from '#lib/docker.js';

export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const name = event.params.name;
	if (!STACK_NAME.test(name)) error(400, { message: 'invalid stack name' });
	try {
		return json({
			names: await stackData(getStack(name))
		} satisfies Replies['docker/stack-data']);
	} catch (e) {
		if (e instanceof StackError && e.code === 'not_found')
			error(404, { message: 'stack not found' });
		throw e;
	}
};
