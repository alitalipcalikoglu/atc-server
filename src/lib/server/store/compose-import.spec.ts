import { describe, expect, it } from 'vitest';
import { composeServices } from '#lib/server/docker/stacks.js';
import { addExpose, composeFields, containerPort, importCompose } from './compose-import.js';

const ok = (yaml: string) => {
	const r = importCompose(yaml);
	if (!r.ok) throw new Error(JSON.stringify(r.problems));
	return r.value;
};

describe('compose import', () => {
	it('reads the container port of every ports syntax', () => {
		expect(containerPort("'8080:80'")).toEqual({ port: 80, proto: 'tcp' });
		expect(containerPort('"127.0.0.1:3001:3001/tcp"')).toEqual({ port: 3001, proto: 'tcp' });
		expect(containerPort('53:53/udp')).toEqual({ port: 53, proto: 'udp' });
		expect(containerPort('9000')).toEqual({ port: 9000, proto: 'tcp' });
		expect(containerPort('8000-8010:8000-8010')).toEqual({ port: 8000, proto: 'tcp' });
		expect(containerPort('target: 80\npublished: 8080\nprotocol: tcp')).toEqual({
			port: 80,
			proto: 'tcp'
		});
		expect(containerPort('${PORT}:80')).toEqual({ port: 80, proto: 'tcp' });
		expect(containerPort('nonsense')).toBeNull();
	});

	// regression: an image taken over from an anchor was not seen ("no image")
	it('reads what a service takes over from an anchor', () => {
		const v = ok(
			"x-app: &app\n  image: ghcr.io/x/app:1\nservices:\n  web:\n    <<: *app\n    ports: ['80:80']\n  worker:\n    <<: *app\n    command: work\n"
		);
		expect(v.images).toEqual({ web: 'ghcr.io/x/app:1', worker: 'ghcr.io/x/app:1' });
		const built = importCompose(
			'x-a: &a\n  build: .\nservices:\n  web:\n    <<: *a\n    image: x\n'
		);
		expect(built).toEqual({ ok: false, problems: [{ code: 'build', service: 'web' }] });
	});

	// regression: the default ended at the first brace, `x ${D:-y`
	it('reads a variable inside the default of another', () => {
		expect(composeFields('a: ${B:-http://${D:-y}/}')).toMatchObject([
			{ key: 'B', required: false },
			{ key: 'D', required: false, default: 'y' }
		]);
		expect(composeFields('a: ${B:-http://${D:-y}/}')![0]).not.toHaveProperty('default');
	});

	it('makes a template of a typical single-service file: web port exposed, name dropped', () => {
		const v = ok(`version: "3.8"
services:
  uptime-kuma:
    image: louislam/uptime-kuma:1
    container_name: uptime-kuma
    volumes:
      - uptime-kuma:/app/data
    ports:
      - "3001:3001"  # web
    restart: always
volumes:
  uptime-kuma:
`);
		expect(v.web).toEqual({ service: 'uptime-kuma', port: 3001 });
		expect(v.compose).not.toContain('container_name');
		expect(v.compose).not.toContain('ports:');
		expect(v.compose).toContain("    expose:\n      - '3001'");
		expect(composeServices(v.compose)).toEqual(['uptime-kuma']);
		expect(v.fields).toEqual([]);
	});

	it('keeps other published ports and works with four-space indents', () => {
		const v = ok(`services:
    mail:
        image: example/mail:2
        ports:
            - 25:25
            - "8080:80"
            - 53:53/udp
        environment:
            ADMIN_PASSWORD: \${ADMIN_PASSWORD}
            DOMAIN: \${MAIL_DOMAIN:-mail.example.com}
            URL: \${ATC_URL}
            COST: $$5
`);
		// the first TCP port published is the web one
		expect(v.web).toEqual({ service: 'mail', port: 25 });
		expect(v.compose).toContain('            - "8080:80"');
		expect(v.compose).toContain('            - 53:53/udp');
		expect(v.compose).not.toContain('- 25:25');
		expect(v.compose).toContain("        expose:\n          - '25'");
		expect(v.fields).toEqual([
			{
				key: 'ADMIN_PASSWORD',
				label: 'ADMIN_PASSWORD',
				type: 'password',
				required: false,
				generate: true
			},
			{
				key: 'MAIL_DOMAIN',
				label: 'MAIL_DOMAIN',
				type: 'text',
				required: false,
				generate: false,
				default: 'mail.example.com'
			}
		]);
	});

	it('turns a flow list into expose and keeps the rest of it', () => {
		const v = ok(`services:
  app:
    image: nginx:1.27
    ports: ["8080:80", "8443:443"]
`);
		expect(v.web).toEqual({ service: 'app', port: 80 });
		expect(v.compose).toContain('    ports: ["8443:443"]');
		expect(v.compose).toContain("    expose:\n      - '80'");
	});

	it('adds the web port to an existing expose list once', () => {
		const v = ok(`services:
  web:
    image: ghcr.io/example/web:latest
    expose:
      - "9000"
    ports:
      - "80:8080"
  db:
    image: postgres:17
    environment:
      POSTGRES_PASSWORD: \${DB_PASSWORD:?set it}
`);
		expect(v.web).toEqual({ service: 'web', port: 8080 });
		expect(v.compose).toContain('    expose:\n      - \'8080\'\n      - "9000"');
		expect(v.compose).not.toMatch(/ports:/);
		expect(v.fields.map((f) => f.key)).toEqual(['DB_PASSWORD']);
		expect(v.services).toEqual(['web', 'db']);
	});

	// regression: items in the column of their key are the most common style, and
	// every list written so looked empty: no web port was found and it stayed published on the host
	it('reads and edits lists whose items stand in the column of their key', () => {
		const v = ok(`services:
  web:
    image: nginx:1
    expose:
    - "9000"
    ports:
    - "80:8080"
    - "53:53/udp"
    volumes:
    - ./data:/data
`);
		expect(v.web).toEqual({ service: 'web', port: 8080 });
		expect(v.compose).toContain('    expose:\n    - \'8080\'\n    - "9000"');
		expect(v.compose).toContain('    ports:\n    - "53:53/udp"');
		expect(v.compose).not.toContain('80:8080');
		expect(composeServices(v.compose)).toEqual(['web']);
		expect(
			importCompose('services:\n  web:\n    image: a:1\n    env_file:\n    - app.env\n')
		).toMatchObject({ ok: false, problems: [{ code: 'env_file', service: 'web' }] });
	});

	it('adds the web port to an expose list written in one line', () => {
		const v = ok(`services:
  web:
    image: nginx:1
    expose: ["3000"]
    ports: ["8080:80"]
`);
		expect(v.compose).toContain('    expose:\n      - \'80\'\n      - "3000"');
		expect(v.compose).not.toContain('8080');
	});

	it('takes an exposed port when nothing is published, and long port syntax', () => {
		expect(ok('services:\n  api:\n    image: a/b\n    expose:\n      - 4000\n').web).toEqual({
			service: 'api',
			port: 4000
		});
		const v = ok(`services:
  app:
    image: a/b:1
    ports:
      - target: 80
        published: 8080
        protocol: tcp
`);
		expect(v.web).toEqual({ service: 'app', port: 80 });
		expect(v.compose).not.toContain('published');
	});

	// regression: real files (uptime-kuma, linkwarden, immich) were refused for a `./data` folder
	// and for reading the stack's own .env
	it('turns folder mounts into named volumes and accepts the stack .env', () => {
		const v = ok(`services:
  app:
    image: louislam/uptime-kuma:2
    env_file:
      - .env
    volumes:
      - ./data:/app/data
      - "./pg data:/var/lib/x:ro"  # db
      - ./data:/backup
  db:
    image: postgres
    env_file: ./.env
    volumes:
      - ../shared/cache:/cache
volumes:
  data:
`);
		expect(v.compose).toContain('      - data-2:/app/data\n');
		expect(v.compose).toContain('      - data-2:/backup');
		expect(v.compose).toContain('      - shared-cache:/cache');
		expect(v.compose).toContain('      - "pg-data:/var/lib/x:ro"  # db');
		expect(v.compose).toMatch(/volumes:\n {2}data:\n {2}data-2:\n {2}pg-data:\n {2}shared-cache:/);
		expect(v.compose).not.toMatch(/- ['"]?\.{1,2}\//);
		expect(v.compose).toContain('    env_file: ./.env');
		const fresh = ok('services:\n  a:\n    image: x/y\n    volumes:\n      - "./state:/s"\n');
		expect(fresh.compose).toBe(
			'services:\n  a:\n    image: x/y\n    volumes:\n      - "state:/s"\n\nvolumes:\n  state:'
		);
		const env = importCompose(
			'services:\n  a:\n    image: x\n    env_file:\n      - path: .env\n        required: false\n'
		);
		expect(env.ok).toBe(true);
	});

	it('refuses what a template cannot carry and says what', () => {
		const r = importCompose(`services:
  app:
    build: .
    env_file: app.env
    volumes:
      - ./config/app.conf:/etc/app.conf
      - .:/src
  side:
    environment: {}
configs:
  c:
    file: ./c.conf
`);
		expect(r.ok).toBe(false);
		if (r.ok) return;
		expect(r.problems).toEqual([
			{ code: 'build', service: 'app' },
			{ code: 'env_file', service: 'app' },
			{ code: 'no_image', service: 'side' },
			{ code: 'local_file', path: './config/app.conf' },
			{ code: 'local_file', path: '.' },
			{ code: 'local_file', path: './c.conf' }
		]);
		expect(importCompose('name: x\n')).toEqual({ ok: false, problems: [{ code: 'no_services' }] });
	});

	// regression: small letters were left out, only the first use of a variable counted, and a key
	// somebody else gives out was made up
	it('asks for every variable, by all its uses, and makes up no key of others', () => {
		const fields = composeFields(
			[
				'a: ${db_host}',
				'b: ${PORT:-80}',
				'c: ${PORT}',
				'd: ${OPENAI_API_KEY}',
				'e: ${SMTP_PASSWORD:?set it}',
				'f: ${DB_PASSWORD}',
				'g: ${MODE:+x}'
			].join('\n')
		)!;
		const of = (key: string) => fields.find((f) => f.key === key);
		expect(of('db_host')).toMatchObject({ type: 'text', required: true });
		expect(of('PORT')).toMatchObject({ required: true, default: '80' });
		expect(of('OPENAI_API_KEY')).toMatchObject({ generate: false, required: false });
		expect(of('SMTP_PASSWORD')).toMatchObject({ generate: false, required: true });
		expect(of('DB_PASSWORD')).toMatchObject({ generate: true, required: false });
		expect(of('MODE')).toMatchObject({ required: false });
	});

	it('asks at most thirty questions', () => {
		const vars = Array.from({ length: 31 }, (_, i) => `      V${i}: \${V${i}}`).join('\n');
		expect(composeFields(`services:\n  a:\n    environment:\n${vars}\n`)).toBeNull();
	});

	// regression: immich asks for host folders as `${UPLOAD_LOCATION}:/data`; they became questions
	it('turns a folder variable into a named volume and does not ask for it', () => {
		const v = ok(`services:
  app:
    image: ghcr.io/immich-app/immich-server:\${IMMICH_VERSION:-release}
    ports:
      - \${PORT:-2283}:2283
    volumes:
      - \${UPLOAD_LOCATION}:/data
      - "\${DB_DATA_LOCATION:-./pg}:/var/lib/postgresql/data"
      - /etc/localtime:/etc/localtime:ro
`);
		expect(v.compose).toContain('      - upload-location:/data');
		expect(v.compose).toContain('      - "db-data-location:/var/lib/postgresql/data"');
		expect(v.compose).toContain('      - /etc/localtime:/etc/localtime:ro');
		expect(v.fields.map((f) => f.key)).toEqual(['IMMICH_VERSION']);
		expect(v.web).toEqual({ service: 'app', port: 2283 });
	});

	it('adds a port to a service that publishes none, once', () => {
		const yaml =
			'services:\n  rss:\n    image: freshrss/freshrss\n    restart: always\n  db:\n    image: x\n';
		const once = addExpose(yaml, 'rss', 80);
		expect(once).toBe(
			"services:\n  rss:\n    image: freshrss/freshrss\n    restart: always\n    expose:\n      - '80'\n  db:\n    image: x\n"
		);
		expect(addExpose(once, 'rss', 80)).toBe(once);
		expect(addExpose(once, 'rss', 81)).toContain("    expose:\n      - '81'\n      - '80'");
		expect(addExpose(yaml, 'nope', 80)).toBe(yaml);
		expect(ok(yaml).images).toEqual({ rss: 'freshrss/freshrss', db: 'x' });
	});
});

// an imported compose file went straight to the agent: what it asks of the server was never shown
