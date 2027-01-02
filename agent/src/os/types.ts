// What an operating system has to answer for. Everything the agent needs from a distribution goes
// through this contract; the ops never name a package manager, a firewall or a path of one system.
// Adding a system: docs/YENI-ISLETIM-SISTEMI.md.
//
// Taken for granted everywhere, so not part of the contract: Linux with systemd (systemctl,
// journalctl, timedatectl, hostnamectl, localectl), OpenSSH, shadow-utils and util-linux.
import type { PackagedId } from '../../../src/lib/shared/deps.ts';
import type { PhpVersion } from '../../../src/lib/shared/php.ts';
import type { OsRelease } from './release.ts';
import type { FirewallRule, OpParams, OpResult } from '../../../src/lib/shared/agent/ops.ts';

/** Runs one command of a job and fails when it fails; where its output goes is the caller's choice. */
export type Step = (
	cmd: string,
	args: readonly string[],
	opts?: { timeoutMs?: number; env?: Record<string, string> }
) => Promise<void>;

export type PackageUpdate = OpResult<'packages.updates'>['packages'][number];

/** A package an upgrade of everything left as it is, and why. */
export type KeptBack = { name: string; reason: 'held' | 'removal' | 'deferred' };

export interface PackageManager {
	/** Its name as an administrator knows it ("apt"). */
	readonly name: string;
	/** Reads the package lists of the repositories again. */
	refresh(step?: Step): Promise<void>;
	/** Installed version of each name; a name that is not installed is left out. */
	installed(names: readonly string[]): Promise<Map<string, string>>;
	/** Newest known version of each name; null when no repository has it. */
	candidates(names: readonly string[]): Promise<Map<string, string | null>>;
	updates(): Promise<PackageUpdate[]>;
	/**
	 * Changes whenever the answer of `updates` may have: while it is the same, the last answer is
	 * given again without asking the package manager. Null when it cannot be told.
	 */
	stamp?(): Promise<string | null>;
	/** A package installed this file: it is the distribution's, not the administrator's. */
	ownsFile(path: string): Promise<boolean>;
	/** Never asks a question and keeps configuration files that were changed by hand. */
	install(names: readonly string[], step: Step, opts?: { recommended?: boolean }): Promise<void>;
	/** Takes the packages away with their settings. */
	remove(names: readonly string[], step: Step): Promise<void>;
	/**
	 * Everything, or only `names`; resolves with the number of packages replaced and, for
	 * everything, with the packages that were left as they are. The upgrade is a
	 * run of its own (detached.ts): `signal` ends the reading, not the upgrade. With `attach` nothing
	 * is started: the upgrade that runs (or has just ended) is read on from line `after`.
	 */
	upgrade(
		names: readonly string[] | undefined,
		run: { onLine: (line: string) => void; signal: AbortSignal; attach?: { after: number } }
	): Promise<{ upgraded: number; keptBack: KeptBack[] }>;
	/** Whether an upgrade started here is still running. */
	upgrading(): Promise<boolean>;
}

export interface Firewall {
	/** Its name as an administrator knows it ("ufw"). */
	readonly name: string;
	readonly unit: string;
	status(): Promise<Omit<OpResult<'firewall.status'>, 'sshPorts' | 'tool'>>;
	/**
	 * Lets SSH on every one of `sshPorts` and the web ports 80 and 443 in BEFORE it starts to refuse, or the
	 * administrator is locked out. Rules that already cover a port are not doubled.
	 */
	enable(sshPorts: readonly number[]): Promise<void>;
	disable(): Promise<void>;
	/** Lets a TCP port in. */
	allow(port: number, comment: string): Promise<void>;
	/**
	 * Adds a rule where it takes effect. `inFront`: one that stays before it and goes on deciding for
	 * some of its ports.
	 */
	add(
		rule: OpParams<'firewall.rule.add'>
	): Promise<{ inFront: { to: string; action: string } | null }>;
	/** By the number that `status` gave it, checked against the rules of this moment. */
	remove(num: FirewallRule['num']): Promise<void>;
	/**
	 * Everything `restore` needs to bring the firewall back to this moment: on or off, its rules in
	 * their order, what it does with the rest. Taken before a change that can shut somebody out.
	 */
	snapshot(): Promise<unknown>;
	/** The firewall as `snapshot` saw it; what the panel itself keeps there (`setTagged`) as it is now. */
	restore(snapshot: unknown): Promise<void>;
	/** The rules last set with `tag`; null when that is not known. */
	tagged(tag: string): Promise<TaggedRule[] | null>;
	/**
	 * Works while the firewall is off too: what it holds is in force once it is turned on.
	 * Replaces every rule carrying the comment `tag` with `rules`. `first` rules go to the top, in
	 * the given order, ahead of anything the administrator added (a guard that closes a port must
	 * win over a broader allow).
	 */
	setTagged(tag: string, rules: readonly TaggedRule[]): Promise<void>;
	/**
	 * The rules for what comes in as they are in force, in the form of `iptables -S`. `v6` is null
	 * where nothing comes in over IPv6. null when they cannot be read. With what a packet meets
	 * before them; `own`: only the rules this firewall keeps for the user, which `setTagged` can mend.
	 * A chain of its own that lets a packet in is written as ACCEPT.
	 */
	inputRules(
		own?: boolean
	): Promise<{ active: false } | { active: true; v4: string; v6: string | null } | null>;
	/** Packets the rules for this UDP port have let in so far; null when they cannot be read. */
	packets(port: number): Promise<number | null>;
}

