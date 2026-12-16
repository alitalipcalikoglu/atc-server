# Remote disks (phase 19)

Checked 2026-12-17 against the official documentation and tried on Ubuntu 22.04 arm64.

| Kind | Mounted with | Why |
| --- | --- | --- |
| SMB | kernel `cifs`, package `cifs-utils` | native, reconnects by itself |
| NFS | kernel `nfs`, package `nfs-common` | native; `soft` so that a dead server ends in an error |
| SFTP, S3, WebDAV | `rclone mount`, pinned official 1.76.1, package `fuse3` | one tool with a write cache, passwords and host key checks; Ubuntu ships 1.53 |

- `sshfs` is not used: its man page says that `password_stdin` and `reconnect` exclude each other.
- One `atc-disk-<name>.service` per disk. `Type=oneshot` with `RemainAfterExit` for the kernel mounts (a `.mount` unit has no `Restart=`), `Type=notify` for rclone (documented in `rclone_mount.md`, "systemd"). `Restart=` every 30 s without a start limit; nothing is ordered after the unit except the end of `multi-user.target`.
- Secrets: `credentials=` file (mount.cifs(8)), `rclone.conf` with obscured passwords; directory 0700, files 0600. Obscuring is not encryption, the file mode is the protection.
- SFTP host keys are read once with `ssh-keyscan` and kept (`known_hosts_file`); a server with a new key is refused until the disk is removed and added again.
- The empty mount folder gets `chattr +i`: while the disk is away even root cannot write to the local disk under it.
- rclone writes go through `--vfs-cache-mode writes` (at most 5 GB, 1 GB kept free). Files that wait for their upload are the `"Dirty": true` entries below `vfsMeta`; the address cannot be changed while there are any.
- `nfs-common` starts `rpcbind` on every address; a client of version 4, or of version 3 with `nolock`, does not need it, so it is switched off after the installation.
- `statfs` on a dead server blocks: the state is read with a TCP connection first and `stat -f` in a child with a time limit. A write to a dead NFS server fails after about two minutes.
- Containers get the folder as it was when they started (private mount propagation): restart them after the disk is mounted.
- rclone reports 1 PiB when a server does not tell its size; shown as "not available".

Sources: <https://rclone.org/commands/rclone_mount/>, <https://rclone.org/sftp/>, <https://rclone.org/s3/>, <https://rclone.org/webdav/>, man pages mount.cifs(8), nfs(5), sshfs(1), systemd.mount(5), systemd.service(5), <https://docs.docker.com/engine/storage/bind-mounts/>.
