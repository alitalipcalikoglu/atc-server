# Backups

The **Backups** page takes, checks and restores the server's backups. This document also describes what backups guarantee and what they do not. The sections are in the order of the tabs on the page. If the panel does not open, see the [command line](#command-line-restore-atc-restore) at the end.

## Overview

It shows the last backup, the time of the next backup, the size of the repositories and the last runs. If all the backups are on this server, or if the backups outside are old, it warns you here.

### Four results

| Result | Meaning |
| --- | --- |
| Succeeded | All the parts were saved. |
| With warnings | All the parts were saved, but something was noted: a file that could not be read, a copy that may be inconsistent, an upload that has not yet reached the other side. Press the warning icon in the Last backup box, or open the entry in the history, to see what gave the warning and what to do. |
| Incomplete | Some parts were saved and some could not be taken. The row and the notification say which could not be taken. |
| Failed | No part could be saved (the repository did not open, there is no disk…). |

- If Docker cannot be read (the service is off, it does not answer), the Docker part counts as not taken, and the backup ends incomplete.
- If the panel cannot see what lies in the Docker volumes, it tries once more. If that fails too, the volumes are copied as files, but the backup ends incomplete: there may be a database among them that needs a dump.
- If a database's dump cannot be taken, the live files in its volume are still copied, but this copy carries the **"May be inconsistent"** label: files taken while the database was writing may not open, or may be missing its last operations. The dump part counts as not taken, and the backup ends incomplete.
- If a database gives no answer at all within a minute, its dump is not started and that part counts as not taken. The backup does not wait for it and goes on with the rest.
- A dump that has begun and brings nothing new for an hour is ended, and that part counts as not taken. A dump that is slow but goes on has no time limit.
- The same holds for a restore: a load is ended when, for an hour, the database neither takes anything new from the dump nor uses the processor or the disk.
- If a folder cannot be read, or if it cannot be found out what is not backed up, the backup ends with warnings or incomplete, not "succeeded".
- The retention rule runs after every backup that has at least one part saved. A backup that ends with warnings or incomplete cannot take the place of full backups. The rule is also applied to full backups among themselves, so the last full backups (as many as the rule counts) always stay. At most twice the rule's number of backups stay in the repository. After a backup that has no part saved, retention does not run.
- If the backup taken before a store update ends incomplete, or a copy in it may be inconsistent, the update does not start. For this backup, the services that no dump can be taken of are stopped while they are copied. Files that are deleted while they are read (a cache, for example) do not hold up the update; folders that are not in the backup are named in the job log.

### The parts of a backup

Every backup writes these parts, in order, to every chosen repository:

1. **Files**: `/etc/atc-server`, `/etc/caddy`, the panel data, the apps, the sites and the folders added to the plan. A copy of the panel database is taken even when "Panel data" is off and when there is an exclude rule such as `*.db`. The backup cannot be opened without it. If Docker is backed up, the stacks' files are also always taken. The server's own settings (firewall, SSH, users) are in every whole backup, together with the panel's records. If the folder of the apps, of the sites or one you added is a link to another place, the files of the folder it leads to are taken. Links inside the folders stay links. If the link leads into a system folder such as `/etc`, or a user other than root can write to a folder on its way, only the link itself is taken and the backup says so as a warning.
2. **Databases**: the dump of every managed database in the panel (`pg_dump`, `mysqldump`, `mongodump`…).
3. **Docker**: the volumes of the panel's stacks and containers. If a PostgreSQL, MySQL or MariaDB is running, all of its databases and users are dumped. If it has been stopped, its volume is copied as it is. For MySQL and MariaDB whose root password the image generates at random (`MYSQL_RANDOM_ROOT_PASSWORD`), only the app's own database can be dumped. If there is another database on the same server, the panel warns about it by name and copies the whole volume too. The backup closes "with warnings". A database is recognized from the image name and the files in the volume: images with different names (`bitnami/postgresql`, your own image) and those that keep their data in another path (`/config`) are also dumped. Data stores that have no dump (every container that holds MongoDB, Elasticsearch, LevelDB, RocksDB or LMDB files) are copied while they are running, and the copy carries the "May be inconsistent" label. For a consistent copy, add the container to the stop list in the plan.
4. **The list of parts**: a small snapshot (with the `manifest` label) that writes which snapshots this backup is made of. The panel keeps this in its own records too. The list is for putting the parts together correctly when the panel's records are not there (a move to another server, a lost panel). It does not appear in the Snapshots list, and the retention policy deletes it like the others.

