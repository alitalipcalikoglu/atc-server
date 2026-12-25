# System notes found while building (2026-12-20 – 2026-12-25)

What the project learned about the systems it runs on, by measuring or from their manuals, and where
the code relies on it. Written down after the audit of 2026-12-23 found it only in commit messages.

## A disk that does not answer holds a thread

`statfs` on a network mount whose server is gone does not return. Node runs file system calls on a
pool of four threads, so four such questions stop every file operation of the process. The agent
therefore asks network disks through a process, asks one question per disk at a time and gives local
ones at most two threads (`src/lib/shared/node/disk-ask.ts`).

## systemd start limits

A unit started too often within `StartLimitIntervalSec` (10 s by default, `StartLimitBurst` 5) is
refused with "start request repeated too quickly" and stays `failed` until `reset-failed`. Restarts
asked for by an administrator count too: several SSH settings saved in a row locked `ssh.service`
out on Ubuntu 24.04 (fixed in 1.62.1). Manual: `systemd.unit(5)`.

## Release signatures with ssh-keygen

`ssh-keygen -Y sign` and `-Y verify` sign files with an Ed25519 key; every supported system has the
program. Verification needs an allowed-signers file, an identity (`-I`) and a namespace (`-n`), and
reads the signed file from stdin. Two keys are trusted at a time so that one can be replaced
(`docs/surum-imzasi.md`). Manual: `ssh-keygen(1)`.

## Registry accounts

`docker login` keeps credentials in `config.json` in base64, not encrypted. The panel keeps them
encrypted and the agent writes them to a folder of its own that only root reads, passed as
`DOCKER_CONFIG`; root's own logins are not touched. The folder is left out of backups
(`src/lib/shared/sensitive-paths.ts`).

## Git LFS

A clone without the `git-lfs` program succeeds and leaves pointer files (about 130 bytes, first line
`version https://git-lfs.github.com/spec/v1`) in place of the content. A deploy has to look for them
rather than trust the exit code of `git clone`. Specification:
https://github.com/git-lfs/git-lfs/blob/main/docs/spec.md
