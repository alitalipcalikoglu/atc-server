# App disk limits (phase 28)

Date: 2026-12-18. How a per-app disk limit is enforced, and where it cannot be.

## Mechanism: user quota of the kernel

Every app runs as its own system user (`app-<id>`), and its files (releases, `shared/`, logs) are
owned by that user under `/srv/apps/<id>`. A hard **block limit per user** on the file system that
holds `/srv/apps` caps all of them at once. Once the user is at the limit, writes fail with
`EDQUOT` ("Disk quota exceeded"). The panel's deploy diagnosis recognises this error and tells it
apart from a full disk (`ENOSPC`).

- `setquota -u <user> 0 <hard-KiB> 0 0 <mount>` sets the hard block limit. `0` removes it.
  Source: setquota(8), quota-tools 4.06.
- `repquota -u -O csv <mount>` gives one row per user: `BlockUsed` and `BlockHardLimit` in KiB.
  Source: repquota(8).
- Usage written a moment ago shows up only after it reaches the disk, because of ext4 delayed
  allocation. `sync -f <mount>` runs before every read. This was verified on a test image: usage
  read 4 KiB right after a 10 MiB write and 10240 KiB after `sync`.

## ext4: journaled quota without a reboot

ext4 has two ways to keep quota:

- **The `quota` feature** stores quota in hidden inodes. `tune2fs -O quota` needs the file system
  unmounted, which is impossible for `/` on a running server. Source: ext4(5), tune2fs(8).
- **Journaled quota files**: `usrjquota=aquota.user,jqfmt=vfsv1`. These can be added with
  `mount -o remount` on a mounted file system. Then `quotacheck -ucm` builds `aquota.user` from
  what each user owns now, and `quotaon -u` starts enforcing. Source: the kernel's ext4 admin
  guide (Documentation/admin-guide/ext4.rst, `usrjquota`/`jqfmt` options), quotacheck(8),
  quotaon(8).

The panel uses the second way. Its job does these steps in order:

1. Install the `quota` package (same name on Debian and Ubuntu).
2. Add the two options to the mount's line in `/etc/fstab`. The old file is kept as
   `/etc/fstab.atc-<ms>`, and only the options field of that one line changes.
3. Run `findmnt --verify --tab-file /etc/fstab`.
4. Run `mount -o remount,<options> <mount>`. If the verify or the remount fails, the old fstab is
   put back.
5. Run `quotacheck -u -c -m <mount>` (minutes on a large disk).
6. Run `quotaon -u <mount>`.

At boot, systemd's fstab generator sees `usrjquota=` and pulls in `systemd-quotacheck.service` and
`quotaon.service` for that mount, so the setting survives a restart. Source:
systemd-fstab-generator(8), systemd-quotacheck.service(8).

Verified on the demo VM (Ubuntu 22.04, ext4 `/`, kernel 5.15) on 2026-12-18. The job ran from the
panel, `quotaon -p` reported user quota on, and a 2 GB limit on one app showed 721 MB used. `du`
on the app directory said 709 MB; the difference is block rounding.

## Where it is not offered

`quota.status` reports `unsupported` with a reason, and the UI says it in words:

- **container** (`systemd-detect-virt -c`): the root cannot be remounted with quota options. This
  is what `test:os` sees in its Docker systems; it asserts the refusal and an unchanged fstab.
- **xfs**: user quota (`uquota`) can only be switched on at mount time. For `/` that means
  `rootflags=uquota` on the kernel command line and a reboot. The panel does not edit the boot
  loader.
- **other file systems** (btrfs and zfs have their own mechanisms, overlay and tmpfs have none):
  the message names the file system.
- **The mount is not in `/etc/fstab`**: the option would be lost at the next boot, so the job
  refuses.

## Panel behaviour

- The limit is optional, entered in MB or GB, and stored in MiB (`app.disk_limit_mb`, null = none).
- Saving a limit while quota is off is refused at the field, with a pointer to Server › Disks.
- A limit below current usage is allowed, with a warning under the field.
- The overview shows a usage bar for apps with a limit. A notice appears at 80 % and turns critical
  at 95 %.
- Notification `app.disk`: a warning from 80 %, critical from 95 %, closed at 75 % (the same 5-point
  hysteresis as `disk.high`). Checked every 5 minutes.
- Docker containers, databases and static sites get no limit. Their files belong to other users
  (dockerd, the database engine, caddy), and the server-wide disk alert (`disk.high`) covers them.
