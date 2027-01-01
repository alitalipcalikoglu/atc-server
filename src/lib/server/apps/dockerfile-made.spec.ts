import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { goProgram, makeDockerfile, NoStartError, pythonVersion } from './dockerfile-made.js';
import { LOOK_SCRIPT, parseLook } from '#lib/server/images/look-inside.js';

/** A project of these files; all of them are read. */
const project = (texts: Record<string, string>, more: string[] = []) => ({
	list: new Set([...Object.keys(texts), ...more]),
	texts
});
const made = (texts: Record<string, string>, folders: string[] = [], more: string[] = []) =>
	makeDockerfile(project(texts, more), folders)!;
/** What the container runs. */
const command = (text: string) => (JSON.parse(/^CMD (.*)$/m.exec(text)![1]) as string[]).at(-1);
const MAIN = 'package main\n\nfunc main() {}\n';

describe('the version of Python', () => {
	it.each([
		[{ '.python-version': '3.12.4\n' }, '3.12'],
		[{ 'runtime.txt': 'python-3.11.9' }, '3.11'],
		[{ 'pyproject.toml': '[project]\nrequires-python = ">=3.10"' }, '3.13'],
		[{ 'pyproject.toml': '[project]\nrequires-python = ">=3.10,<3.13"' }, '3.12'],
		[{ 'pyproject.toml': '[project]\nrequires-python = ">=3.14"' }, '3.14'],
		[{ 'pyproject.toml': '[project]\nrequires-python = "==3.11.*"' }, '3.11'],
		[{ 'pyproject.toml': '[project]\nrequires-python = "~=3.10"' }, '3.13'],
		[{ 'pyproject.toml': '[project]\nrequires-python = ">=3.9,!=3.13.0"' }, '3.13'],
		[{ 'pyproject.toml': '[tool.poetry.dependencies]\npython = "^3.11"' }, '3.13'],
		[{ Pipfile: '[requires]\npython_version = "3.10"' }, '3.10'],
		[{}, '3.13']
	])('%j → %s', (texts, version) => expect(pythonVersion(texts)).toBe(version));
});

describe('a Python project', () => {
	it('starts FastAPI with a server that knows it, installed when the project names none', () => {
		const f = made({
			'requirements.txt': 'fastapi==0.115 # web\n',
			'app/main.py': 'from fastapi import FastAPI\n\napp: FastAPI = FastAPI(title="x")\n'
		});
		expect(f.about).toBe('Python 3.13 (FastAPI, app.main:app)');
		expect(command(f.text)).toMatch(
			/^exec uvicorn --host 0\.0\.0\.0 --port \$PORT .* app\.main:app$/
		);
		expect(f.text).toContain('pip install uvicorn');
		// installed before the rest is there: a change of the code does not install them again
		expect(f.text.indexOf('-r requirements.txt')).toBeLessThan(f.text.indexOf('COPY . .'));
		const named = made({
			'requirements.txt': 'fastapi\nuvicorn[standard]>=0.30\n',
			'main.py': 'api = fastapi.FastAPI()\n'
		});
		expect(command(named.text)).toContain(' main:api');
	});
	it('starts Flask, also one that is made by a function', () => {
		const f = made({ 'requirements.txt': 'flask', 'wsgi.py': 'app = Flask(__name__)' });
		expect(command(f.text)).toMatch(/^exec gunicorn --bind 0\.0\.0\.0:\$PORT .* wsgi:app$/);
		const factory = made({
			'requirements.txt': '-r base.txt',
			'src/shop/__init__.py': 'def create_app():\n    app = Flask(__name__)\n    return app\n'
		});
		expect(command(factory.text)).toContain("'shop:create_app()'");
		expect(factory.text).toContain('PYTHONPATH=/app:/app/src');
		// it reads another file of the project
		expect(factory.text.indexOf('COPY . .')).toBeLessThan(
			factory.text.indexOf('-r requirements.txt')
		);
	});
	it('starts Django after its tables are there', () => {
		const f = made(
			{
				'manage.py': "os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'config.settings.local')",
				'requirements.txt': 'django\ngunicorn\n'
			},
			[],
			['other/wsgi.py', 'config/wsgi.py']
		);
		expect(command(f.text)).toMatch(
			/^python manage\.py migrate --noinput && exec gunicorn .* config\.wsgi:application$/
		);
		expect(f.text).toContain('collectstatic');
	});
	it('does what a Procfile says before anything it finds', () => {
		const f = made({
			Procfile: 'release: python seed.py\nworker: x\nweb: gunicorn shop:app\n',
			'requirements.txt': 'flask',
			'app.py': 'app = Flask(__name__)'
		});
		expect(command(f.text)).toBe('python seed.py && gunicorn shop:app');
	});
	it('installs with the tool of the project', () => {
		const main = { 'main.py': 'print(1)' };
		const has = (texts: Record<string, string>) => made({ ...main, ...texts }).text;
		expect(has({ 'pyproject.toml': '[project]', 'uv.lock': '' })).toContain('uv sync');
		expect(has({ 'pyproject.toml': '[tool.poetry]' })).toContain('poetry install --only main');
		expect(has({ Pipfile: '', 'Pipfile.lock': '' })).toContain('pipenv requirements');
		expect(has({ 'pyproject.toml': '[project]\nname = "x"' })).toContain('-r pyproject.toml');
		expect(command(has({ 'requirements.txt': '' }))).toBe('exec python main.py');
	});
	// regression: a name anywhere in the files counted as installed, also in a group the installation
	// leaves out, and a Pipfile without its lock installed nothing: the container ended at its start
	it.each([
		[
			'gunicorn',
			{ 'pyproject.toml': '[project]\n[project.optional-dependencies]\nprod = ["gunicorn"]' }
		],
		[
			'uvicorn',
			{ 'pyproject.toml': '[dependency-groups]\ndev = ["uvicorn"]', 'uv.lock': 'uvicorn' }
		],
		[
			'uvicorn',
			{ 'pyproject.toml': '[tool.poetry]', 'poetry.lock': 'all = ["uvicorn[standard]"]' }
		],
		['gunicorn', { Pipfile: '[packages]\nflask = "*"' }]
	])('asks the image whether %s is there', (server, files) => {
		const app = server === 'gunicorn' ? 'app = Flask(__name__)' : 'app = FastAPI()';
		const { text } = made({ ...files, 'main.py': app });
		expect(text).toContain(`RUN command -v ${server} || {`);
		if ('Pipfile' in files) expect(text).toContain('pipenv lock && ');
	});
	it('says so when it does not know how to start it', () => {
		expect(() => made({ 'requirements.txt': 'requests' })).toThrow(NoStartError);
	});
	it('gives the kept folders to the account the program runs as', () => {
		const { text } = made({ 'requirements.txt': '', 'main.py': '' }, ['/data', '/app/uploads']);
		expect(text).toContain('chown -R app:app /app /data /app/uploads\nUSER app');
	});
});

