// The Dockerfile of a repository that has none: a Python or a Go project says enough about itself
// to be built and started. Pure: it gets the file list and the texts of the files that matter
// (`look-inside.ts` reads them), so every rule is a unit test. Rules are general; none knows a
// particular project. What is made here is written into the log of the deploy, where it can be
// copied into the repository and changed.
import * as m from '#lib/paraglide/messages.js';

export type Inside = { list: ReadonlySet<string>; texts: Record<string, string> };
export type MadeFile = { text: string; about: string };

/** The project was recognised, but not how it is started. */
export class NoStartError extends Error {}

/** The account the program runs as; the kept folders are its own from the start. */
const asApp = (folders: readonly string[]): string[] => [
	`RUN useradd --uid 1000 --create-home app && mkdir -p ${['/app', ...folders].join(' ')} && chown -R app:app ${['/app', ...folders].join(' ')}`,
	'USER app'
];
const json = (...words: string[]): string => JSON.stringify(words);

// ---- Python ----------------------------------------------------------------------------------

/** Newest first. A project that names none gets the one most packages have ready builds for. */
const PYTHONS = [14, 13, 12, 11, 10, 9] as const;
const PYTHON = 13;
const PY_MARKS = ['requirements.txt', 'pyproject.toml', 'Pipfile', 'manage.py'] as const;
const ENTRY_NAMES = ['main', 'app', 'server', 'wsgi', 'asgi', 'application', 'run', 'api'];

/** `>=3.10,<3.13`, `==3.11.*`, `~=3.12`, `^3.11`: whether 3.`minor` is within it. */
function allows(range: string, minor: number): boolean {
	return range.split(',').every((part) => {
		const [, op, x, , exact] = /^\s*(\^|~=|~|[<>]=?|[=!]=)?\s*3\.(\d+)(\.(\d+))?/.exec(part) ?? [];
		if (x === undefined) return true;
		const at = Number(x);
		if (op === '>=' || op === '^') return minor >= at;
		if (op === '>') return exact === undefined ? minor > at : minor >= at;
		if (op === '<') return exact === undefined || exact === '0' ? minor < at : minor <= at;
		if (op === '<=') return minor <= at;
		// a single release that is left out (`!=3.9.7`) leaves its line in
		if (op === '!=') return exact !== undefined || minor !== at;
		// `~=3.10` goes up to 4.0, `~=3.10.2` stays with 3.10
		if (op === '~=' && exact === undefined) return minor >= at;
		return minor === at;
	});
}
export function pythonVersion(texts: Record<string, string>): string {
	const pinned =
		/3\.\d+/.exec(texts['.python-version'] ?? '') ?? /3\.\d+/.exec(texts['runtime.txt'] ?? '');
	if (pinned) return pinned[0];
	const project = texts['pyproject.toml'] ?? '';
	const range =
		/^requires-python\s*=\s*["']([^"']+)["']/m.exec(project)?.[1] ??
		/^python\s*=\s*["']([^"']+)["']/m.exec(project)?.[1] ??
		/^python_version\s*=\s*["']([^"']+)["']/m.exec(texts.Pipfile ?? '')?.[1];
	if (!range || allows(range, PYTHON)) return `3.${PYTHON}`;
	return `3.${PYTHONS.find((v) => allows(range, v)) ?? PYTHON}`;
}

