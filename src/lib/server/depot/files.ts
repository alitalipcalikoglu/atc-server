// The Compose file the backup service is run from, made from what the panel keeps: nothing here is
// read back. Every server that sends its backups has a pair of its own: rest-server, whose size limit
// is one for all it holds, and the keeper that removes what is past its time (docs/research/yedek-hizmeti.md).
import { parse, stringify } from 'yaml';
import { DEPOT_STACK } from '#lib/shared/depot-stack.js';
import template from '../store/builtin/restic-server/compose.yaml?raw';

export type DepotClient = {
	/** Its account, its folder in the address and the name of its services. */
	user: string;
	keepDays: number;
	/** Null: as much as the disk has. */
	maxBytes: number | null;
};

/** The service the site of the address leads to. */
export const GATEWAY = 'gateway';
/** The two services of a server. */
export const servicesOf = (user: string): string[] => [`${user}-server`, `${user}-keeper`];
/** Its health is about old backups and the disk, not about whether it runs. */
export const isKeeper = (service: string): boolean => service.endsWith('-keeper');
export const GATEWAY_PORT = 8000;
/** Pinned: a new release of the panel brings a new one after it was tried. */
const GATEWAY_IMAGE = 'caddy:2.11.9-alpine';

type Service = Record<string, unknown> & {
	entrypoint: string[];
	environment: Record<string, string>;
};
const shipped = parse(template) as { services: { server: Service; keeper: Service } };

/** The names of the two values a client has in the `.env`; everything else is in the file. */
const nameOf = (user: string): string => user.toUpperCase().replaceAll('-', '_');
const secretName = (user: string): string => `SECRET_${nameOf(user)}`;
const passwordName = (user: string): string => `PASSWORD_${nameOf(user)}`;

/**
 * rest-server counts what it holds once, when it starts: files the keeper removed stay in its count,
 * and a repository within its limit would in time refuse every backup. It is started anew after a
 * cleaning; restic tries again when its connection is cut. Not on the first day: nothing is past its
 * time then, and the first backup, the longest one, is on its way.
 */
const COUNT_ANEW = `(
  was=$$(stat -c %Y /cache/cleaned 2>/dev/null)
  while sleep 60; do
    now=$$(stat -c %Y /cache/cleaned 2>/dev/null)
    [ "$$now" != "$$was" ] || continue
    was=$$now
    [ -z "$$(find "/data/$$DEPOT_USER/config" -mmin +1440 2>/dev/null)" ] || kill -TERM 1
  done
) &
`;

/** The volume of a server, made by the agent in the folder the owner chose before the start. */
export const dataVolume = (user: string): string => `${DEPOT_STACK}_${user}-data`;

function pair(c: DepotClient, timezone: string): Record<string, Service> {
	const { server, keeper } = structuredClone(shipped.services);
	const own = (s: Service, env: Record<string, string>, volumes: string[]) => ({
		...s,
		environment: { ...s.environment, ...env, TZ: timezone },
		volumes
	});
	const limit = c.maxBytes === null ? '' : ` --max-size ${c.maxBytes}`;
	return {
		[`${c.user}-server`]: {
			...own(
				server,
				{
					DEPOT_USER: c.user,
					DEPOT_PASSWORD: `\${${secretName(c.user)}}`,
					OPTIONS: `${server.environment.OPTIONS}${limit}`
				},
				[`${c.user}-data:/data`, `${c.user}-cache:/cache:ro`]
			),
			// without `init`: the program itself is the first process, and the one that is told to stop
			...(limit && {
				init: false,
				entrypoint: [...server.entrypoint.slice(0, -1), COUNT_ANEW + server.entrypoint.at(-1)!]
			})
		},
		[`${c.user}-keeper`]: own(
			keeper,
			{
				RESTIC_REPOSITORY: `/data/${c.user}`,
				RESTIC_PASSWORD: `\${${passwordName(c.user)}}`,
				KEEP_DAYS: String(c.keepDays)
			},
			[`${c.user}-data:/data`, `${c.user}-cache:/cache`]
		)
	};
}

/**
 * Every server has its folder in the one address: `https://<name>/<account>/`. The rules name no
 * account: with one more server the gateway stays as it is, and the backups that run go on. The name
 * asked for is one of the stack's own network, dot and all, so that Docker looks nowhere else.
 */
const ROUTES = `{
	admin off
	auto_https off
}
:${GATEWAY_PORT} {
	handle /healthz {
		respond 200
	}
	@account path_regexp account ^/([a-z0-9-]+)/
	handle @account {
		reverse_proxy {re.account.1}-server.${DEPOT_STACK}_default.:8000
	}
	handle {
		respond 404
	}
}
`;

export function depotCompose(clients: readonly DepotClient[], timezone: string): string {
	return (
		'# Written by the panel (Backups › Backup service); changes made here are lost.\n' +
		stringify({
			services: {
				[GATEWAY]: {
					image: GATEWAY_IMAGE,
					init: true,
					restart: 'unless-stopped',
					entrypoint: [
						'sh',
						'-c',
						`printf '%s' "$$ROUTES" > /tmp/Caddyfile && exec caddy run --config /tmp/Caddyfile`
					],
					environment: { ROUTES },
					expose: [String(GATEWAY_PORT)],
					healthcheck: {
						test: [
							'CMD',
							'wget',
							'-q',
							'-O',
							'/dev/null',
							`http://127.0.0.1:${GATEWAY_PORT}/healthz`
						],
						interval: '30s',
						timeout: '5s',
						retries: 3,
						start_period: '10s'
					}
				},
				...(Object.assign({}, ...clients.map((c) => pair(c, timezone))) as object)
			},
			volumes: Object.fromEntries(
				clients.flatMap((c) => [
					[`${c.user}-data`, { external: true, name: dataVolume(c.user) }],
					[`${c.user}-cache`, null]
				])
			)
		})
	);
}

/** The two passwords of each server; the file itself names them. */
export const depotEnv = (
	clients: readonly { user: string; secret: string; password: string }[]
): string =>
	clients
		.map((c) => `${secretName(c.user)}=${c.secret}\n${passwordName(c.user)}=${c.password}\n`)
		.join('');
