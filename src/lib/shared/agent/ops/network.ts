// What the agent can be asked about disk limits and the VPN. Part of ops.ts, which everything imports.
import { z } from 'zod';
import {
	nonNeg,
	ipAddress,
	fail2banConfig,
	pm2Name,
	unixName,
	dockerName,
	tcpPort
} from './schemas.ts';
import { MAX_DESTINATIONS, MAX_NEAR, WALL_KINDS } from '../../walls.ts';
import { ipv4, peerStatus, VPN_MAX_DEVICES, vpnSubnet, wgKey } from '../../vpn.ts';

/**
 * An app under rules: where it may go (`allow`; null: anywhere) and what it may reach of the other
 * services of this server (`near`; null: everything). `target` is an account or a compose project.
 */
const walled = z
	.object({
		kind: z.enum(WALL_KINDS),
		target: dockerName,
		allow: z
			.array(z.object({ host: z.string().min(1).max(253), port: tcpPort.nullable() }).strict())
			.max(MAX_DESTINATIONS)
			.nullable(),
		near: z
			.object({
				/** Ports of programs on the server itself. */
				ports: z.array(tcpPort).max(MAX_NEAR),
				containers: z.array(dockerName).max(MAX_NEAR),
				stacks: z.array(dockerName).max(MAX_NEAR)
			})
			.strict()
			.nullable()
	})
	.strict();