const cleanLines = (text: string): string[] =>
	text
		.split('\n')
		.map((l) => l.replace(/(^|\s)#.*$/, '').trim())
		.filter(Boolean);
/** Nothing in it points at another file of the project, so it can be installed before the rest is there. */
const standsAlone = (requirements: string): boolean =>
	cleanLines(requirements).every((l) => /^[A-Za-z0-9]/.test(l) && !/@\s*file:|^\S*\//.test(l));

/** Its tools stay out of the packages of the app. */
const tool = (name: string): string =>
	`RUN python -m venv /opt/tools && /opt/tools/bin/pip install ${name}`;

/** How the packages get into /opt/venv, with the tool the project uses. */
function pythonPackages({ list, texts }: Inside): string[] {
	const project = texts['pyproject.toml'] ?? '';
	if (list.has('uv.lock'))
		return [
			tool('uv'),
			'COPY . .',
			'RUN UV_PROJECT_ENVIRONMENT=/opt/venv /opt/tools/bin/uv sync --no-cache --frozen --no-dev'
		];
	if (
		list.has('poetry.lock') ||
		(/^\[tool\.poetry\]/m.test(project) && !/^\[project\]/m.test(project))
	)
		return [
			tool('poetry'),
			'COPY . .',
			'RUN /opt/tools/bin/poetry install --only main --no-root --no-interaction --no-cache'
		];
	const requirements = texts['requirements.txt'];
	if (requirements !== undefined)
		return standsAlone(requirements)
			? ['COPY requirements.txt ./', 'RUN pip install -r requirements.txt', 'COPY . .']
			: ['COPY . .', 'RUN pip install -r requirements.txt'];
	if (list.has('Pipfile.lock'))
		return [
			tool('pipenv'),
			'COPY . .',
			'RUN /opt/tools/bin/pipenv requirements > /tmp/requirements.txt && pip install -r /tmp/requirements.txt'
		];
	if (/^\[project\]/m.test(project))
		return [
			tool('uv'),
			'COPY . .',
			'RUN /opt/tools/bin/uv pip install --no-cache -r pyproject.toml'
		];
	// without a lock: what the Pipfile allows today
	if (list.has('Pipfile'))
		return [
			tool('pipenv'),
			'COPY . .',
			'RUN /opt/tools/bin/pipenv lock && /opt/tools/bin/pipenv requirements > /tmp/requirements.txt && pip install -r /tmp/requirements.txt'
		];
	return ['COPY . .'];
}

type Start = { command: string; needs?: string; about: string; build?: string };
const moduleOf = (path: string): string =>
	path
		.replace(/(\/__init__)?\.py$/, '')
		.replace(/^src\//, '')
		.replaceAll('/', '.');
const GUNICORN = "gunicorn --bind 0.0.0.0:$PORT --threads 8 --forwarded-allow-ips '*'";
const UVICORN = "uvicorn --host 0.0.0.0 --port $PORT --proxy-headers --forwarded-allow-ips '*'";
const APP = /^(\w+)\s*(?::[^=\n]+)?=\s*(?:\w+\.)?(FastAPI|Starlette|Litestar|Quart|Flask)\(/m;

function djangoStart({ list, texts }: Inside): Start | null {
	const manage = texts['manage.py'];
	if (manage === undefined) return null;
	const named = /DJANGO_SETTINGS_MODULE["'],\s*["']([\w.]+?)\.settings/.exec(manage)?.[1];
	const wsgi = named && `${named.replaceAll('.', '/')}/wsgi.py`;
	const found = wsgi && list.has(wsgi) ? wsgi : [...list].find((p) => /^[^/]+\/wsgi\.py$/.test(p));
	if (!found) return null;
	const app = `${moduleOf(found)}:application`;
	return {
		// the tables have to be there before the first request
		command: `python manage.py migrate --noinput && exec ${GUNICORN} ${app}`,
		needs: 'gunicorn',
		about: `Django, ${app}`,
		// it needs settings that only the running app has in some projects
		build: 'RUN python manage.py collectstatic --noinput || echo "collectstatic did not run"'
	};
}

/** Files that can hold the app: the usual names first, those at the top before those in folders. */
const pythonEntries = ({ texts }: Inside): string[] => {
	const rank = (p: string): number => {
		const parts = p.split('/');
		const name = parts.at(-1)!.replace(/\.py$/, '');
		const known = name === '__init__' ? ENTRY_NAMES.length : ENTRY_NAMES.indexOf(name);
		return known < 0 ? Infinity : (parts.length - 1) * 100 + known;
	};
	return Object.keys(texts)
		.filter((p) => p.endsWith('.py') && rank(p) !== Infinity)
		.sort((a, b) => rank(a) - rank(b));
};

function pythonStart(inside: Inside): Start | null {
	const { texts } = inside;
	const line = (kind: string): string | undefined =>
		new RegExp(`^${kind}:\\s*(\\S.*)$`, 'm').exec(texts.Procfile ?? '')?.[1].trim();
	const web = line('web');
	if (web) {
		const release = line('release');
		return { command: release ? `${release} && ${web}` : web, about: 'Procfile' };
	}
	const django = djangoStart(inside);
	if (django) return django;
	const entries = pythonEntries(inside);
	const streamlit = entries.find((p) => /^\s*(import|from) streamlit\b/m.test(texts[p]));
	if (streamlit)
		return {
			command: `exec streamlit run ${streamlit} --server.port $PORT --server.address 0.0.0.0 --server.headless true`,
			about: `Streamlit, ${streamlit}`
		};
	for (const path of entries) {
		const [, name, kind] = APP.exec(texts[path]) ?? [];
		if (!name) continue;
		const app = `${moduleOf(path)}:${name}`;
		return kind === 'Flask'
			? { command: `exec ${GUNICORN} ${app}`, needs: 'gunicorn', about: `Flask, ${app}` }
			: { command: `exec ${UVICORN} ${app}`, needs: 'uvicorn', about: `${kind}, ${app}` };
	}
	const factory = entries.find(
		(p) => /^def create_app\(/m.test(texts[p]) && /\bFlask\(/.test(texts[p])
	);
	if (factory) {
		const app = `${moduleOf(factory)}:create_app()`;
		return { command: `exec ${GUNICORN} '${app}'`, needs: 'gunicorn', about: `Flask, ${app}` };
	}
	const plain = entries.find((p) => !p.includes('/') && !/^(wsgi|asgi)\.py$/.test(p));
	return plain ? { command: `exec python ${plain}`, about: `python ${plain}` } : null;
}

function pythonFile(inside: Inside, folders: readonly string[]): MadeFile {
	const start = pythonStart(inside);
	if (!start) throw new NoStartError(m.images_error_start_python());
	const { texts } = inside;
	const version = pythonVersion(texts);
	const paths = [...inside.list].some((p) => p.startsWith('src/') && p.endsWith('.py'))
		? '/app:/app/src'
		: '/app';
	return {
		about: `Python ${version} (${start.about})`,
		text: [
			// the whole image, not the slim one: packages without a ready build are compiled here
			`FROM python:${version}`,
			`ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=${paths} PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1`,
			'RUN python -m venv /opt/venv',
			'ENV VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH',
			'WORKDIR /app',
			...pythonPackages(inside),
			// asked of what was installed: a project can name it in a group that is left out here
			...(start.needs
				? [
						`RUN command -v ${start.needs} || { python -m ensurepip && python -m pip install ${start.needs}; }`
					]
				: []),
			...(start.build ? [start.build] : []),
			...asApp(folders),
			`CMD ${json('sh', '-c', start.command)}`,
			''
		].join('\n')
	};
}

// ---- Go ---------------------------------------------------------------------------------------

const isMain = (text: string): boolean =>
	/^package main\b/m.test(text) && /^func main\(\)/m.test(text);
/** The folder of the program: the top one, else the one in `cmd/`, by its name when there are more. */
export function goProgram({ texts }: Inside): string | null {
	const mains = new Set(
		Object.entries(texts)
			.filter(([p, text]) => p.endsWith('.go') && isMain(text))
			.map(([p]) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''))
	);
	if (mains.has('')) return '.';
	const cmds = [...mains].filter((p) => p === 'cmd' || p.startsWith('cmd/')).sort();
	const module = /^module\s+(\S+)/m.exec(texts['go.mod'] ?? '')?.[1] ?? '';
	const own = module
		.replace(/\/v\d+$/, '')
		.split('/')
		.at(-1);
	const named = [own, 'server', 'web', 'api', 'app'].map((n) => `cmd/${n}`);
	const pick =
		cmds.length === 1
			? cmds[0]
			: (named.find((n) => cmds.includes(n)) ?? (cmds.includes('cmd') ? 'cmd' : null));
	return pick === null ? null : `./${pick}`;
}

function goFile(inside: Inside, folders: readonly string[]): MadeFile {
	const program = goProgram(inside);
	if (!program) throw new NoStartError(m.images_error_start_go());
	const { list, texts } = inside;
	// a module that lies beside this one is not there yet when only go.mod is
	const alone = !/=>\s*\.{0,2}\//.test(texts['go.mod'] ?? '') && !list.has('vendor/modules.txt');
	return {
		about: `Go (${program})`,
		text: [
			'FROM golang:1-trixie AS build',
			'WORKDIR /src',
			...(alone ? ['COPY go.mod go.sum* ./', 'RUN go mod download'] : []),
			'COPY . .',
			`RUN go build -trimpath -ldflags="-s -w" -o /out/app ${program}`,
			// the same system as the one it was built on: a program with C parts looks for its libraries
			'FROM debian:trixie-slim',
			'COPY --from=build /etc/ssl/certs /etc/ssl/certs',
			'COPY --from=build /usr/local/go/lib/time/zoneinfo.zip /usr/local/lib/zoneinfo.zip',
			'ENV ZONEINFO=/usr/local/lib/zoneinfo.zip',
			'COPY --from=build /out/app /usr/local/bin/app',
			'WORKDIR /app',
			// templates and pages beside the program
			'COPY . .',
			...asApp(folders),
			`CMD ${json('app')}`,
			''
		].join('\n')
	};
}

/** What the project is written in, by the files at its top; null when it is neither. */
export function languageOf(list: ReadonlySet<string>): 'python' | 'go' | null {
	if (list.has('go.mod')) return 'go';
	return PY_MARKS.some((f) => list.has(f)) ? 'python' : null;
}

/** Null: neither a Python nor a Go project. `folders`: the kept ones, paths in the container. */
export function makeDockerfile(inside: Inside, folders: readonly string[]): MadeFile | null {
	const language = languageOf(inside.list);
	if (language === null) return null;
	return language === 'go' ? goFile(inside, folders) : pythonFile(inside, folders);
}
