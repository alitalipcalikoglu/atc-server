// regression: what an install of a store app leaves behind when it cannot go on, and what an
// app removed with its data kept needs to come back
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { site, stack, storeInstall, storeKept } from '#lib/server/db/schema.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { HEAVY_JOB_MAX, HEAVY_QUEUE_MAX } from '#lib/server/platform/heavy-jobs.js';
import { follow, resetJobs, startAnyJob as startJob } from '#lib/server/platform/jobs.js';
import { BusyError } from '#lib/server/platform/busy.js';
import { listVolumes, removeVolume } from '#lib/server/docker/docker.js';
import { createStack, deleteStack, getStack, stackJob } from '#lib/server/docker/stacks.js';
import { saveOwnTemplate } from './sources.js';
import { endGates, gateOf } from '#lib/server/sites/gate.js';
import { readSiteRules, saveSiteRules } from '#lib/server/sites/site-rules.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import { eq } from 'drizzle-orm';
import { getInstall, installTemplate, removeInstall, StoreError } from '#lib/server/store/store.js';
import { installViews } from '#lib/server/store/install-views.js';
import { installFacts } from '#lib/server/store/facts.js';
import { findTemplate } from '#lib/server/store/templates.js';
import { setInstallAddress } from '#lib/server/store/address.js';
import { recoverStoreUpdates } from '#lib/server/store/update.js';
import { type UpdateSteps } from '#lib/server/store/update-steps.js';
import { templateSchema } from '#lib/store.js';
import { testDb } from '#lib/server/db/db-testing.js';

const caddy = vi.hoisted(() => ({ away: false, later: 0 }));
const db = testDb();
vi.mock('#lib/server/agent/client.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	agent: (await import('#lib/server/agent/stand-ins-testing.js')).standInAgent
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<object>()),
	getDb: () => db
}));
vi.mock('#lib/server/caddy/load.js', async (importActual) => ({
	...(await importActual<object>()),
	applyCaddy: () => (caddy.away ? Promise.reject(new Error('caddy is away')) : Promise.resolve([])),
	caddyLater: () => void caddy.later++
}));
vi.mock('#lib/server/sites/container-sites.js', async (importActual) => ({
	...(await importActual<object>()),
	followContainers: () => Promise.resolve(),
	resolveContainerSites: () => Promise.resolve()
}));

const was = process.env.ATC_E2E_FAKE_STATS;
beforeAll(() => {
	process.env.ATC_E2E_FAKE_STATS = '1';
	saveOwnTemplate(
		templateSchema.parse({
			id: 'notes',
			name: 'Notes',
			description: 'A notes app with a database.',
			category: 'other',
			version: '1.0.0',
			fields: [
				{ key: 'DB_PASSWORD', label: 'Database password', type: 'password', generate: true },
				{ key: 'ADMIN_USER', label: 'User', type: 'text', default: 'admin' }
			],
			web: { service: 'web', port: 80 },
			compose: 'services:\n  web:\n    image: nginx:1\n  db:\n    image: postgres:18\n'
		}),
		'',
		db
	);
});
afterAll(() => {
	if (was === undefined) delete process.env.ATC_E2E_FAKE_STATS;
	else process.env.ATC_E2E_FAKE_STATS = was;
});
beforeEach(() => resetJobs());

const input = (name: string, answers: Record<string, string> = {}) => ({
	ref: 'custom/notes',
	stack: name,
	domain: null,
	https: true,
	answers: { DB_PASSWORD: '', ADMIN_USER: '', ...answers }
});
const password = (name: string): string =>
	(JSON.parse(decryptSecret(getInstall(name, db)!.valuesEnc)) as { DB_PASSWORD: string })
		.DB_PASSWORD;
const done = (job: ReturnType<typeof startJob>) => follow(job, () => undefined);

