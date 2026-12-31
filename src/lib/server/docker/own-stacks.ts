// The stacks the panel writes itself: they are managed on their own page and nowhere else.
import * as m from '#lib/paraglide/messages.js';
import { DEPOT_STACK } from '#lib/shared/depot-stack.js';
import { MAIL_STACK } from '#lib/shared/mail-stack.js';

const OWN: Record<string, () => string> = {
	[MAIL_STACK]: m.docker_stack_error_mail,
	[DEPOT_STACK]: m.docker_stack_error_depot
};
/** Why a stack of this name is not for the Docker page; null for every other name. */
export const ownStack = (name: string): string | null =>
	Object.hasOwn(OWN, name) ? OWN[name]() : null;
