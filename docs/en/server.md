# Server

The **Server** page shows and manages the machine itself. The sections are in the order of the tabs on the page.

## Overview

CPU, memory, disk and network use stream live. The charts below show the last hour, 24 hours, 7 days or 30 days. If measurements are kept for longer than 30 days, 90 days and 1 year can also be chosen (**Settings › Maintenance**).

The **What this server hosts** card on the panel's first page sums up the state of your apps, the watched addresses and the last backup. Each line leads to its own page.

The **ATC Server footprint** card tells you how much of the resources of this server the panel and the agent use. The apps you host are not counted in this number.

## Disks

**Server › Disks** shows how full the local disks are, the disk limits of apps and the remote disks.

### Adding a remote disk

You can mount SMB (Windows, NAS), NFS, SFTP, S3 compatible storage and WebDAV. The disk appears in the `/mnt/<name>` folder. The name does not change later.

1. In the **Add remote disk** window, choose the type and write the address and the sign-in details. The packages that are needed are installed on first use.
2. The panel tests the connection before it saves. If it cannot connect, nothing changes.
3. Stacks, store apps and containers made in the panel cannot use this folder. If a container that you started in the terminal uses it, restart that container after the disk is mounted.

What you need to know:

- **Do not use it for database and app data.** Data can be damaged when the network drops. It is suitable for a backup repository and for archives.
- **For SFTP, you are asked to confirm the server.** The first time you add it, the panel shows the fingerprint of the other server and the command that shows it on that server. If they are the same, send the form again. If they are different, do not add the disk: another server may be in between. If the fingerprint changes later, the disk is not mounted.
- **A file written to SFTP, S3 and WebDAV first comes down to this server**, then it is uploaded. For big copies, the server's own disk also needs room. You can limit the upload speed in the disk's settings.
- **In the address of WebDAV and S3**, do not write a user name, a password or anything that starts with `?`: read-only accounts see the address too. These have fields of their own. A disk that was added like this before goes on working, and its address is shown without the secret part. For an SMB, NFS or SFTP server, write an IPv4 address or a host name; an IPv6 address is valid only in the address of S3 and WebDAV, in square brackets.
- **Removing** deletes only the connection and the saved sign-in details. The remote files stay.
- To make the disk a backup repository: **Backups › Repositories**. Details: [A repository on a remote disk](backups.md#a-repository-on-a-remote-disk).

### Disk limit of apps

The limit is the disk quota given to the app's user. An app that reaches the limit cannot write, and the others are not affected. At the first start, a quota option is added to the `/etc/fstab` file. Docker containers are outside this limit.

### When disk space runs low

If free space is below 5% of the disk (at least 512 MB, at most 3 GB), no backup is taken to that disk. A backup in progress is stopped when it reaches half of this margin. Old backups, restore folders and dumps can still be deleted in this case. What a backup that was cut off halfway wrote is deleted in the first cleanup.

The same rule also applies to uploads, deploys, image downloads, copying and moving to another disk, and the panel update. For jobs whose size is known at the start (upload, copy, update), the room is reserved when they start. For jobs whose size is not known (backup, build, image download), it is watched while they run. This is not a quota: programs outside the panel can still fill the disk, and a job that writes very fast can use a part of the margin until it stops.

The protection looks at **file entries (inodes)** as well as bytes: a disk whose inodes are nearly used up counts as full even if it has free space, because no new file can be created. The Server › Disks table shows how full the inodes are. The disk warning reports whichever is fuller.

Files written to the panel's remote disks (SFTP, S3, WebDAV) wait on the server's own disk (`/var/cache/atc-server/disks`) until they are uploaded. For this reason, for uploading, copying, archiving and extracting on a remote disk, the server's disk is also watched. If the connection is slow, copying goes on by waiting for the uploads.

How cleanup behaves on the disk that holds the backup repository: [When the repository disk is full](backups.md#when-the-repository-disk-is-full).

## Scheduled tasks

**Server › Scheduled tasks** runs commands at set times. The tasks are systemd timers: they run even when the panel is down.

- **Command** runs with `bash` and can have more than one line. The end of the output is kept in the history.
- **If you choose an app**, the task runs as that app's user, in its folder and with its environment variables. When the app is deleted, the task is deleted too.
- **User**: if you can, choose a user that is enough for the job instead of root.
- **When** is written with five fields (minute, hour, day, month, weekday) and follows the server's clock. `30 2 * * 1-5` means 02:30 on weekdays.
- A run that goes over the **time limit** is stopped and counts as failed.
- **Missed run**: if the server is off at that time, and the related option is on, the task runs once when the server starts.
- **A failure** sends a notification. The exit code and the output are visible in the history.

### Hand-written crontab lines

The page also shows the lines it finds in the server's crontab files. **Move to the panel** creates a task with the same schedule and turns the old line into a comment, so the command does not run twice.

### If a task does not run

1. Try it with **Run now…** from the task's menu and look at its output.
2. Exit code 127 means "command not found": the task does not use the `PATH` of your sign-in session. Write the full path of the command.
3. Exit code 126 or "Permission denied": the chosen user has no permission for the file.

### App tasks

- An app's task runs in the release folder where the app runs, with the app's Node version, the `node_modules/.bin` path, the port, the `NODE_ENV` value and the environment variables. When the variables or settings are saved, the tasks are updated too.
- A running task appears in the list with a "Running" badge. "Stop the run…" in the row menu terminates it. When a task is deleted, its run in progress is also stopped.
- The memory ceiling of each task is half of the memory (at least 512 MB). When memory is full, the task is terminated before the backup and the panel.
- If a task cannot be written (its folder does not exist, its time is invalid), only that task is marked "Not written to the server", and the others keep running.
- A task that does not run although its time has come, or whose record cannot be written, is reported with a "task failed" notification.

## VPN

The tab where the WireGuard tunnel is set up, devices are added, and sites, apps, the panel or SSH are opened only to the VPN. It has its own document: [WireGuard VPN](vpn.md).

## Services

It has three sections:

- **Services**: you start, stop and restart systemd services, and choose whether they start at boot. The services that the panel needs to work (`atc-panel`, `atc-agent` and the like) cannot be stopped from here.
- **Processes**: the processes that use the most resources. The list does not refresh by itself. A process is first asked to close by itself (`TERM`), and if it does not answer, it is terminated by force (`KILL`). Data that a process terminated by force has not saved is lost.
- **Package updates**: the operating system's waiting packages. **The panel's own update is not here**: it is in the **Settings › Updates** tab ([Settings](settings.md#updates)). An upgrade can restart some services. If the server needs to be restarted, the page says so.

## Journal

It shows the system journal (journald). You filter it by service name (`ssh.service`), priority and "since the last boot". The filters stay in the page's address, so someone who copies the link opens the same view. Clearing the journal deletes the records of all services. It cannot be done for a single service. How long records are kept is in the **Settings › Maintenance** tab.

The logs of apps and containers are not here. They are on their own pages.

## Settings

The server's settings are in three views: **General**, **Updates** and **Memory and power**. The panel's settings are separate: [Settings](settings.md).

| Setting | Note |
| --- | --- |
| Hostname | Backups are also recognized by the old name. When the name is changed from the panel, the old name is saved. |
| Time zone | The times of backups and tasks run according to the new zone. |
| DNS servers | A wrong address cuts the server off from the outside. Check before you save. |
| Swap space | Needed for updates and builds on servers with little memory. |
| Protection when memory runs out | On by default. When free memory falls to 4% of the server's memory (at least 48 MB, at most 400 MB; free swap space is counted too), the container or app that grew the most in the last minute is terminated. Docker or pm2 restarts it. If the same container keeps growing and is terminated for the third time in 10 minutes, it is stopped. It is checked that it has stopped. If it could not be stopped, the notification says so. Databases (those the panel manages, and those opened from images such as MySQL, PostgreSQL, MongoDB and Redis) are touched only when nothing else is left. Every termination is reported. |
| Automatic security updates | Turns on the operating system's own mechanism. It is separate from the panel's update. |
| Reboot, shut down | If work is going on (a backup, a restore, a package upgrade, a deploy), the window names it and asks separately before it cuts it. The panel cannot turn on a server that has been shut down. You need your provider's panel. |

### Why memory runs out and what to do

On a server with no swap space, when memory runs out, Linux often does not terminate any process. It reads the running programs from the disk again and again, and the server does not answer for minutes. This happened on the test server (8 GB) when a PDF app grew by 1.5 GB in 1.5 seconds. With the protection on, the same request was cut in 1.3 seconds, and the panel answered during all of this.

A build that grows is seen too: it is terminated before the running apps, and you start it again. If it is not clear what takes the memory, the protection terminates at most two apps in 10 minutes. Then it stops and reports that something else takes the memory. The protection cannot terminate work that you started yourself over SSH.

If you got a notification, put a memory limit on the app, and add swap space or memory to the server. The protection is a safety net: the work that the terminated app was doing at that moment is left unfinished.
