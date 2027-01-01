// What a deploy does to the app's data. Going back to an older release does not take a database
// change back, so the steps that change one are recognised and the databases can be saved first: the
// panel's own databases the app uses, and the SQLite files it keeps under shared/.
import { z } from 'zod';
import type { DbChange } from '#lib/apps.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { appEnv, type AppRow } from '#lib/server/apps/apps.js';
import { type RecipeStep } from '#lib/server/apps/app-input.js';
import { dumpDatabase } from '#lib/server/databases/dumps.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import type { Db } from '#lib/server/db/index.js';
import { follow } from '#lib/server/platform/jobs.js';

const dbChange: z.ZodType<DbChange> = z.object({
	steps: z.array(z.string()),
	dumps: z.array(z.object({ database: z.string(), name: z.string() })),
	files: z.array(z.string()),
	folder: z.string().nullable()
});
export type { DbChange };
export function parseDbChange(text: string | null): DbChange | null {
	if (text === null) return null;
	try {
		return dbChange.parse(JSON.parse(text));
	} catch {
		return null;
	}
}

// ---- recognising -------------------------------------------------------------------------------
/** Migration tools by the command that applies changes; reading and generating ones are left out. */
const CHANGES = [
	/\bprisma\s+(migrate\s+(deploy|dev|reset)|db\s+(push|seed|execute))\b/,
	/\bdrizzle-kit\s+(migrate|push)\b/,
	/\bknex\b.*\b(migrate:(latest|up|down|rollback)|seed:run)\b/,
	/\bsequelize(-cli)?\s+db:(migrate|seed|drop|create)/,
	/\btypeorm(-ts-node-\w+)?\b.*\b(migration:(run|revert)|schema:(sync|drop))\b/,
	/\bmikro-orm(-esm)?\s+(migration:(up|down|fresh)|schema:(update|drop|fresh)|seeder:run)\b/,
	/\b(node-pg-migrate|db-migrate|migrate-mongo|goose|dbmate|graphile-migrate)\b.*\b(up|down|migrate|redo|commit)\b/,
	/\b(flyway\s+migrate|liquibase\s+update|alembic\s+(upgrade|downgrade))\b/,
	/\bmanage\.py\s+migrate\b/,
	/\bartisan\s+(migrate|db:seed)\b/,
	/\bdoctrine:(migrations:migrate|schema:(update|drop)|fixtures:load)\b/,
	/\b(rails|rake)\s+db:(migrate|schema:load|seed|setup|reset)\b/,
	/\b(payload|directus\s+database|medusa\s+db:\w*)\s*migrate/
];
/** A step or script that says it in its name, whatever tool it uses. */
const NAMED = /(^|[:._\-/ ])(migrate|migrations?|seed)([:._\-/ ]|$)/i;

type Script = { name: string; command: string };

