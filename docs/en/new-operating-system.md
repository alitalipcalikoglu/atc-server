# Adding a new operating system

The panel asks for everything that is particular to the operating system from a single place: `agent/src/os/`. The package manager, the firewall, automatic security patches, languages and the Docker repository are each a **driver**. Each operating system is a single **profile** file that chooses these drivers. The panel's interface and the rest of the agent do not know which system they run on.

| File | Content |
| --- | --- |
| `types.ts` | The contract: everything an operating system must answer (`Platform`) |
| `index.ts` | The list of supported systems (`PLATFORMS`) and finding the system that is running |
| `ubuntu.ts`, `debian.ts` | Profiles |
| `sury.ts` | The repository and packages of the PHP versions, shared in the Debian family |
| `sshd.ts` | The SSH server: reading settings and restarting, shared on every system |
| `apt.ts`, `ufw.ts`, `unattended-upgrades.ts`, `locale-gen.ts`, `distro-info.ts` | The drivers of the Debian family |
| `os.test.ts` | The shared tests that every profile must pass |
| `check.ts` | The conformance check on a real machine (`--check-os`) |

## Prerequisites

The following are assumed on every system and are not part of a profile: systemd (`systemctl`, `journalctl`, `timedatectl`, `hostnamectl`, `localectl`), glibc, OpenSSH, the `useradd` family and util-linux. A distribution that does not use systemd or glibc (such as Alpine) cannot be added with this structure.

## Steps

1. **Profile:** create `agent/src/os/<id>.ts`. `id` is the `ID` value in `/etc/os-release`. If there is a suitable driver, use it. If there is not, write a new driver file that implements the interface in the contract (such as `dnf.ts`, `firewalld.ts`). TypeScript shows every answer you leave out when you build.
2. **List:** add the profile to the `PLATFORMS` array in `index.ts`.
3. **Installation script:** in the "operating system" section of `install.sh`, add a line with the same `id`: the supported versions and the functions that install the packages and Caddy. The version list must be the same as the one in the profile. A test compares them.
4. **Tests:** `npm run test:unit`. `os.test.ts` tests the new profile by itself. For the output parsers of the new driver, write separate tests with real output.
5. **Clean system test:** `npm run test:os -- debian:13` (needs Docker). It opens the system in a clean container, installs the panel and really makes all the changes that are particular to the system. Then it uses the panel's features (sites, apps, GitHub projects, databases, Docker, backup), restarts the system and looks at all of them again. This part (`scripts/os-test/features.mjs`) is the same on every system. One system takes about 10 minutes. If the new system has a package manager other than `apt`, `scripts/os-test/Dockerfile` is also adapted.
6. **A real machine:** install on a clean virtual machine and run the conformance check. It changes nothing:

   ```bash
   sudo /opt/atc-server/runtime/node/bin/node /opt/atc-server/current/build-agent/agent.mjs --check-os
   ```

   All the lines must be `OK`. The installation script also runs the same check itself at the end.
7. **Manual test:** try the actions that make changes from the panel: package update, Docker and fail2ban installation, turning on the firewall (the SSH connection must not drop), the SSH port, the automatic patch time, the system language, adding a remote disk.
8. **Documents:** write the system in the "Supported operating systems" table in the README and in the requirements in `docs/en/installation.md` only after the test has passed, with the environment and the date it was tested.

## Rules

- Writing a distribution's program, file path or name outside `agent/src/os/` is forbidden. `npm run lint` refuses it with the `os-specific` rule. Panel texts do not contain a distribution name either. If a name is needed, it is given as a parameter.
- A profile does not stand in for the system it resembles: `ID_LIKE` is not used. On a system that was not tested, the installation stops before it starts.
- A feature that does not exist is given as `null` (`autoUpdates`, `locales`, unused packages). It is not imitated.
- The firewall driver must open the SSH, 80 and 443 ports before it starts cutting connections.