export type TaggedRule = {
	action: 'allow' | 'deny';
	port: number;
	proto: 'tcp' | 'udp' | 'any';
	/** Only traffic coming in on this interface. */
	iface?: string;
	/** Only traffic from this address. */
	from?: string;
	first?: boolean;
};

/** Security patches that the system installs by itself once a day. */
export interface AutoUpdates {
	state(): Promise<Omit<OpResult<'system.settings'>['autoUpdates'], 'rebootRequired'>>;
	setEnabled(enabled: boolean): Promise<void>;
	/** Must not start a run right away when the chosen time is already over today. */
	setSchedule(schedule: OpParams<'system.setPatchTime'>): Promise<void>;
	/** Past runs, newest first. */
	runs(): Promise<OpResult<'system.patchRuns'>['runs']>;
}

export interface Locales {
	/** Makes an installed locale the language of the system. */
	use(locale: string): Promise<void>;
	/** Every UTF-8 locale that can be made on this system. */
	supported: () => Promise<string[]>;
	/** Makes one that is not installed yet. */
	generate(locale: string): Promise<void>;
}

export type SupportDates = Pick<
	OpResult<'system.settings'>['identity'],
	'supportEnd' | 'extendedSupportEnd' | 'extendedSupportName'
>;

export type PhpBefore = {
	/** The administrator runs it as a service: nothing of it is ever removed. */
	foreign: boolean;
	packages: string[];
	/** Its service was masked already: that is not taken back. */
	masked: boolean;
};
/** Whose the web server beside PHP is, asked before the first version is installed. */
export type NginxBefore = { installed: boolean; masked: boolean };
/** PHP in several versions side by side, for hosted apps. */
export interface PhpPackages {
	/** The exact release of each of these versions that is installed. */
	releases(versions: readonly PhpVersion[]): Promise<Map<PhpVersion, string>>;
	/** With the web server that serves the files; no service of either is left running. */
	install(version: PhpVersion, step: Step, log: (line: string) => void): Promise<void>;
	/** Whose the packages of a version are, asked before the panel's are installed. */
	before(version: PhpVersion): Promise<PhpBefore>;
	/** The same for nginx. */
	nginxBefore(): Promise<NginxBefore>;
	/** `before`: what was there before the panel's packages stays. */
	remove(
		version: PhpVersion,
		step: Step,
		before: Pick<PhpBefore, 'packages' | 'masked'>
	): Promise<void>;
	/** Writes down or takes back that the system's own patches cover PHP too. */
	patch(on: boolean): Promise<void>;
	/**
	 * The last version is gone: the system no longer asks where they came from. `nginx`: null when
	 * nobody wrote down whose it is; then it stays.
	 */
	forget(step: Step, nginx: NginxBefore | null): Promise<void>;
}

export interface Platform {
	/** `ID` of /etc/os-release. */
	readonly id: string;
	/** `VERSION_ID`s the installer accepts; install.sh holds the same list (compared by a test). */
	readonly versions: readonly string[];
	readonly packages: PackageManager;
	/**
	 * Package names behind the panel's dependencies. The first one installed counts; the first one
	 * is what gets installed. Null: this system does not need it.
	 */
	readonly packageNames: Readonly<Record<PackagedId, readonly string[] | null>>;
	/** Everything fail2ban needs to read the journal. */
	readonly fail2banPackages: readonly string[];
	/** WireGuard's tools and dnsmasq's binary (no service of its own) for the private DNS. */
	readonly vpnPackages: readonly string[];
	/** The program that sets what the apps may reach. */
	readonly wallPackages: readonly string[];
	/** Adds Docker's own repository and installs the engine with buildx and compose. */
	installDocker(step: Step, log: (line: string) => void): Promise<void>;
	/** Null: apps cannot run on PHP here. */
	readonly php: PhpPackages | null;
	readonly firewall: Firewall;
	/** Null: the system has none the panel can manage; the page says so. */
	readonly autoUpdates: AutoUpdates | null;
	/** Null: only the installed locales can be chosen. */
	readonly locales: Locales | null;
	readonly ssh: {
		readonly unit: string;
		readonly socket: string | null;
		/** The folder sshd wants to exist even for reading its settings. */
		readonly runtimeDir: string;
	};
	/** Members may use sudo. */
	readonly adminGroup: string;
	/** Login accounts its cloud images come with; never created or deleted by the panel. */
	readonly reservedUsers: readonly string[];
	rebootRequired: () => Promise<boolean>;
	supportDates(release: OsRelease): Promise<SupportDates>;
}