SQLite databases in files and volumes are copied consistently with SQLite's own backup method, even while the app is writing. A database that is written to all the time is copied in one go after a few attempts. In a database whose journal is WAL, the app keeps writing meanwhile. In a database whose journal is not WAL (`delete`, `truncate`), no write can complete until the one-go copy ends. For this reason the panel measures how long the copy takes. If it would go over two seconds, it does not copy that file in one go. It closes the backup with warnings and writes the reason. In such an app, put the database in WAL mode (`PRAGMA journal_mode=WAL`). A database is recognised by what the file holds, not by its name, so one with an unusual ending is found too. A folder the panel cannot look into is written in the warnings of the backup.

#### What is not in a backup

- **Things that can be produced again**: the `node_modules`, `.cache` and `.npm` folders in the releases of apps, `.cache` and `.npm` directly under the folder of an app or a site, and releases that are not live. A restore installs the dependencies again. A folder of such a name in the files of a site, in the folder of a stack or in a folder you added is in the backup.
- **Other disks mounted inside a folder**: a backup does not leave the file system a folder is on. If `/srv/apps/x/uploads` is a separate disk, or is mounted from the network, what is inside is not saved. The panel shows this in the [Not backed up](#not-backed-up) tab and ends the backup with warnings. You can add it to the plan from there with one touch.
- **Folders marked as cache**: folders that contain a valid `CACHEDIR.TAG` file are skipped.
- **Mount folders outside the stacks**: the Docker part saves named volumes. An absolute path in the compose file such as `/srv/data:/data` is not a volume and does not enter the backup by itself. These folders also appear in the [Not backed up](#not-backed-up) tab.

Panel files that are not in the backup: the plain password and key files of the image registries and remote disks on the server (`/etc/atc-server/registry-accounts.json`, `/etc/atc-server/docker`, `/etc/atc-server/disks`). The panel keeps them encrypted in the database and writes them again when needed.

### Parts are not taken at the same moment

Files, databases and Docker volumes are taken **one after another, at different moments**. The server keeps running meanwhile. Every row on the Backups page shows the time range in which the parts were taken. The start and end time of every part is written in the details.

As a result: if an app writes both to a file and to a database, the restored file and the restored database may belong to moments a few minutes apart. For example, an upload that is named in the database may not yet be among the files.

For apps where this difference matters, in the **Backups › Plan › Stop during the backup** card, choose that app, stack or container. The panel first takes a preliminary copy while it is running. Then it stops it for a short time, copies only what changed and the database, and starts it again. This way the files and the database belong to the same moment. While nothing is chosen, no app is stopped. Setting the backup to the time with the least traffic makes the stop least felt.

Every single database dump is consistent in itself: PostgreSQL and InnoDB tables are dumped within a single transaction (tables that do not support transactions, such as MyISAM, are outside this guarantee).

### Images

Docker backups also keep the digest (`image@sha256:…`) of the images that each stack and container runs. A restore installs with this digest instead of the tag. Even if the tag has pointed to another version since that day, the version in the backup comes. The images are downloaded before anything that is running is stopped. If the digest no longer exists in the image registry, the restore stops without changing anything. If the option in the restore window is turned on, it is installed with that image tag, and the job record says so. The tag may point to a newer version.

If the update of a store app fails, the previous compose file and settings are written back with the digest of the previous images, and the app is restarted.

### Docker volumes whose data is mounted from outside

Volumes defined with driver options (NFS, CIFS, `local` volumes mounted to another folder or disk) are mounted by Docker only while their containers are running. While the stack is stopped, the volume's folder is empty.

- **Backup.** If the stack is stopped, or was stopped for the backup, the panel mounts the volume itself for the time of the copy, and then lets it go. If it cannot mount (the server cannot be reached), that volume's part counts as failed, and the backup ends "incomplete". An empty folder does not count as a sound backup.
- **Restore.** The panel does not restore such a volume in place, and it says so at the very beginning, without touching anything. You can find the files in the opened backup with "Open in Files…" and put them yourself where the volume is mounted.
- Volumes mounted with their own plugin (drivers other than `local`) and `tmpfs` volumes that live in memory are not covered by this.

## Snapshots

Every backup is a snapshot. You open it, look inside and restore it from here.

### Restoring a single item

To bring back a site, an app, a database or a Docker stack without touching the others:

1. In the **Backups → Snapshots** tab, open the backup of the day you want. The files are extracted to a folder. This changes nothing in place.
2. On the **Contents** page of the opened backup, go to the item's tab (site, app, database, Docker, folder).
3. **Restore…** in the item's row says what will change and what will stop, and asks for confirmation. An item that was deleted also comes back from here.
4. If the item is still on the server, **Back up the current state first** is on in the window. The database's dump is written to its own **Backups** tab, and the backup of everything else is written to the repository. This backup is not tied to the backup plan: it takes only what will be put in place, together with the database that the app uses. It is taken even if the plan does not cover it. The backup and the restore are one job: if a deploy is made in between, or a setting, a panel record or the server configuration changes, the restore stops and says so. The folders are closed to the panel's file manager until the restore ends. A file change made from the terminal or with SSH is not seen, so do not make one meanwhile. If this backup is not complete (a file that could not be read, an inconsistent copy, an upload that has not yet reached the remote disk), nothing is changed and what is missing is written. For a stack or container that runs a data store that has no dump (such as MongoDB), first add it to the stop list in the plan. A copy taken by stopping is consistent. If you turn the option off, the current state cannot be brought back.
5. If you need only a file, go to the extracted folder with **Open in Files…** and copy the file into place.

The **Folders** tab holds the folders you added to the backup plan. A restore replaces the whole folder with the one from the backup. Running containers that use it are stopped meanwhile and started again. The panel does not know of programs outside containers: restart those yourself. Some folders are not replaced from the panel, and you copy their files from the opened backup yourself: those that hold a folder of the system or the panel, those with a disk mounted on them or inside them, and the folder of a Docker volume that is not on the server.

If a restore ends but something did not come back, the job ends as **Completed, something is missing** and lists it: for example devices that did not come because the VPN key is another one, tasks whose app is not here, or folders a stack uses that were not restored yet. The same list stays in the backup history.

To see a database's data without touching the one in place, use **Restore to a new database…** in the **Databases → (database) → Backups** tab.

If, in a stack's backup, one of the databases has neither a dump nor files, the restore does not start and says by name what is missing. The current data stays in place. If one service has several database containers, the dump of each is kept under its own name and loaded into the container it came from. In a backup taken of such a stack by 1.93.8 or earlier the dumps cannot be told apart, so the restore does not start; you can open the files of the backup and load them by hand. If the backup has more dumps than the Compose file asks for containers (copies added by hand), the restore does not start either and leaves the current stack alone. If a disk is mounted inside the folder to be restored, it also does not start: unmount the disk, restore, and mount it again.

### Restoring to another server

A backup can be opened and restored on another server (a newly installed panel, a different `APP_KEY`). The secret values in the backup are read with the key of the `panel.env` inside the backup and written with the new server's key. The databases and containers that are not on the new server are installed from the backup. For this, the data folder (`DATA_DIR`, `/var/lib/atc-server` by default) of the two servers must be the same.

To move the whole server:

1. Install the panel on the new server, and on the Backups page add the old server's repository.
2. Open the files of the newest backup and go to **Contents**.
3. In the **Whole server** tab, choose **Restore everything**. The items come in the order they depend on. An item that cannot be loaded does not stop the others. At the end it writes its name and the reason, and it can be tried again on its own. What was left out of the items that came back is written at the end too.
4. From the **Server settings** tab, apply the firewall, SSH, fail2ban, Linux users and system settings one by one. Each asks for a separate confirmation and adds only what is missing: no rule, user, key or permission is deleted.
5. Complete the list on the same page: DNS records, panel users, API keys, remote disks and backup repositories.
6. The **Snapshots** tab shows the old server's backups as the backups of another server. If the old server no longer takes backups, take them over with **Count as this server's…**. Otherwise the retention rule never thins out those backups.

How long it takes: in a trial, three sites, three applications, four databases and two stacks were running again on an empty server after 6 minutes 38 seconds. About 2 minutes of that were the installation of the panel and 3 minutes the restore (arm64, 11 cores, the repository on the same machine, a few megabytes of data). For you, the size of the data and the speed of the connection to the repository decide. The most you can lose is what was written after the last successful backup; choose the plan with that in mind.

#### Different architecture and operating system version

The new server may have a different CPU architecture from the old one (amd64 instead of arm64, or the other way round), or a different Ubuntu/Debian version. What comes as it is and what does not depends on how the backup was taken:

| Item | On a different architecture / version |
| --- | --- |
| Apps and sites | Comes. There is no `node_modules` in the backup. The restore installs and builds the app again on the new server, and native add-ons are built for the new architecture. |
| Managed databases | Comes. The dump (`pg_dump`, `mysqldump`, `mongodump`…) does not depend on the architecture. The database version on the new server must be the same as the old one or newer. A dump loaded into an older version may be refused. |
| Docker volumes: databases dumped while running | Comes (dump). |
| Docker volumes: databases copied as they are while stopped, copies with the "May be inconsistent" label | Comes on the same architecture. Do not count on it opening on a different architecture: a PostgreSQL data folder does not move between architectures. Before the move, take a backup while the database is running. |
| Other files in Docker volumes | Comes. |
| Images | The backup installs with the image's digest (`image@sha256:…`). The digest of a multi-architecture image works on every architecture. An image published for only a single architecture does not work on the other one: its container does not start. Install that stack again by writing the image's equivalent on the new architecture in the compose file. The volumes can be restored from the backup separately. |
| Panel data, certificates, server settings | Comes. |

A restore that changes architecture or version is not tried in the automatic tests. The table above follows from how the backup is taken. Try it once on the new server before the day of the move, and do not turn off the old server until everything works.

#### What is in the backup and what is not

| In the backup | How it comes back |
| --- | --- |
| Apps, sites, databases, Docker stacks, the panel's own records | **Restore everything**, or one by one |
| Folders you added to the backup plan | **Restore everything**, or one by one from the **Folders** tab |
| Firewall rules, SSH settings, fail2ban settings | **Server settings**, with a separate confirmation |
| Linux users: name, sudo rights, SSH public keys, disk quota | **Server settings**, with a separate confirmation. Users are created without a password |
| Time zone, size of the swap space, automatic security updates | **Server settings**, with a separate confirmation. Swap is created only if there is none at all |
| Certificates that you uploaded and that were obtained with DNS, the web server's e-mail address and the headers it passes | **Panel data**, "DNS and certificates" |
| Panel name, session length, backup plan, alert rules, where the audit log is sent | **Panel data**, "Settings" |

| Not in the backup | What to do |
| --- | --- |
| The passwords of Linux users (their digests are not taken either) | Give them again from the Security page |
| The certificates that Caddy got by itself, and the account key at the certificate provider (`/var/lib/caddy`) | They are obtained again for every domain name when DNS is switched. If the same domain name has many subdomains, open the sites in parts so that you do not hit the provider's weekly limit |
| Server name, DNS servers, language setting | Give them again on the Server › Settings page |
| The plain password files of remote disks and image registries on the server | The panel keeps them encrypted in its own database. When you mount the remote disk again, the files are written again |
| Panel users and API keys | Open and create them again |
| Other servers added to the backup service or to the panel, and the passwords of apps that were removed with their data kept | Their records are in the panel database in the backup but do not come back from this page. If you are setting up the same machine again, restore the whole database with [`atc restore`](#command-line-restore-atc-restore) |

> Restoring a backup means trusting whoever could make it: the apps, tasks and settings in it run on this server. An app or site whose record names a place other than its own folder or account is not restored. Even so, do not restore from a repository that somebody else can write to.

### Restoring panel data

When monitors, scheduled tasks, notification channels, the VPN and the DNS provider are restored:

- A record that stands on this server with the same ID is updated in place. The history of measurements, runs and deliveries is kept.
- If the server cannot apply the new state after the records are written (WireGuard, Caddy or systemd refuses), the records go back to their old state, and the old configuration is applied again.

### If a restore or backup is cut off halfway

- **Restoring a database from a backup.** The image that is needed is downloaded before the running database is touched. If it cannot be downloaded, nothing changes. The running container is not deleted. It is stopped and set aside (under the name `…-before-…`), and it stays that way until the new one is running. If the new setup or the load fails, the container that was set aside returns to its old name and is started.
- **If the undo cannot be completed.** When a step cannot be undone (the image is missing, Docker is off), the "A restore that was cut short could not be taken back" warning stays in the Overview, and a new restore cannot be started. Fixing the problem and restarting the panel tries the undo again. If you are sure it cannot be undone, "Drop the remaining steps…" deletes the remaining steps. What those steps touched stays as it is, and you need to look at it by hand.
- **If the app that is undone does not start.** The files and records return to their old state. An app that does not start does not stop the undo. The log says the reason. An app that was stopped before the restore is not started during the undo either.
- **A backup that is cut off halfway.** The parts that a backup that was stopped, or cut off because the panel shut down, wrote to the repository are recorded as a "failed backup". They are deleted by the retention rule after the next full backup. The half dumps and SQLite copies that the cut-off backup left on the disk are cleaned up when the panel starts. The stopped databases that were started for the backup are stopped again. A finished dump that has no record (when the panel's database came back from an older copy with `atc restore`) is not deleted. It is added to the **Backups** list of the database again.
- **If the app that was stopped for the backup was deleted.** An app or container that no longer exists is not tried to be started again. It drops off the list, and its warning closes.

### Opened backups

The **Opened backups** (the folders that appear when you open a backup's files in Backups › Backups) stay in the list until you delete them. Their records are not deleted, however long the run history gets. When the panel starts and every night, the folders and the records are compared. An opening that was left half done is deleted, and a whole folder whose record is gone is put back in the list.

## Not backed up

It lists the data that stands on the server but does not enter any backup according to the plan. The list is read again from the server every time you open it.

| What | Why it is not in the backup | Does it end the backup with warnings? |
| --- | --- | --- |
| A disk mounted inside a folder that is backed up | A backup does not leave the folder's own disk. | Yes |
| An outside folder that a stack or container uses | The Docker part saves only volumes. | Yes |
| Data in a Docker volume without a name | The place of such a volume changes each time the container is made again. It cannot be added to the backup; give the volume a name in the Compose file. | Yes |
| A place that could not be looked through | It is in the backup. Some of its folders could not be read, or there are too many, so it is not known whether a database is in it. If you know that there is none, turn the warning off; the place stays in the backup. | Yes |
| A section that is turned off in the plan | You turned it off in the **Plan** tab. | No |
| A container or project installed outside the panel | The panel backs up only what it installed. | No |
| A volume that no container uses | It does not belong to any stack. | No |
| Folders outside the panel | Full folders under `/home`, `/root`, `/opt`, `/srv`, `/var/www`, and separate disks. | No |

- **Add to backup** adds the folder or volume to the backup plan (it turns on a section that was turned off). It is saved with the next backup.
- **Leave out of backups** records that you chose this on purpose: the row stays in the list, and the backup no longer gives a warning because of it. You take it back with **Warn again**.
- If there is a database running in the folder you add, its files are copied as they are at that moment and may not be consistent. It is safer to move such a database to a database that the panel manages, or to have it write its own dump to a folder and add that folder.
- Paths that match an exclude rule do not appear here: you already left them out on purpose.
- Paths that hold only temporary files, system files or sockets (such as `/etc`, `/proc`, `/var/log`, `docker.sock`) are not listed.

## Plan

It sets when the backup is taken, what it covers and how long it is kept:

- **Schedule**: whether the automatic backup is on, and which sources (panel data, apps, sites, databases, Docker data) are taken.
- **Scope**: extra folders and the patterns to leave out.
- **Stop during the backup**: the apps whose files and database must belong to the same moment ([Parts are not taken at the same moment](#parts-are-not-taken-at-the-same-moment)).
- **Retention rule**: how many of the last backups, and of each hour, day, week, month and year, are kept.

### Schedule, time zone and daylight saving time

The times of backups and verifications follow the server's local time. When the time zone is changed in Server › Settings, the panel uses the new zone at once. A job that falls on the hour that is skipped on the night the clock goes forward (for example the 03:00 backup on the night when 03:00 becomes 04:00) runs once as soon as the clock goes forward. A job that falls on the hour that comes twice on the night the clock goes back runs once.

## Repositories

A repository is where backups are written. There can be more than one. The automatic backup is taken, in order, to every repository whose switch is on. At least one repository must be outside this server: if the server or its disk is lost, the backups on it go too.

### A repository on a remote disk

A file written to a remote disk that is connected with SFTP, S3 or WebDAV first comes down to the write cache on this server and is uploaded to the other side later. For this reason the panel counts a backup taken to a repository on a remote disk as complete when that disk's waiting uploads reach zero:

- While the upload continues, the backup waits, and it writes in its log how many files are left.
- If no file crosses to the other side for ten minutes (the quota is full, the remote server refuses to write, the connection is cut), the backup closes with the **With warnings** state and writes how many files stand only on this server. The retention rule does not run that night: the old ones are not deleted until the new backup reaches the other side.
- Even if files keep crossing, the backup waits for at most six hours, and then closes with the same warning.
- For a remote disk none of whose files has been uploaded for an hour, a **Remote disk upload waiting** notification opens. It closes when the upload ends.

The **Maximum upload speed** field in the remote disk form limits the upload (megabytes per second, 0 is no limit). If there is no limit, a big backup can use all of the server's outgoing line. Download is not limited.

The Overview tab says so if there is no recent successful backup in any repository outside the server. If the remote repository was taken out of the automatic backup, or if backups to that repository fail, the new backups are only on this server.

### Undeletable repository

Someone who takes over the server can also delete the backups on the disk that the server is connected to: everything needed to delete is on that server. A backup server prevents this. It accepts and serves new backups, but refuses to delete or change an old backup. It deletes the backups whose time is up itself.

1. Install the backup server on **another machine**. If ATC Server is on that machine too, the [Backup service](#backup-service) tab is the easiest way. For a single server you can also install the **Restic Server** app in the App store, open its HTTPS site and choose the retention time. If not, run restic's `rest-server` program with the `--append-only --private-repos` options.
2. On the server to be protected, in the **Backups › Repositories › Add repository** window, choose **Backup server**. Enter the address, the user and the two passwords.
3. The panel really asks the server to delete one file of every kind that makes up a backup (data, index, snapshot, key) and to change the repository's record. If all of it is refused, the repository is marked **Undeletable**. If it is not refused, the repository is still added, but you are warned.

In such a repository:

- The retention rule in the plan does not work, and there is no snapshot deletion or repair. These are done on the backup server.
- The Restic Server app deletes the backups older than the day you chose once a day. The time is counted from the newest **whole** backup of the same server and the same kind: the last good backup is not deleted if backups stop, break off, or if another server goes on writing to the repository. A backup of the whole server and a backup of one app are different kinds. A backup dated in the future does not count.
- The files, databases and containers of a backup are deleted together, and the time is counted from the part written last. To be deleted, both the date of the backup and the moment it reached the backup server must be old: a wrong clock on one of the two servers deletes nothing.
- **Backups made before 1.87.0 are not guaranteed to stay whole.** Their parts are not marked, so which backup they belong to is a guess by their dates. In the Snapshots tab they are labelled **Older form**. Once a server sends marked backups, Restic Server 1.4.0 no longer deletes these one by one: they all go together when the newest of them is past its time, and take up room until then. Update the app from the store. For a server that is still backed up by an old panel, databases and containers are deleted one day after the files; update the panel of that server too.
- If the app cannot clean up for three days, or if 95% of the disk is full, its container becomes **unhealthy**, and ATC Server on that machine notifies you. The repository has no size limit of its own. Choose the disk for the retention time.
- The panel asks again before every backup. If the server starts allowing deletion, the repository becomes **Deletable now**, and a warning appears on the home page.
- Install a separate Restic Server for every server. Each installation serves a single user.

The limits of the protection:

- If the backup server itself, its panel or its SSH access can be reached from this server, there is no protection. Do not use the same password and key on the two machines.
- The panel's check shows the answer the server gives at that moment. It does not show what the backup server's administrator, or someone who can reach its disk, can do.
- A server that has been taken over can send useless backups and fill the other side's disk, and it can read old backups.
- If an attack goes unnoticed for longer than the retention time, the sound backups are deleted because their time is up. Choose the time accordingly.

### Repository verification and the restore rehearsal

Repository verification (once a week by default) reads the repository's structure and one twelfth of the data packs. In twelve weeks all the packs have been read. On a remote repository, the part that is read is downloaded. On a storage that charges for downloads, every verification means a download of one twelfth of the repository. On such a repository, choose monthly verification.

Verification tells you that the packs are sound. It does not tell you that the backup can be restored. For this reason a **rehearsal** is done at the end of every verification. This server's newest backup is taken as a restore would take it, and the presence of its parts in the repository is checked. The copy of the panel database is read from the backup and opened, and an empty database dump is looked for. Then one of the dumps (the next one in line each week) is really loaded into a database server that is opened only for this job and is closed to the outside, and the server is deleted. The running databases are not touched. Redis and Valkey files, the databases inside stacks and the databases that no longer have a record in the panel cannot be loaded. Which dump was not loaded and why is written one by one in the verification's record. If a dump is bigger than 2 GB, if disk or memory is not enough, or if the backup's parts list is not on this server, the test cannot be made. Then the verification closes as **Incomplete**, not **Succeeded**, and writes the reason: the repository is sound, but the whole of the restore was not tried. If the rehearsal finds something, the verification closes as **Failed**, writes what will not come back, and a notification goes out. For apps with **Put the image into the backup too**, the image of one of them (the next one in line each week) is tried too, and two results are written separately:

- **The file is whole** (`read, every layer whole`): the image is the very release that was backed up, and each of its layers matches its checksum.
- **Docker loaded it** (`loaded into Docker`): the image is really loaded, a container that is never started and has no network is created from it, and then both are deleted. The running app is not touched.

If Docker is off, there is no room, or another image has the same name, the load is not tried. The verification then closes as **Incomplete** and writes the reason. That the file is whole does not mean that it can be loaded.

#### If verification gives an error

The verification's log says what to do. All the actions are in the **Repair repository…** window in the repository's menu in the Backups › Repositories tab. While the job runs, no backup is taken to that repository.

| What verification says | What to do |
| --- | --- |
| It suggests repairing the index | **Rebuild the index**. Your backups do not change. |
| It suggests cleanup (pruning) | **Clean up unused data**. Your backups do not change. |
| An error was found | **Repair damaged snapshots**: the index is rebuilt first, then the files that cannot be read are taken out of those backups, and the rest stays usable. A repaired backup counts as "incomplete". A database dump that has lost data is not restored: a dump with a gap in the middle can be loaded without an error. Then verify the repository again. |
| The error continues | Connect another repository and take a new backup at once. Do not delete the damaged repository until new backups have piled up. |

### When the repository disk is full

The free space protection is [shared by all jobs](server.md#when-disk-space-runs-low). In the repository, the following also apply.

Cleanup (pruning) and repository verification start in this case too, because they are the way out of a full repository. But they are watched while they run, and they are stopped if the disk falls to half of the margin. Pruning rewrites the used part of half-full packs before it deletes the old ones. Each time, the panel lets it rewrite as much as the difference between the free space and the margin. If no margin is left, it has only the packs that are not used at all deleted.

restic keeps a copy of the index information of remote repositories on the server's disk (`/var/cache/atc-server/restic`). This copy is not kept for a repository on the server's own disk. A cache that has not been used for a week, and the temporary cache that a verification that died halfway left behind, are deleted when the agent starts. The cache can also be deleted by hand in the Settings › Maintenance tab.

### If the server's name changes

The panel writes into every snapshot an ID that is particular to the server, together with the server's name. The retention rule thins out only this server's backups. This way, even if two servers with the same name back up to a single repository, they do not delete each other's backups. The ID belongs to the machine: if the panel data is restored to another machine, a new ID is created there. If you copied a virtual machine (a clone, a disk image), the copy has the same ID, and the two thin out each other's backups. Before you use the panel on the copy, run `sudo rm -f /etc/machine-id /var/lib/dbus/machine-id && sudo systemd-machine-id-setup` there and restart the machine. For old backups without an ID (before 1.69.0), which server took them cannot be known by the name alone. None of them is deleted until you say. The Snapshots tab counts the backups without an ID and those taken on other servers. If they are this server's or your old server that you moved from, include them in the rule with **Count as this server's…**. Do not count as this server's the backups of another server that is still taking backups: that server's backups are thinned out too.

### Locks left in the repository

When restic runs, it puts a lock file in the repository. If a backup, cleanup or verification is killed halfway (a power failure, a memory limit, a restart of the server), this lock stays in the repository, and restic does not ignore it by itself. A lock left by a backup stops cleanup and verification, and a lock left by cleanup stops backup and restore.

Before every backup, cleanup, verification and restore, the panel removes the locks that have no owner left. It does not touch the lock of a job that is running. The same can be done by hand: **Remove stale locks** from the repository's menu in the Backups › Repositories tab. The command-line equivalent is the `restic unlock` command. The `--remove-all` option is not used, because it also deletes the locks of running jobs.

## Backup service

This server can keep the backups of other servers that run ATC Server. Each server has an account, a folder and passwords of its own: servers cannot see each other's backups, and cannot delete their own here. The service is the `atc-depot` stack in Docker. It uses about 3 MB of memory for each server.

1. On the server that will keep the backups, open **Backups › Backup service › Set up the backup service**. Choose the folder and a domain that points to this server. For another disk, choose a folder on that disk.
2. Add every server to be backed up with **Add server**. Choose how long its backups are kept and, if you want, how much space it may use. The panel gives you a **connection code**.
3. On the other panel, open **Backups › Repositories › Add repository**, choose **Connection code** and paste the code. The panel tries whether deleting is refused and adds the repository as **Undeletable**.

What you should know:

- **Folder.** Every folder on the path must belong to root and must not be writable by other users. The panel refuses other folders. If the folder is not there, nothing is set up: backups do not fill the system disk while the other disk is not mounted.
- **Space.** When the limit is reached, only that server's new backups are refused. A notification is sent at 90%. Without a limit, one server can fill the whole disk.
- **Retention.** This server deletes old backups once a day. The rules are those of the Restic Server app under [Undeletable repository](#undeletable-repository). If no new backup comes, the old ones stay.
- **Notifications.** You are told when the service stops, when a server has sent no backup for the number of days you chose, and when its space is nearly used up.
- **The code is like a password.** Anyone who has it can read that server's backups. Keep a copy outside the servers too: if both servers are lost, only the code opens the backups.
- **Removing.** When you remove a server or the service, you choose whether the backups are deleted. A folder that stays is never given to a server added later under the same name.
- Restic Server apps installed from the store go on working as they are.

The limits of the protection:

- Backups are encrypted before they are sent. To delete the old ones, this server also holds the repository passwords, so its administrator can open the backups.
- The `atc-depot` stack is not part of this server's own backup. Add another repository for the backups of this server itself.
- If this server is lost, the backups on it are lost too. Use a second repository for important servers.
- The limits under [Undeletable repository](#undeletable-repository) apply here too.

## Command-line restore (`atc restore`)

The commands run as root (`sudo atc restore …`). The panel does not need to be open. The `atc` command comes with the installation and uses the panel's own Node, so the server needs no separate Node or npm. With a wrongly written or extra option, the command stops without doing anything and writes the right usage.

| Command | What it does |
| --- | --- |
| `atc restore --list` | Shows the copies on this server from newest to oldest and checks each one. |
| `atc restore --latest` | Finds the newest sound copy and restores it. |
| `atc restore <backup.tar.gz>` | Restores a specific archive with its database and settings. |
| `atc restore <copy.db>` | Restores only the database. The settings stay in place. |
| `atc restore --repo <address> [--snapshot <id>]` | Takes the panel's records from another backup repository (a restic address). If several servers share the repository, this server's newest backup is taken. Servers that have the same name are told apart by the identity in each backup. If it is not clear which one is this server, the command stops and lists the servers for you to choose. It asks for the password. The keys of repositories such as S3 are read from environment variables. |
| `atc restore --undo` | Undoes a restore that was left half done. If the copy to go back to is no longer in place, it stops without touching anything. |
| `--verify` (with a copy) | Only checks the copy and changes nothing. |
| `--ignore-key` (with a copy) | Restores a copy whose secret values cannot be opened with the key at hand anyway. |

The restore also checks that the secret values in the copy (saved passwords, tokens) can be opened after the restore. An archive carries its own key inside it. A copy that holds only the database is read with the key in place. For this reason a copy from before the encryption key was changed, or after the key was lost, is not chosen by itself, and it appears in the `--list` output as "its secret values cannot be opened with the key at hand". To restore such a copy on purpose, write `--ignore-key`. The saved secret values are then entered again in the panel.

If `--verify` is added, the copy is only checked and nothing changes.

### If the panel database is damaged

Its sign: the panel does not open, and in the `atc doctor` output the "the panel database is whole" line gives an ERROR.

1. Run `atc restore --latest`. The panel stops, the newest sound copy is put in place, and the panel opens again. The copies are: the `atc backup` archives, the copies from before updates, the copy left in the data folder at every backup, and the snapshots in the default backup repository.
2. If there is no sound copy on this server, take one from the remote repository with `--repo`.
3. The damaged file is not deleted. It stays in the `/var/backups/atc-server/before-restore-…` folder.

The changes made in the panel after the copy (a new app record, a setting, a user) do not come back. The apps themselves, their files and databases are not affected by this. They keep running.

### Guarantees against interruption

- The restore record and the copy of the earlier state are written to the disk (`fsync`) before they are trusted. After a power failure, `atc restore --undo` undoes the job that was left half done.
- Before the database is copied, it is checked that the WAL transfer is finished. If a process still uses the database, the restore stops without changing anything. If the database in place is damaged, this check is skipped, and the file is set aside as it is.
