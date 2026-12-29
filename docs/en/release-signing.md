# Release signing

Every ATC Server release package (`atc-server-<version>.tar.gz`) is published with two files next to it:

- `.sha256`: the package's digest.
- `.sig`: the publisher's signature (OpenSSH `ssh-keygen -Y sign`).

The installation script (`install.sh`) and the panel's own update verify both. If one is missing or does not match, the package is not installed. 1.29.0 and earlier are unsigned. These releases cannot be installed with `install.sh --release`.

## Who signs the package

GitHub Actions builds and signs the package (`.github/workflows/release.yml`). When a `v*` tag is pushed, the workflow does the following, in order:

1. It checks that the tag belongs to a commit on the `main` branch.
2. It waits for the CI run of that commit to end successfully with all its steps. It does the same for the phone tests that run with the iPhone browser engine (WebKit). A commit that has not passed either of the two is not signed (`scripts/ci-passed.sh`).
3. It checks the release number and the CHANGELOG section.
4. It builds the package, writes its SHA-256 digest and signs it with the active key.
5. It verifies the signature with the public key list in the repository and publishes the release.

The active key's private half is in the secret value of the repository's GitHub environment named `release`. Only `v*` release tags can enter this environment. A workflow that runs on another branch cannot read the key.

The environment also asks for an **approval**: the workflow does not start, and does not see the key, until the owner of the repository approves it. The checks above stand in files of the tagged commit itself, and somebody who gained write access could take them out. `scripts/release.sh --publish` gives the approval for the tag it pushed itself, after it read that the tests passed. This protects against a stolen token that may only write to the repository. It does not protect against somebody who took over the whole GitHub account.

These settings are on GitHub, not in the repository. Before every tag, `scripts/release.sh` reads the real settings from GitHub with `node scripts/release-guards.mjs`, and makes no release if one of these does not hold:

- an approval is asked for, and administrators cannot pass over it;
- only `v*` tags enter the environment, and the signing key is in that environment alone;
- release tags cannot be moved or deleted, and nobody is exempt from this rule;
- the token of a workflow may only read by default.

**A known limit:** whoever pushes the tag can approve it too. GitHub's "Prevent self-review" setting closes this, but it needs a second account to approve; with one account no release could be made. The script says so at every release. Turn the setting on when a second person or account is added.

The private half of the backup key is **not** kept on GitHub. It is in a file that the publisher keeps themselves (an offline disk or a password vault). This way, someone who takes over the GitHub account has not also taken the key that will be used after the key change.

## Withdrawing a faulty release

If a release came out that passed the health check but does harm, the release is marked as a pre-release on GitHub to stop it from being offered to servers:

```
gh release edit v1.2.3 --prerelease
gh release edit v1.2.2 --latest
```

- Panels do not offer pre-releases (unless it is turned on in the settings). At the next check, they see the previous sound release as the newest.
- The installation command also downloads GitHub's "latest" release, so new installations are made with the sound release.
- Servers that have moved to that release do not go back by themselves. The fix is published as a new release with a higher number.
- The release is not deleted and its tag is not moved. The signed package stays as it is.

## The key list

The `install/release-signing.pub` file comes with every release and lists two keys:

```
# active: RELEASE_SIGNING_KEY
atc-server-release namespaces="atc-server-release" ssh-ed25519 …
# next: RELEASE_SIGNING_KEY_NEXT
atc-server-release namespaces="atc-server-release" ssh-ed25519 …
```

- **active:** the key that signs the releases. The comment line gives the name of the secret value that holds its private half.
- **next:** the backup key. Servers already trust it, but nothing is signed with it yet. The name in the comment line is the name of the secret value it will be written to when the key becomes active.

An installation trusts every key in the list of its own release. On a first installation, the copy inside `install.sh` is used. A test makes sure that this copy stays the same as the file.

## Key rotation

If the active key is lost, taken over or expired:

```
node scripts/release-key.mjs --rotate --next-key <file of the backup key> --key-file <file of the new backup>
```