export const networkOps = {
	// ---- what an app may reach ---------------------------------------------------------------
	/**
	 * Every app that is under rules, all of them at once. An app that is not named
	 * goes where it likes. The agent keeps the list and sets the rules again after a start of the
	 * server, of Docker or of a container.
	 */
	'walls.apply': {
		params: z.object({ targets: z.array(walled).max(5000) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'walls.status': {
		params: z.object({}).strict(),
		result: z.object({
			/** `off`: nobody is held; `failed`: the rules are wanted and are not in force. */
			state: z.enum(['off', 'on', 'failed']),
			error: z.string().nullable(),
			/** Whom the agent holds: one the panel wants held and that is not here is free. */
			held: z.array(z.object({ kind: z.enum(WALL_KINDS), target: z.string() })),
			/** Written names that have no address now. */
			unknown: z.array(z.string()),
			/** Containers the rules cannot hold, and why: on the network of the server, in that of a container of another app, on a network that is no bridge. */
			problems: z.array(
				z.object({
					kind: z.enum(WALL_KINDS),
					target: z.string(),
					container: z.string(),
					reason: z.enum(['host', 'shared', 'driver'])
				})
			),
			/** What was refused in the last day. */
			refused: z.array(
				z.object({
					kind: z.enum(WALL_KINDS),
					target: z.string(),
					address: z.string(),
					port: z.number().int(),
					proto: z.enum(['tcp', 'udp']),
					/** It was another service of this server, or another container on the panel's network. */
					near: z.boolean(),
					/** Whose address that was, for a container. */
					container: z.string().nullable()
				})
			)
		})
	},
	/**
	 * Who listens on a TCP port of this server: how many sockets, and the accounts of those that no
	 * pm2 process of these names, nor what it started, holds.
	 */
	'net.listener': {
		params: z
			.object({ port: z.number().int().min(1).max(65535), names: z.array(pm2Name).max(100) })
			.strict(),
		result: z.object({ listening: z.number().int(), strangers: z.array(z.string()) })
	},
	// ---- disk limits (user quota) ---------------------------------------------------------
	'quota.status': {
		// The file system holding /srv/apps: `on` enforces limits; `off` can be switched on with
		// quota.enable; `unsupported` says why not (a container, XFS needing a boot option, a
		// file system without user quota).
		params: z.object({}).strict(),
		result: z.object({
			mount: z.string(),
			fstype: z.string(),
			tools: z.boolean(),
			state: z.enum(['on', 'off', 'unsupported']),
			reason: z.enum(['container', 'xfs', 'fstype']).optional()
		})
	},
	'quota.enable': {
		// Job: installs `quota`, adds journaled user quota to the mount's fstab line (backup kept,
		// restored if the remount refuses), remounts, quotacheck, quotaon; streams `log`.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'quota.set': {
		// Hard block limit of a user; null removes it.
		params: z
			.object({
				user: unixName,
				limitMb: z
					.number()
					.int()
					.min(1)
					.max(64 * 1024 * 1024)
					.nullable()
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'quota.usage': {
		/**
		 * `settled: false`: what the kernel counts now, without first forcing everything written to the
		 * disk. The page and a limit that is being set want the exact figure; the rule of every five
		 * minutes does not need the whole file system flushed for it.
		 */
		params: z.object({ settled: z.boolean().optional() }).strict(),
		result: z.object({
			users: z.record(z.string(), z.object({ usedKb: nonNeg, limitKb: nonNeg, files: nonNeg }))
		})
	},
	/**
	 * The devices' traffic alone, for the look of every five minutes: one program. `vpn.status`
	 * answers the page and starts five (the link, the DNS unit, both firewalls).
	 */
	'vpn.peers': {
		params: z.object({}).strict(),
		result: z.object({
			active: z.boolean(),
			peers: z.array(peerStatus).max(VPN_MAX_DEVICES * 2)
		})
	},
	'vpn.status': {
		params: z.object({}).strict(),
		result: z.object({
			/** `wg` and dnsmasq are on the server. */
			installed: z.boolean(),
			/** The wg0 interface is up. */
			active: z.boolean(),
			/**
			 * Something of the VPN is on the server (its configuration, interface or DNS); false only
			 * when nothing is. Older agents leave it out.
			 */
			configured: z.boolean().optional(),
			/** A wg0 the panel did not make is there; nothing else of this answer speaks of it. */
			foreign: z.boolean().optional(),
			dnsActive: z.boolean(),
			port: z.number().int().nullable(),
			/**
			 * Packets the firewall let in on the VPN port since boot (its ufw rule's counter); null
			 * where it cannot be read. 0 with a device that never connected: nothing reaches the
			 * server, so a firewall in front of it (the provider's) or a wrong address is to blame.
			 */
			portPackets: nonNeg.nullable().optional(),
			peers: z.array(peerStatus).max(VPN_MAX_DEVICES * 2),
			/**
			 * Guarded ports that are not closed right now: a rule in force is missing or comes too
			 * late, in the host's firewall or in Docker's chain, over IPv4 or IPv6. The agent keeps
			 * trying to set Docker's. Older agents leave it out, and looked at Docker's alone.
			 */
			unguarded: z
				.array(z.object({ port: z.number().int(), proto: z.enum(['tcp', 'udp']) }))
				.max(2000)
				.optional(),
			/** Ports that are closed, but to a device a rule lets in as well. */
			shut: z
				.array(z.object({ port: z.number().int(), proto: z.enum(['tcp', 'udp']) }))
				.max(2000)
				.optional(),
			/** Ports are guarded and the host's firewall is off: its rules stand in files only. */
			firewallOff: z.boolean().optional(),
			/** False when the record of the guards or a chain cannot be read: nothing can be said. */
			guardsKnown: z.boolean().optional()
		})
	},
	'vpn.install': {
		// Job: installs wireguard-tools and dnsmasq-base (the binary, no service of its own); streams `log`.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'vpn.apply': {
		/**
		 * Brings the server to this state: the wg0 interface with these devices (or down), the
		 * private DNS, and the guards that keep VPN-only ports closed to everything but the devices
		 * a rule lets in (ufw allows per device ahead of a deny; for a published container port the
		 * same in DOCKER-USER for IPv4 and IPv6, plus the ufw pair for the docker-proxy path). The
		 * guards stay
		 * while the VPN is off: a VPN-only service is then closed, never open. The keys travel in the
		 * frame only: the agent writes them to root-only files, never to argv or a log.
		 */
		params: z
			.object({
				enabled: z.boolean(),
				privateKey: wgKey,
				address: ipv4,
				subnet: vpnSubnet,
				port: z.number().int().min(1).max(65535),
				peers: z
					.array(z.object({ publicKey: wgKey, presharedKey: wgKey, address: ipv4 }).strict())
					.max(VPN_MAX_DEVICES),
				dns: z
					.object({
						enabled: z.boolean(),
						names: z.array(z.string().regex(/^(\*\.)?[a-z0-9.-]{1,253}$/)).max(1000)
					})
					.strict(),
				guards: z
					.array(
						z
							.object({
								port: z.number().int().min(1).max(65535),
								proto: z.enum(['tcp', 'udp']),
								/**
								 * `docker`: a container's own published port, which cannot be closed without
								 * Docker's chain; `host`: any other. Both are closed in ufw and, where Docker
								 * runs, on its path (DOCKER-USER) too.
								 */
								via: z.enum(['host', 'docker']),
								/** The VPN addresses let in; null: every device on wg0. */
								devices: z.array(ipv4).max(VPN_MAX_DEVICES).nullable()
							})
							.strict()
					)
					.max(500)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), active: z.boolean() })
	},
	'vpn.remove': {
		// Stops and removes wg0, the private DNS and every guard (the VPN is taken out entirely).
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fail2ban.install': {
		// Job: apt install + /etc/fail2ban/jail.d/atc.local for sshd on the live port; streams `log`.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fail2ban.set': {
		// Starts it and turns it on at boot, or stops it and keeps it off; jail.local and the
		// package stay, so turning it on again needs no install.
		params: z.object({ active: z.boolean() }).strict(),
		result: z.object({ ok: z.literal(true), active: z.boolean() })
	},
	'fail2ban.config.set': {
		params: fail2banConfig.strict(),
		/** `notUnbanned`: addresses now on the ignore list whose ban could not be lifted. */
		result: z.object({ ok: z.literal(true), notUnbanned: z.array(z.string()).default([]) })
	},
	'fail2ban.ban': {
		params: z
			.object({
				jail: z.string().regex(/^[a-z0-9_-]{1,40}$/),
				ip: ipAddress,
				unban: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	}
} as const;