describe('an app removed with its data kept', () => {
	it('comes back under its name with the passwords its data was made with', async () => {
		const first = await installTemplate(input('notes'), 'en', db);
		await done(first.job);
		expect(first.kept).toBe(false);
		expect(first.secrets.map((s) => s.key)).toEqual(['DB_PASSWORD']);
		const made = password('notes');
		await done(removeInstall(getInstall('notes', db)!, false, db));
		expect(getInstall('notes', db)).toBeUndefined();
		expect(
			db
				.select()
				.from(storeKept)
				.all()
				.map((k) => k.stack)
		).toEqual(['notes']);
		expect((await listVolumes()).map((v) => v.name)).toContain('notes_data');

		const again = await installTemplate(input('notes'), 'en', db);
		await done(again.job);
		expect(again.kept).toBe(true);
		// nothing new was made up, so nothing is shown as new
		expect(again.secrets).toEqual([]);
		expect(password('notes')).toBe(made);
		// the answers live in the record of the install again
		expect(db.select().from(storeKept).all()).toEqual([]);
	});

	// regression: the records were gone and the removal was reported as failed
	it('is removed although the web server cannot be told, which is made up for later', async () => {
		const made = createSite(
			siteInput.parse({ name: 'Notes', domains: 'notes.test', kind: 'static' }),
			db
		);
		db.update(storeInstall).set({ siteId: made.id }).run();
		caddy.away = true;
		await done(removeInstall(getInstall('notes', db)!, false, db));
		caddy.away = false;
		expect(caddy.later).toBe(1);
		expect(getInstall('notes', db)).toBeUndefined();
		await done((await installTemplate(input('notes'), 'en', db)).job);
	});

	it('is forgotten with its data', async () => {
		await done(removeInstall(getInstall('notes', db)!, true, db));
		expect(db.select().from(storeKept).all()).toEqual([]);
		expect((await listVolumes()).map((v) => v.name)).not.toContain('notes_data');
	});

	it('is forgotten when its volumes were removed some other way', async () => {
		await done((await installTemplate(input('gone'), 'en', db)).job);
		const made = password('gone');
		await done(removeInstall(getInstall('gone', db)!, false, db));
		await removeVolume('gone_data');
		await done((await installTemplate(input('gone'), 'en', db)).job);
		expect(password('gone')).not.toBe(made);
		await done(removeInstall(getInstall('gone', db)!, true, db));
	});

	it('is not installed over with new passwords when the panel does not have the old ones', async () => {
		// a stack of that name made by hand left its volume behind
		await createStack('byhand', 'services:\n  db:\n    image: postgres:18\n');
		await done(stackJob(getStack('byhand'), 'up'));
		await done(deleteStack(getStack('byhand'), false));
		const refused = await installTemplate(input('byhand'), 'en', db).catch((e: unknown) => e);
		expect(refused).toBeInstanceOf(StoreError);
		expect((refused as StoreError).code).toBe('old_data');
		expect((refused as StoreError).message).toBe('byhand_data');
		expect(db.select().from(stack).all()).toEqual([]);
		// whoever knows the passwords of that data writes them down
		const r = await installTemplate(input('byhand', { DB_PASSWORD: 'the-old-one' }), 'en', db);
		await done(r.job);
		expect(password('byhand')).toBe('the-old-one');
		await done(removeInstall(getInstall('byhand', db)!, true, db));
	});
});

describe('an install that cannot go on', () => {
	it('makes nothing while the line of heavy work is full', async () => {
		const open: (() => void)[] = [];
		for (let i = 0; i < HEAVY_JOB_MAX + HEAVY_QUEUE_MAX; i++)
			startJob(`docker.pull:img-${i}`, () => new Promise<void>((r) => open.push(r)));
		await expect(installTemplate(input('busy'), 'en', db)).rejects.toBeInstanceOf(BusyError);
		expect(db.select().from(stack).all()).toEqual([]);
		expect(db.select().from(storeInstall).all()).toEqual([]);
		expect(db.select().from(site).all()).toEqual([]);
		resetJobs();
	});

	it('takes back the stack, the site and the record when its job cannot start', async () => {
		// a job of that name is at work already
		const held = startJob('store.install:taken', () => new Promise<void>(() => undefined), {
			exclusive: true
		});
		const r = await installTemplate(
			{ ...input('taken'), domain: 'taken.example.com' },
			'en',
			db
		).catch((e: unknown) => e);
		expect(r).toBeInstanceOf(Error);
		expect(db.select().from(stack).all()).toEqual([]);
		expect(db.select().from(storeInstall).all()).toEqual([]);
		expect(db.select().from(site).all()).toEqual([]);
		void held;
	});

	it('gives one name to one of two installs sent together, with one set of passwords', async () => {
		const both = await Promise.allSettled([
			installTemplate(input('twin'), 'en', db),
			installTemplate(input('twin'), 'en', db)
		]);
		const ok = both.filter((r) => r.status === 'fulfilled');
		const failed = both.filter((r) => r.status === 'rejected');
		expect(ok).toHaveLength(1);
		expect(failed).toHaveLength(1);
		expect(failed[0].reason).toMatchObject({ code: 'exists' });
		const won = ok[0].value;
		await done(won.job);
		// the passwords that were shown are the ones on record
		expect(won.secrets[0]?.value).toBe(password('twin'));
		expect(
			db
				.select()
				.from(storeInstall)
				.all()
				.map((i) => i.stack)
		).toEqual(['twin']);
	});
});

