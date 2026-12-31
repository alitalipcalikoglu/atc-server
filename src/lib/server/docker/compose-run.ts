// The one place `docker compose` is asked for through the agent: how long it may take, and what it
// says on the way. What a failure means stays with the caller.
import type { AgentLike } from '#lib/server/agent/client.js';
import type { OpParams, OpResult } from '#lib/shared/agent/ops.js';

export const STACK_FILE = 'compose.yaml';
/**
 * How long the panel waits for a word from a Compose command. The agent ends one that wrote nothing
 * for a quarter of an hour and says so; this is for an agent that does not answer at all. A limit
 * on the whole would end a large image that is still coming.
 */
export const STACK_IDLE_MS = 16 * 60_000;
const READ_MS = 60_000;
/** What was given; a value left undefined is no word to the agent. */
const params = <V extends Params['verb']>(
	stack: ComposeStack & { verb: V } & Partial<Params>
): Params => ({
	project: stack.project,
	dir: stack.dir,
	file: stack.file ?? STACK_FILE,
	verb: stack.verb,
	removeVolumes: stack.removeVolumes ?? false,
	...(stack.missing === undefined ? {} : { missing: stack.missing }),
	...(stack.envFile === undefined ? {} : { envFile: stack.envFile })
});

type Params = OpParams<'docker.compose'>;
export type ComposeStack = Pick<Params, 'project' | 'dir'> & Partial<Pick<Params, 'file'>>;
type Changing = Exclude<Params['verb'], 'ps' | 'config'>;

/** The agent streams compose output as `{ line }` events; anything else is shown as text. */
const lineOf = (data: unknown): string =>
	typeof data === 'object' && data !== null && 'line' in data ? String(data.line) : String(data);

/** Runs a verb that touches containers, volumes or images; `emit` gets its lines. */
export async function composeRun(
	via: AgentLike,
	stack: ComposeStack & { verb: Changing } & Partial<
			Pick<Params, 'removeVolumes' | 'missing' | 'envFile'>
		>,
	{ emit, signal }: { emit?: (line: string) => void; signal?: AbortSignal } = {}
): Promise<void> {
	await via.call('docker.compose', params(stack), {
		idleMs: STACK_IDLE_MS,
		...(signal ? { signal } : {}),
		...(emit ? { onEvent: (_event: string, data: unknown) => emit(lineOf(data)) } : {})
	});
}

const read = (
	via: AgentLike,
	stack: ComposeStack & Pick<Params, 'verb' | 'envFile'>,
	timeoutMs = READ_MS
): Promise<OpResult<'docker.compose'>> => via.call('docker.compose', params(stack), { timeoutMs });

/** The file as compose resolves it, in JSON; the agent refuses root-equivalent settings in it. */
export const composeConfig = async (
	via: AgentLike,
	stack: ComposeStack & Pick<Params, 'envFile'>,
	timeoutMs?: number
): Promise<string> => (await read(via, { ...stack, verb: 'config' }, timeoutMs)).output;

/** The containers of the stack and how they are; undefined: only from a test's stand-in. */
export const composeServices = async (
	via: AgentLike,
	stack: ComposeStack
): Promise<OpResult<'docker.compose'>['services']> =>
	(await read(via, { ...stack, verb: 'ps' })).services;
