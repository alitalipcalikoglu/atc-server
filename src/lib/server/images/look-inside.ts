// Reads the folder an image is made of, as the account that fetched it: the names of its files and
// the texts `dockerfile-made.ts` decides by. Nothing of the repository is run.
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Inside } from '#lib/server/apps/dockerfile-made.js';

const MAX_FILE_BYTES = 64 * 1024;
/** A link counts as a file of that name, and is never read. */
export const LOOK_SCRIPT = `
set -eu
find . -maxdepth 4 \\( -name node_modules -o -name .venv -o -name testdata \\) -prune -o \\( -type f -o -type l \\) -print | head -n 20000 | sed 's/^\\.\\//F /'
{ printf '%s\\0' ./requirements.txt ./pyproject.toml ./Pipfile ./Procfile ./runtime.txt ./.python-version ./manage.py ./uv.lock ./poetry.lock ./go.mod
	find . -maxdepth 1 -name '*.go' ! -name '*_test.go' -print0 | head -z -n 60
	find ./cmd -maxdepth 2 -name '*.go' ! -name '*_test.go' -print0 2>/dev/null | head -z -n 100
	find . -maxdepth 3 \\( -path './.*' -o -name node_modules \\) -prune -o -regextype posix-extended -regex '.*/(main|app|server|wsgi|asgi|application|run|api|__init__)\\.py' -print0 | head -z -n 100
} | while IFS= read -r -d '' f; do
	if [ -f "$f" ] && [ ! -L "$f" ]; then
		printf 'C %s %s\\n' "$(printf %s "\${f#./}" | base64 -w0)" "$(head -c ${MAX_FILE_BYTES} "$f" | base64 -w0)"
	fi
done
`.trim();

export function parseLook(out: string): Inside {
	const list = new Set<string>();
	const texts: Record<string, string> = {};
	const plain = (b64: string): string => Buffer.from(b64, 'base64').toString('utf8');
	for (const line of out.split('\n')) {
		if (line.startsWith('F ')) list.add(line.slice(2));
		else if (line.startsWith('C ')) {
			const [name, text = ''] = line.slice(2).split(' ');
			texts[plain(name)] = plain(text);
		}
	}
	return { list, texts };
}

export async function lookInside(
	folder: string,
	user: string,
	agent: AgentLike,
	signal?: AbortSignal
): Promise<Inside> {
	let out = '';
	const step = {
		...{ name: 'look', cmd: 'bash', args: ['-c', LOOK_SCRIPT], cwd: folder },
		...{ timeoutMs: 60_000, okCodes: [0] }
	};
	const r = await agent.call(
		'job.runSteps',
		{
			...{ lockKey: `look:${folder}`, user, cwd: folder, env: {}, path: [], steps: [step] },
			...{ stopOnError: true, output: 'all' }
		},
		{
			timeoutMs: 90_000,
			signal,
			onEvent: (event, data) => {
				const l = data as { stream: string; line: string };
				if (event === 'log' && l.stream === 'out') out += `${l.line}\n`;
			}
		}
	);
	if (!r.ok) throw new Error(`the files of ${folder} could not be listed`);
	return parseLook(out);
}