// regression: an app whose domain came after its installation never learnt it, and was
// removed without its site
describe('an app whoever comes first could take over', () => {
	it('gets a site that only its link opens, until it is opened to everybody', async () => {
		const r = await installTemplate(
			{ ...input('gate'), domain: 'gate.example.com', gate: true },
			'en',
			db
		);
		await done(r.job);
		const row = db.select().from(site).where(eq(site.id, r.siteId!)).get()!;
		const { gate } = readSiteRules(row)!;
		expect(gate).toMatch(/^[A-Za-z0-9_-]{24}$/);
		expect(r).toMatchObject({
			site: 'https://gate.example.com',
			gate: `https://gate.example.com/.atc-open?key=${gate}`
		});
		// regression: whoever had the link had it for ever, and the browser it was opened in as well
		const now = () => db.select().from(site).where(eq(site.id, row.id)).get()!;
		const days = (n: number) => Date.now() + n * 86_400_000;
		expect(gateOf(now(), days(6.9))).toMatchObject({ link: r.gate, plain: false });
		expect(gateOf(now(), days(7.1))).toMatchObject({ link: null });
		// one of before they had an end is shut until the start of the panel gives it one
		saveSiteRules(row.id, { ...readSiteRules(row)!, gateUntil: null }, db);
		expect(gateOf(now())).toMatchObject({ link: null, until: null });
		endGates(db);
		expect(gateOf(now())?.link).toBe(r.gate);
		saveSiteRules(row.id, { ...readSiteRules(row)!, gate: null }, db);
		expect(gateOf(db.select().from(site).where(eq(site.id, row.id)).get()!)).toBeNull();
		const open = await installTemplate({ ...input('open'), domain: 'open.example.com' }, 'en', db);
		await done(open.job);
		expect(open.gate).toBeNull();
	});

	// regression: the gate stood at the site, and the port the compose file publishes led past it
	it('is not installed behind a gate that a port of its own leads past', async () => {
		const t = findTemplate('custom/notes', db)!.template;
		const compose = (ip: string) =>
			t.compose.replace(
				'image: nginx:1\n',
				`image: nginx:1\n    ports:\n      - target: 80\n        published: "8080"\n        host_ip: ${ip}\n`
			);
		const ports = (id: string, ip: string) =>
			saveOwnTemplate(templateSchema.parse({ ...t, id, compose: compose(ip) }), '', db);
		ports('open', '0.0.0.0');
		ports('inner', '127.0.0.1');
		const install = (id: string, gate = true) =>
			installTemplate(
				{ ...input(`${id}-app`), ref: `custom/${id}`, domain: `${id}.ports.test`, gate },
				'en',
				db
			);
		await expect(install('open')).rejects.toMatchObject({
			code: 'open_ports',
			message: 'web:8080'
		});
		expect(getInstall('open-app', db)).toBeUndefined();
		expect(db.select().from(stack).where(eq(stack.name, 'open-app')).all()).toEqual([]);
		await done((await install('inner')).job);
		// the owner may want the port: then without a gate, and knowing it
		const app = await install('open', false);
		await done(app.job);
		db.update(storeInstall).set({ siteId: null }).where(eq(storeInstall.stack, app.stack)).run();
		await expect(
			setInstallAddress(
				getInstall(app.stack, db)!,
				{ domain: 'later.ports.test', https: true, gate: true },
				db
			)
		).rejects.toMatchObject({ code: 'open_ports' });
	});
});

