// The compose text of one stack, read when its edit dialog opens (the stack list ships no text).
import type { Replies } from '#lib/api-replies.js';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { stackCompose } from '#lib/server/docker/docker-view.js';
import { getStack, StackError } from '#lib/server/docker/stacks.js';
import { STACK_NAME } from '#lib/docker.js';

export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const name = event.params.name;
	if (!STACK_NAME.test(name)) error(400, { message: 'invalid stack name' });
	try {
		return json({
			compose: await stackCompose(getStack(name))
		} satisfies Replies['docker/stack-compose']);
	} catch (e) {
		if (e instanceof StackError && e.code === 'not_found')
			error(404, { message: 'stack not found' });
		throw e;
	}
};