describe('a Go project', () => {
	const mod = 'module github.com/acme/shop/v2\n\ngo 1.24\n';
	it('finds the program', () => {
		const at = (...paths: string[]) =>
			goProgram(project({ 'go.mod': mod, ...Object.fromEntries(paths.map((p) => [p, MAIN])) }));
		expect(at('serve.go', 'cmd/tool/main.go')).toBe('.');
		expect(at('cmd/tool/main.go')).toBe('./cmd/tool');
		expect(at('cmd/tool/main.go', 'cmd/shop/main.go')).toBe('./cmd/shop');
		expect(at('cmd/tool/main.go', 'cmd/server/main.go')).toBe('./cmd/server');
		expect(at('cmd/a/main.go', 'cmd/b/main.go')).toBeNull();
		expect(() => made({ 'go.mod': mod, 'lib.go': 'package shop' })).toThrow(NoStartError);
	});
	it('fetches the modules first, unless one of them lies in the project', () => {
		const plain = made({ 'go.mod': mod, 'main.go': MAIN });
		expect(plain.text).toContain('RUN go mod download');
		expect(plain.text).toContain('-o /out/app .');
		const beside = made({ 'go.mod': `${mod}\nreplace x => ./x\n`, 'main.go': MAIN });
		expect(beside.text).not.toContain('go mod download');
	});
});

it('makes nothing for a project of another kind', () => {
	expect(makeDockerfile(project({ 'package.json': '{}' }), [])).toBeNull();
});

describe('reading the folder', () => {
	it('lists what is there and reads no link', () => {
		const dir = tempDir('atc-look-');
		const put = (path: string, text: string) => {
			mkdirSync(dirname(join(dir, path)), { recursive: true });
			writeFileSync(join(dir, path), text);
		};
		put('requirements.txt', 'flask\n');
		put('my shop/app.py', 'ğ = 1');
		put('cmd/x/main.go', MAIN);
		put('main_test.go', MAIN);
		put('node_modules/a/app.py', '');
		put('.git/app.py', '');
		symlinkSync('/etc/hostname', join(dir, 'pyproject.toml'));
		symlinkSync('/etc/hostname', join(dir, 'main.py'));
		symlinkSync('nowhere', join(dir, 'Dockerfile'));
		const { list, texts } = parseLook(
			execFileSync('bash', ['-c', LOOK_SCRIPT], { cwd: dir, encoding: 'utf8' })
		);
		expect(texts).toEqual({
			'requirements.txt': 'flask\n',
			'my shop/app.py': 'ğ = 1',
			'cmd/x/main.go': MAIN
		});
		// a link of that name is there: it is refused by the build, not written over
		expect(list.has('Dockerfile')).toBe(true);
		expect([...list].some((p) => p.startsWith('node_modules'))).toBe(false);
	});
});