This command:

- checks that the file you gave is the backup key in the list, writes its private half to the `release` environment and makes it active;
- creates a new backup key and writes it to the new file you gave with `--key-file` (with permissions that only you can read, outside the repository);
- takes the retired key out of the list and writes the command that will delete its secret value after the release is published;
- updates the `install/release-signing.pub`, `install.sh`, `README.md` and `docs/en/installation.md` files.

If the backup key's file is lost or has come into someone else's hands, `--replace-next --key-file <new file>` creates a new backup without touching the active key.

The command looks at the key list of the last published release. If the backup key that will become active is not in that list, it stops without changing anything. So a second rotation cannot be made before one is published. If it were, a key that no server knows would become active. When a release is published, the signatures are also verified separately against the list of the previous release.

The change is published with an ordinary release. This release is signed with the new active key, that is, with the old backup key that servers already trust. This way:

- Every server on the previous release installs this release without a problem.
- After it installs, it trusts only the new list. It no longer accepts a package signed with the retired key.

As servers update from release to release, the key chain is never broken.

Important points:

- **A key that has been taken over:** the attacker can sign with that key until the servers move to the release in which the key change was published. For this reason, the change must be published at once with a release.
- **Losing both keys:** servers cannot move to the new keys by themselves. The new `install.sh` must be run by hand. This script carries the new list inside it.
- **A very old server:** a server that has missed two or more key changes in between does not yet trust the signing key of the latest release. Updating from the panel solves this by itself (see below).

## Missed key changes

The **Start update** button in the panel wants to install the latest release. If the server does not trust that release's signing key, the update does not stop. It goes through the releases in between:

1. It reads the whole release list in the repository (for a private repository, with the token saved in the panel). 1.43.1 and earlier read only the last hundred releases. From there you move on by hand with the newest `install.sh`.
2. Among the releases between the server's release and the target, it chooses the newest one that is signed with a key the server trusts. Drafts, pre-releases (unless it is turned on in the settings) and releases that lack a `.sha256` or `.sig` file are not chosen.
3. It installs this in-between release like an ordinary update: SHA-256 and signature check, trial run, switch, health check and, if needed, rollback.
4. The in-between release that was installed carries the next key in its list. The update moves to the next step with the same check, and goes on until it reaches the target.

Every step is a complete update and is verified on its own. The update log shows which step you are on (`Step 1: 1.3.0 -> 1.4.0`).

If a step fails, the server stays on the running release from before that step. Pressing the **Start update** button again continues the walk from that release. The steps that were completed are not repeated. The same applies after a power failure.

If there is no release in between that is signed with a trusted key (for example, if both keys were lost together), nothing is installed. In this case the new `install.sh` is run by hand.

This feature works from the release that brought it. A server older than that is updated one by one to the first release after each key change, up to this release.

On a first installation, `--init` is used to create both keys at once, and `--add-next` is used to add a backup while only the active key exists. Both ask for `--key-file`.

## Tests that run before and after a release

- **Before the release, blocking:** All of CI (unit and browser tests, installation, update, rollback, real backup and restore). If one is red, the release is not signed. On the server that makes the release, installation and an idle resource measurement are also done.
- **Long tests, currently off:** Not run since 2026-12-24. Until they are turned on again, a release does not count as having passed them. When they are on, they run after the release and do not stop it: installation on five operating systems and two architectures, an hour of load with 1 GB of memory, real backup and restore tests on arm64, a short load test and ten minutes of load with 1 GB of memory. It takes about an hour and a half. A security fix is not held back for it. The load test and the ten-minute memory test are also written to run every night.
- The "Long tests" line at the end of the release notes shows the result while these tests are on: first "running", then "passed" or "failed". Only the note changes. The release's files do not change.
- If a long test fails, the cause is found and fixed in the next release, or it is shown that the test was wrong. If a bug that stops the server or loses data turns up, the release is withdrawn by the way above.
