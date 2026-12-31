// The Compose file the backup service is run from, made from what the panel keeps: nothing here is
// read back. Every server that sends its backups has a pair of its own: rest-server, whose size limit
// is one for all it holds, and the keeper that removes what is past its time (docs/research/yedek-hizmeti.md).
import { parse, stringify } from 'yaml';
import template from '../store/builtin/restic-server/compose.yaml?raw';

export type DepotClient = {
	/** Its account, its folder in the address and the name of its services. */
	user: string;
	port: number;
	keepDays: number;
	/** Null: as much as the disk has. */
	maxBytes: number | null;
};

type Service = Record<string, unknown> & {
	entrypoint: string[];
	environment: Record<string, string>;
};
const shipped = parse(template) as { services: { server: Service; keeper: Service } };

/** The names of the two values a client has in the `.env`; everything else is in the file. */
const nameOf = (user: string): string => user.toUpperCase().replaceAll('-', '_');
export const secretName = (user: string): string => `SECRET_${nameOf(user)}`;
export const passwordName = (user: string): string => `PASSWORD_${nameOf(user)}`;

/**
 * rest-server counts what it holds once, when it starts: files the keeper removed stay in its count,
 * and a repository within its limit would in time refuse every backup. It is started anew after each
 * cleaning; restic tries again when its connection is cut.
 */
const COUNT_ANEW = `(
  was=$$(stat -c %Y /cache/cleaned 2>/dev/null)
  while sleep 60; do
    now=$$(stat -c %Y /cache/cleaned 2>/dev/null)
    [ "$$now" = "$$was" ] || kill -TERM 1
  done
) &
`;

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
			init: false,
			entrypoint: [...server.entrypoint.slice(0, -1), COUNT_ANEW + server.entrypoint.at(-1)!],
			expose: undefined,
			ports: [`127.0.0.1:${c.port}:8000`]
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

export function depotCompose(clients: readonly DepotClient[], timezone: string): string {
	return (
		'# Written by the panel (Backups › Backup service); changes made here are lost.\n' +
		stringify({
			services: Object.assign({}, ...clients.map((c) => pair(c, timezone))) as object,
			volumes: Object.fromEntries(
				clients.flatMap((c) => [
					[`${c.user}-data`, null],
					[`${c.user}-cache`, null]
				])
			)
		})
	);
}
