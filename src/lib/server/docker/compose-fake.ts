// What the Docker of the browser tests does with files: Compose stacks and programs run inside a
// container. The files are where the panel wrote them, in the made-up file tree of the test run.
import { fakePsql } from '#lib/server/databases/psql-fake.js';
import { agent } from '#lib/server/agent/client.js';
import type { Handlers } from '#lib/server/agent/checked.js';
import type { DockerContainer, OpParams } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { parseAllDocuments } from 'yaml';

/** What it needs of the engine: the containers and volumes are kept there. */
type Engine = {
	found: (id: string) => DockerContainer;
	up: (project: string, services: string[]) => void;
	down: (project: string, volumes: boolean) => void;
	/** No container of the project runs an old image any more. */
	current: (project: string) => void;
};
type Compose = OpParams<'docker.compose'>;
const OK = { ok: true as const };
const DONE: Partial<Record<Compose['verb'], string>> = {
	up: 'Started',
	restart: 'Started',
	down: 'Removed',
	pull: 'Pulled'
};

/** Of each service, what the panel asks the resolved file for. */
const TOLD = ['image', 'ports', 'network_mode', 'networks'] as const;
type Told = Partial<Record<(typeof TOLD)[number], unknown>>;
async function servicesOf({ dir, file }: Compose): Promise<Record<string, Told>> {
	const { content } = await agent.call('fs.read', { path: `${dir}/${file}`, maxBytes: 256 * 1024 });
	if (/privileged:\s*true/.test(content))
		throw new AgentError('forbidden', 'compose file not allowed: privileged');
	const [doc] = parseAllDocuments(content);
	const read = doc?.toJS() as { services?: Record<string, Told | null> } | null;
	return Object.fromEntries(
		Object.entries(read?.services ?? {}).map(([name, s]) => [
			name,
			Object.fromEntries(TOLD.map((key) => [key, s?.[key]]))
		])
	);
}

/** The lines a key-value store answers the questions of a restore with. */
const ANSWERS: [RegExp, string[]][] = [
	[/\bPING\b/, ['PONG']],
	[
		/\bpersistence\b/,
		[
			'aof_enabled:1',
			'aof_rewrite_in_progress:0',
			'aof_rewrite_scheduled:0',
			'aof_last_bgrewrite_status:ok'
		]
	]
];

export const fileHandlers = (engine: Engine): Handlers => ({
	'docker.compose': async (p, say) => {
		const services = await servicesOf(p);
		if (p.verb === 'config') return { ...OK, output: JSON.stringify({ services }) };
		// (what the services are in is not told: a start is not watched for ten seconds in each test)
		if (p.verb === 'ps') return { ...OK, output: '' };
		if (p.verb === 'down') engine.down(p.project, p.removeVolumes);
		if (p.verb === 'restart') engine.down(p.project, false);
		if (p.verb === 'up' || p.verb === 'restart') engine.up(p.project, Object.keys(services));
		if (p.verb === 'pull' && !p.missing) engine.current(p.project);
		const done = DONE[p.verb];
		if (done)
			for (const s of Object.keys(services))
				say('log', { line: `Container ${p.project}-${s}-1 ${done}` });
		return { ...OK, output: '' };
	},
	// not resolved: the panel goes by the text of the file
	'docker.compose.review': () => ({ resolved: null, dir: '/tmp', raw: [], error: null }),
	'docker.exec': async (params, say) => {
		if (params.raw) return fakePsql(params, say);
		const { id, cmd, stdoutFile, stdinFile } = params;
		const c = engine.found(id);
		if (c.state !== 'running')
			throw new AgentError('conflict', `container ${c.name} is not running`);
		if (stdinFile) await agent.call('fs.stat', { path: stdinFile });
		const asked = cmd.join(' ');
		for (const [question, lines] of ANSWERS)
			if (question.test(asked)) for (const line of lines) say('log', { line });
		if (!stdoutFile) return { ...OK, exitCode: 0, bytes: 0 };
		const content = `fake dump of ${c.name}\n`.padEnd(1234, '-');
		await agent.call('fs.write', {
			path: stdoutFile,
			content,
			encoding: 'utf8',
			mode: 0o600,
			createOnly: false
		});
		return { ...OK, exitCode: 0, bytes: content.length };
	}
});