/** The package.json scripts a command runs, with the ones npm adds before and after. */
function scriptsOf(command: string, scripts: ReadonlyMap<string, string>): string[] {
	const around = (n: string) => [`pre${n}`, n, `post${n}`];
	const out: string[] = [];
	for (const part of command.split(/&&|\|\||;/)) {
		const run = /\b(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?([\w:.-]+)/.exec(part.trim());
		if (!run) continue;
		if (['ci', 'i', 'install'].includes(run[1]))
			out.push('preinstall', 'install', 'postinstall', 'prepare');
		else out.push(...around(run[1]));
	}
	return out.filter((n) => scripts.has(n));
}

export function changesDatabase(
	command: string,
	scripts: ReadonlyMap<string, string>,
	seen: ReadonlySet<string> = new Set()
): boolean {
	if (CHANGES.some((re) => re.test(command))) return true;
	return scriptsOf(command, scripts).some(
		(n) =>
			!seen.has(n) &&
			(NAMED.test(n) || changesDatabase(scripts.get(n)!, scripts, new Set([...seen, n])))
	);
}

/** Names of the steps of a deploy that change a database; `start` is the start script. */
export function databaseSteps(
	recipe: readonly RecipeStep[],
	scripts: readonly Script[],
	startsWithScript: boolean
): string[] {
	const byName = new Map(scripts.map((s) => [s.name, s.command]));
	const steps = recipe
		.filter((r) => r.enabled !== false)
		.filter((r) => NAMED.test(r.name) || changesDatabase(r.command, byName))
		.map((r) => r.name);
	if (startsWithScript && byName.has('start') && changesDatabase('npm run start', byName))
		steps.push('start');
	return steps;
}

// ---- saving ------------------------------------------------------------------------------------
/** The panel's databases the app's variables point at: by container name or by the port given out. */
export function appDatabases(row: Pick<AppRow, 'envEnc'>, db: Db): DatabaseRow[] {
	const env = appEnv(row);
	const values = Object.values(env);
	return listDatabases(db).filter((d) =>
		values.some(
			(v) =>
				new RegExp(`(^|[^\\w-])${d.containerName}($|[^\\w-])`).test(v) ||
				(d.port !== null &&
					(v === String(d.port) ||
						new RegExp(`(127\\.0\\.0\\.1|localhost):${d.port}($|\\D)`).test(v)))
		)
	);
}

const KEPT = 'shared/.before-deploy';
/** Sets of copies kept; older ones are removed. */
const KEPT_SETS = 5;

/**
 * Copies every SQLite file under shared/ with SQLite's own backup, so a database in use is copied
 * whole (its write-ahead log included). Runs as the app's account with the panel's Node; prints the
 * name of each file. They are gathered under a name that says they are not whole yet: a full disk, a
 * deploy that was stopped or a kill leaves no set behind that looks like one and pushes a whole one
 * out of the sets kept; what an earlier run was cut in goes first.
 */
const COPY = `
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync,backup}=require('node:sqlite');
const [dir,to,keep]=process.argv.slice(1);const root=path.join(dir,'shared');const found=[];
const walk=(d,depth)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);
if(e.isDirectory()){if(depth<6&&!['.ssh','.before-deploy','.replaced','node_modules'].includes(e.name))walk(p,depth+1);continue}
if(!e.isFile()||!/\\.(db|db3|sqlite|sqlite3|s3db)$/i.test(e.name))continue;
const fd=fs.openSync(p,'r'),b=Buffer.alloc(16);fs.readSync(fd,b,0,16,0);fs.closeSync(fd);
if(b.toString('latin1',0,15)==='SQLite format 3')found.push(path.relative(root,p))}};
const end=path.join(dir,to),part=end+'.part',base=path.dirname(end);const away=(p)=>fs.rmSync(p,{recursive:true,force:true});
(async()=>{if(fs.existsSync(base))for(const n of fs.readdirSync(base))if(n.endsWith('.part'))away(path.join(base,n));
walk(root,0);for(const f of found){const t=path.join(part,f);fs.mkdirSync(path.dirname(t),{recursive:true,mode:0o700});
const db=new DatabaseSync(path.join(root,f),{readOnly:true,timeout:15000});await backup(db,t);db.close()}
if(found.length){away(end);fs.renameSync(part,end);for(const f of found)console.log(f)}
if(fs.existsSync(base))for(const old of fs.readdirSync(base).sort().slice(0,-Number(keep)))away(path.join(base,old))
})().catch((e)=>{try{away(part)}catch{}console.error(e.message);process.exit(1)})`;

export type SaveContext = {
	agent: AgentLike;
	db: Db;
	/** Name of the release being made; the copies go under it. */
	release: string;
	emit: (line: string) => void;
	signal?: AbortSignal;
};

/** Saves the app's databases; a failure is thrown, so the deploy ends before it changes anything. */
export async function saveDatabases(
	row: AppRow,
	ctx: SaveContext
): Promise<Pick<DbChange, 'dumps' | 'files' | 'folder'>> {
	const { emit } = ctx;
	const dumps: DbChange['dumps'] = [];
	for (const d of appDatabases(row, ctx.db)) {
		emit(`-- backup of the database ${d.id}`);
		await follow(dumpDatabase(d, { db: ctx.db, agent: ctx.agent, auto: 'deploy' }), (l) =>
			emit(`[backup] ${l}`)
		);
		dumps.push({ database: d.id, name: d.name });
		if (ctx.signal?.aborted) throw new Error('stopped');
	}
	const files: string[] = [];
	const to = `${KEPT}/${ctx.release}`;
	const r = await ctx.agent.call(
		'job.runSteps',
		{
			lockKey: `${row.dir}:db-copy`,
			user: row.user,
			cwd: row.dir,
			env: { NODE_NO_WARNINGS: '1' },
			path: [],
			steps: [
				{
					name: 'db-copy',
					cmd: process.execPath,
					args: ['-e', COPY, row.dir, to, String(KEPT_SETS)],
					timeoutMs: 1_800_000,
					okCodes: [0]
				}
			],
			stopOnError: true,
			output: 'all'
		},
		{
			timeoutMs: 1_860_000,
			signal: ctx.signal,
			onEvent: (event, data) => {
				if (event !== 'log') return;
				const l = data as { stream: string; line: string };
				if (l.stream === 'out') files.push(l.line);
				if (l.stream !== 'sys') emit(`[db-copy] ${l.line}`);
			}
		}
	);
	if (!r.ok) throw new Error('the SQLite files could not be copied');
	if (dumps.length + files.length === 0) emit('-- no database found to back up');
	return { dumps, files, folder: files.length ? `${row.dir}/${to}` : null };
}