describe('the address of an installed app', () => {
	const add = (over = {}) => ({ domain: 'notes.example.com', https: true, ...over });
	const steps = (env: string, fails: (string | undefined)[] = []) => {
		const disk = { compose: 'services: {}\n', env };
		return {
			disk,
			steps: {
				current: () => Promise.resolve({ ...disk }),
				write: (compose: string, next: string) => (
					Object.assign(disk, { compose, env: next }),
					Promise.resolve()
				),
				run: () => {
					const why = fails.shift();
					return startJob(`t-${Math.random()}`, () =>
						why ? Promise.reject(new Error(why)) : Promise.resolve()
					);
				}
			} as unknown as UpdateSteps
		};
	};
	const view = async (name: string) => (await installViews(db)).find((v) => v.stack === name)!;

	it('gets a site and learns its address, and only that changes in its settings', async () => {
		await done((await installTemplate(input('addr'), 'en', db)).job);
		expect(await view('addr')).toMatchObject({ site: null, web: { offer: '' }, addressOld: false });
		const { disk, steps: s } = steps("MINE='1'\nATC_DOMAIN=''\nATC_URL=''\nATC_HTTPS='false'\n");
		const r = await setInstallAddress(getInstall('addr', db)!, add(), db, s);
		expect(r.made).toBe(true);
		await done(r.job);
		expect(disk.env).toBe(
			"MINE='1'\nATC_STACK='addr'\nATC_DOMAIN='notes.example.com'\nATC_URL='https://notes.example.com'\nATC_HTTPS='true'\n"
		);
		expect(await view('addr')).toMatchObject({
			site: { domain: 'notes.example.com', https: true },
			addressOld: false
		});
		// the domain of the site changes: the app is told when the admin says so
		const id = getInstall('addr', db)!.siteId!;
		db.update(site).set({ domains: '["n2.example.com"]' }).where(eq(site.id, id)).run();
		expect((await view('addr')).addressOld).toBe(true);
		resetJobs();
		const again = await setInstallAddress(getInstall('addr', db)!, add(), db, s);
		expect(again).toMatchObject({ made: false, domain: 'n2.example.com' });
		await done(again.job);
		expect(disk.env).toContain("ATC_URL='https://n2.example.com'");
		expect((await view('addr')).addressOld).toBe(false);
	});

	it('is tied to a site made for it by hand, and refuses the domain of another', async () => {
		await done((await installTemplate(input('hand'), 'en', db)).job);
		const mine = createSite(
			siteInput.parse({
				name: 'By hand',
				domains: 'hand.example.com',
				kind: 'container',
				container: 'hand/web',
				containerPort: 80,
				tls: 'none'
			}),
			db
		);
		expect((await view('hand')).web?.offer).toBe('hand.example.com');
		const { disk, steps: s } = steps('');
		const row = getInstall('hand', db)!;
		// security review of 1.68.11: the form's box was judged, not the site that is used
		const own = findTemplate('custom/notes', db)!.template;
		saveOwnTemplate({ ...own, id: 'strict', web: { ...own.web!, https: 'required' } }, '', db);
		await expect(
			setInstallAddress(
				{ ...row, templateId: 'strict' },
				add({ domain: 'hand.example.com', https: true }),
				db,
				s
			)
		).rejects.toMatchObject({ code: 'https_required' });
		await expect(
			setInstallAddress(row, add({ domain: 'n2.example.com' }), db, s)
		).rejects.toMatchObject({ code: 'domain_taken' });
		const r = await setInstallAddress(row, add({ domain: 'hand.example.com' }), db, s);
		await done(r.job);
		expect(r.made).toBe(false);
		expect(getInstall('hand', db)?.siteId).toBe(mine.id);
		// the site decides about HTTPS, not the form
		expect(disk.env).toContain("ATC_URL='http://hand.example.com'");
	});

	it('leaves the app with the address it had when it does not start with the new one', async () => {
		await done((await installTemplate(input('stays'), 'en', db)).job);
		const { disk, steps: s } = steps("ATC_URL=''\n", ['no start']);
		const r = await setInstallAddress(
			getInstall('stays', db)!,
			add({ domain: 'stays.example.com' }),
			db,
			s
		);
		await expect(done(r.job)).rejects.toThrow('no start');
		expect(disk.env).toBe("ATC_URL=''\n");
		// regression: the site made for it stayed, and the page named an address the app did not know
		expect(await view('stays')).toMatchObject({ site: null, addressOld: false });
		expect(getInstall('stays', db)).toMatchObject({ siteId: null, pendingUpdate: null });
		expect(
			db
				.select()
				.from(site)
				.all()
				.map((x) => x.domains)
		).not.toContain('["stays.example.com"]');
	});

	// regression: a panel that ended half way left the site and the new files, and no record of it
	it('goes back at the next start when the panel ended half way', async () => {
		await done((await installTemplate(input('cut'), 'en', db)).job);
		const { disk, steps: s } = steps("ATC_URL=''\n");
		const never = { ...s, run: () => startJob('t-never', () => new Promise(() => undefined)) };
		const add1 = add({ domain: 'cut.example.com' });
		await setInstallAddress(getInstall('cut', db)!, add1, db, never);
		await vi.waitFor(() => expect(disk.env).toContain('cut.example.com'));
		const made = getInstall('cut', db)!.siteId!;
		resetJobs();
		await Promise.all(recoverStoreUpdates(db, () => s).map(done));
		expect(disk.env).toBe("ATC_URL=''\n");
		expect(getInstall('cut', db)).toMatchObject({ siteId: null, pendingUpdate: null });
		expect(db.select().from(site).where(eq(site.id, made)).all()).toEqual([]);
	});

	it('leaves nothing behind when the web server does not take the site', async () => {
		await done((await installTemplate(input('nocaddy'), 'en', db)).job);
		const { disk, steps: s } = steps("ATC_URL=''\n");
		caddy.away = true;
		try {
			const point = vi.fn(() => Promise.resolve({ pointed: [], failed: [] }));
			const change = await setInstallAddress(
				getInstall('nocaddy', db)!,
				{ ...add({ domain: 'nocaddy.example.com' }), point },
				db,
				s
			);
			await expect(done(change.job)).rejects.toThrow('caddy is away');
			// regression: the record at the DNS service was made first, and stayed
			expect(point).not.toHaveBeenCalled();
		} finally {
			caddy.away = false;
		}
		expect(disk.env).toBe("ATC_URL=''\n");
		expect(getInstall('nocaddy', db)).toMatchObject({ siteId: null, pendingUpdate: null });
	});

	// regression: an app that did not start left its record at the DNS service
	it('points the domain of a new app only once it runs', async () => {
		const point = vi.fn((d: string) => Promise.resolve({ pointed: [d], failed: [] }));
		const first = await installTemplate(
			{ ...input('late'), domain: 'late.example.com', point },
			'en',
			db
		);
		expect(point).not.toHaveBeenCalled();
		await done(first.job);
		expect(point).toHaveBeenCalledExactlyOnceWith('late.example.com');
		expect(first.job.result).toMatchObject({ dns: { pointed: ['late.example.com'] } });
	});

	it('points the domain once all has worked, and says what the DNS service refused', async () => {
		await done((await installTemplate(input('dns'), 'en', db)).job);
		const { disk, steps: s } = steps("ATC_URL=''\n");
		const point = vi.fn((domain: string) => {
			expect(disk.env).toContain('dns.example.com');
			return Promise.resolve({ pointed: [], failed: [{ domain, error: 'no zone' }] });
		});
		const change = await setInstallAddress(
			getInstall('dns', db)!,
			{ ...add({ domain: 'dns.example.com' }), point },
			db,
			s
		);
		const lines: string[] = [];
		await follow(change.job, (l) => lines.push(l));
		expect(point).toHaveBeenCalledOnce();
		expect(lines.join('\n')).toContain('no zone');
	});

	// regression: two requests read the files together, and the second wrote over the way back of the
	// first
	it('is changed by one of two requests sent together', async () => {
		await done((await installTemplate(input('two'), 'en', db)).job);
		const { steps: s } = steps("ATC_URL=''\n");
		const row = getInstall('two', db)!;
		const both = await Promise.allSettled(
			['a', 'b'].map((x) => setInstallAddress(row, add({ domain: `${x}.two.example.com` }), db, s))
		);
		expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
		for (const r of both) if (r.status === 'fulfilled') await done(r.value.job);
		expect(getInstall('two', db)?.siteId).not.toBeNull();
	});

	it('is not changed while an update waits to be taken back', async () => {
		await done((await installTemplate(input('half'), 'en', db)).job);
		const j = { version: '0.9.0', compose: 'services: {}\n', env: '', pins: {}, at: '' };
		db.update(storeInstall)
			.set({ pendingUpdate: encryptSecret(JSON.stringify(j)) })
			.where(eq(storeInstall.stack, 'half'))
			.run();
		const row = getInstall('half', db)!;
		await expect(
			setInstallAddress(row, add({ domain: 'half.example.com' }), db, steps('').steps)
		).rejects.toMatchObject({ code: 'unfinished' });
		// the row says so, and not "running"
		expect((await view('half')).state).toBe('unfinished');
		expect((await installFacts(row, db)).sites).toEqual([]);
	});

	// "it runs" says nothing of the page and of the address: each is told by itself
	it('tells how an app stands, each thing by itself', async () => {
		const r = await installTemplate({ ...input('facts'), domain: 'facts.example.com' }, 'en', db);
		await done(r.job);
		expect(await installFacts(getInstall('facts', db)!, db)).toMatchObject({
			...{ running: 2, meant: 2, unhealthy: 0, starting: 0 },
			page: { at: 'web:80' },
			sites: [{ at: 'https://facts.example.com', ok: true, trusted: true, dns: 'here' }]
		});
	});
});
