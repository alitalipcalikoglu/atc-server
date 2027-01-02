# Databases

The **Databases** page installs and manages PostgreSQL, MySQL, MariaDB, MongoDB, Redis and Valkey. Every database runs in its own Docker container and its own volume. For this reason Docker must be installed first (the **Docker** page installs it).

## Installation and connection

**New database…** asks for the engine, the version, the database name and the user name. The panel generates the password. Names left empty are made from the name you give the database. A name starts with a lowercase letter and holds letters, digits and underscores. A MySQL user name has at most 32 characters, every other name 63. The setup does not count as done before the app's user has signed in.

- **An app on the same server** connects with `127.0.0.1` and the database's port. For this, **Access from the server** must be on.
- **An app in Docker** connects with the container's name. No port needs to be opened.
- **It is not opened to the outside.** The port is only on `127.0.0.1`. To connect from your own computer, use an SSH tunnel: `ssh -L 5432:127.0.0.1:<port> user@server`.

The connection string and the password are in the connection card in the **Overview** tab. If the **Memory limit** is exceeded, the system kills the container and the container restarts. The panel suggests a value according to the server's memory.

The differences between the engines that you need to know:

- **MySQL and MariaDB** work with the same clients, but one cannot always load the other's backup. If your app does not specifically want MySQL, either of the two will do. MariaDB uses less memory.
- **A MongoDB** account belongs to the whole server, so the connection string has `authSource=admin` in it. It is installed as a replica set of one member: apps that need transactions and change streams (such as Prisma) work. Do not delete `directConnection=true` from the connection string, or the app cannot connect. On a database that you installed before 1.92.0, turn this on with **Settings › Replica set**. First add `&directConnection=true` to the connection string in your apps. It needs AVX on Intel and AMD processors, and ARMv8.2 on Arm processors. If it is missing, the panel says so before the installation starts.

## Data

The **Data** tab shows what is inside the database, and you do not need to install a separate program. The database must be running.

- **Tables** (collections in MongoDB, keyspaces in Redis and Valkey) are listed with their sizes and their approximate record counts.
- **Records** come page by page. They are filtered, and sorted when you press a column heading. The pencil button opens all the values of a record, and only the fields you changed are written. The records of a table that has no primary key are read-only.
- **Structure** shows the columns, types and indexes.
- **Query** runs a single command and shows the first 500 rows. You write SQL for PostgreSQL, MySQL and MariaDB, a command document as JSON for MongoDB, and the engine's own commands for Redis and Valkey.
- A query that changes data is stopped if it does not end in 60 seconds, and what it did is undone. If MySQL and MariaDB cannot confirm this, the panel says so. Check the result before you run it again.
- The "…" menu in the Records card downloads all the records that fit the filter as CSV, or as JSON with one record per line. The export stops if it does not finish in four minutes. For a big table, take a backup.

While **Allow changes** is off in the query, data cannot be changed: the command runs in read mode. This prevents a change made by mistake. It is not a security boundary, because the database works with its administrator account. When you turn it on, the command runs at once after your confirmation, and a backup is the only thing that undoes it.

A command that reads is stopped at 30 seconds and a command that changes is stopped at 60 seconds. Adding, changing and deleting records, exporting to a file and queries are written to the audit log. The values and the query's text are not written.

## Backup and restore

**Take backup…** in the **Backups** tab takes a dump while the database is running. The nightly backup also writes each database's dump to the repository separately ([Backups](backups.md)). The dump files on the server are not encrypted; only root can read them. The copies in the backup repository are encrypted.

| Action | What happens |
| --- | --- |
| **Restore…** | The backup takes the place of the current data. The changes after the backup and the tables opened later are gone. |
| **Restore to a new database…** | The database in place is not touched. The backup is opened in a separate database. It is the safe way to try a backup. |
| Uploading a backup file | Adds a dump that you took from another server to the list. Then you restore it. |

What happens when a load is cut off halfway depends on the engine: [Loading a database backup in place](#loading-a-backup-in-place).

### Loading a backup in place

- A backup **takes the place of** the database: the tables opened after the backup are gone too, and the database returns to the state it had at the moment of the backup. A file that a dump tool did not write, which is made of a few SQL commands, is run on top of the current data.
- A backup holds the settings of the database as well as its tables. For PostgreSQL these are the settings given to the database and to its users, such as `search_path`. For MySQL and MariaDB they are the character set and the collation of the database, and the rights of the app's user on other databases. A collation that the server does not know is left out, and the log says so.
- PostgreSQL backups are loaded in a single transaction: if the load is cut off halfway, the database stays as it was.
- A dump with a missing end (cut off halfway) does not count as loaded. The load ends with an error.
- A dump that comes from another server is loaded into this database. The database name in the dump, the table owners and the permissions given to users that do not exist on this server are skipped.
- Before every load, the panel takes a backup of the current data itself. If it cannot (for example, there is no room on the disk), the load does not start. If you loaded a wrong backup, restore this backup. If "Load without backing up the current data" is chosen in the window, this step is skipped.
- A MongoDB backup is a single file written with `mongodump --archive` (`.archive`, or `.archive.gz` if compressed). It contains all the databases and accounts on the server. The accounts in a file that you upload are not taken. If the file has a single database, it is loaded under this database's name. Records that are written while the backup is being taken may be in one part of the backup and not in another.
- A Redis and Valkey file is first loaded into a copy of the database. If the copy starts with the file, the database switches to its data. If it does not, the database is not touched at all. Before a file that you upload yourself, the current state of the database is backed up.
- A Redis and Valkey backup is taken in the background, and connected apps do not wait. If there is not enough memory for this, the backup is still taken, but the clients wait meanwhile.

### Backups taken by themselves

Of **the database backups that the panel takes by itself**, the last 5 for each database are kept. Those taken before a deploy (`deploy-…`) and those taken before a load that cannot be undone (`load-…`) are counted separately. The files that you took by hand, that you uploaded and that you extracted from a backup are not counted and are not deleted.

## Going back to any moment

A backup returns the database to the moment the backup was taken. The **Going back to any moment** card in the **Backups** tab keeps every change instead: a table dropped by mistake or a wrong update can be taken back, to the second you choose. It is not on by itself. It works with PostgreSQL 13, MySQL 8.0.26, MariaDB 10.6 and newer.

- **Turn on…** restarts the database with its log (a short outage) and takes the first full copy. You choose how many days back it can go (1–30 days, 7 is suggested).
- The panel takes the next full copies itself: every night for up to four days, and every quarter of the time when it is longer. Copies and logs that are too old are deleted by themselves.
- **Go back to a moment…** asks for a date and a time. Everything done up to that second comes back, nothing after it.

| Where | What happens |
| --- | --- |
| **Into a new database** | The running database is not touched. The earlier data comes into a new database beside it. It is the way to get a few deleted records back. |
| **In place of this database** | The name, port and password stay the same. The earlier state is prepared apart, and the database stops for a short time only while they are exchanged. The data of now is not deleted: it stays as a separate, stopped database with "(before …)" after its name. If the preparation fails, nothing changes. |

What you should know:

- The copies and logs are on the **same disk** as the database (`/var/lib/atc-rewind`, readable by root only, not encrypted). They do not protect against a broken disk or a lost server, and they are not part of the nightly backup. A [backup repository](backups.md) is there for that.
- The room they take grows with what is written: every change and a few compressed full copies are kept. The card shows the room they take. When the disk runs short, only the last copy is kept.
- The database that comes back runs the image of that day. If you go back to a moment before a change of version, the old version comes back.
- For MySQL and MariaDB, writing the log makes every write a little slower. For MySQL, playing a long log can take minutes.
- What counts is when a change was written to the log. On a server whose clock was set back, the result can be off.
- When the log cannot be written (a full disk, for example), the panel sends the **Scheduled task failed** notification. PostgreSQL gathers its log in its own volume meanwhile.
- **Turn off…** deletes the copies and logs that are kept.

## Standby server and taking over

A copy of a PostgreSQL database can be kept on another server and brought up to date all the time. When the other server is gone, the copy takes its place: when you ask for it, or by itself. This does not exist for MySQL, MariaDB, MongoDB, Redis and Valkey. Use a [backup repository](backups.md) for those.

**To set it up** (A is the server of the database today, B is the server that keeps the standby):

1. On A, turn on **Going back to any moment** in the **Backups** tab of the database. The standby reads the log that it writes.
2. On A, create a key in the **Settings › API** tab: give it the write permission for the **Databases** section and the read permission for the **Server** and **Alerts** sections. This key can read all of the data in the databases. Write the address of B in the **Allowed addresses** field.
3. On B, [add A to the **Servers** window](servers.md). Then press **Add standby…** on the **Standby databases** card of the **Databases** page. The card is shown while another server is in the list.

B first fetches the full copy, and then the new changes every minute. It follows a minute or two behind. Both servers need the same type of processor. B needs as much disk space as the database, and about as much memory.

| Taking over | What happens |
| --- | --- |
| **Take over…** while A answers | The database on A stops, its last changes are fetched, and it starts on B. No change is lost. |
| **Take over…** with “is down; take over without asking it” ticked | B starts with the copy it has. The last minute or two may be lost. When A is back, the panel stops the database there. |
| **Taking over by itself** | When A can be reached neither from B nor from the witness server for more than four minutes, B does the same on its own and sends a notification. |

Every time B takes over, the database gets a new address and a new password there. **You change the connection details of your apps yourself.** Apps and domains are not moved. The old data on A is not deleted: the database stays there, stopped, and **Run it here…** on its page starts it again. **Going back to any moment** is off for the new database. Turn it on again.

**Turn on taking over by itself…** needs a third server, the witness. The witness has to be in the server list of B as well, its key needs the write permission for the **Databases** section, and it has to reach A. It does not see the data. So that two servers never run the database at once, the database on A runs only while B or the witness can reach it:

- When neither B nor the witness can reach A for three minutes, the database on A **stops**, even if A is healthy. It starts by itself once one of them gets through again and B has not taken over.
- After A was restarted, the database waits until B or the witness allows it (a minute or two at most).
- Only a panel of A that cannot be reached starts the taking over. When the database breaks while the panel of A answers, nothing is taken over by itself. You do it.
- A panel that is down for long (a stopped service, an update that did not end) counts as out of reach as well.
- When A is a virtual machine that is suspended and later resumed, the time until the stop does not run while it is suspended: A can go on for a short while. After a takeover, cut the network of a suspended machine before you resume it.
- Turning it on and off interrupts the database on A for a moment. While it is on, the database cannot be stopped, and while it waits for permission it cannot be started by hand. The way out for the administrator of A is **Set free…** in the **Overview** tab.
- Only one server can take over a database by itself. While that is on, a standby on another server cannot take over as long as A answers. When two servers both take over a database because A “is down”, there are two separate databases; the panel tells you once A is back. So keep a single standby for each database.

When A is back and answers, but does not stop its database (because the key has no write permission, for example), B sends a notification and keeps trying. You are also notified when the witness does not do its part: taking over by itself does not work during that time.

When the standby stops following (the database on A went back to a moment, changed its version, or a part of the log was deleted), you get a notification. **Copy anew…** makes it again. **Remove standby…** deletes only the copy on B.

## Changing the version

- **The current image of the same version**: a backup is taken first, then the database restarts with the same data.
- **Move to another version…**: a backup is taken and loaded into a new volume with the version you choose. The name, port, password and connection details do not change. Connected apps cannot reach the database during this time. The old data is not deleted: it stays in the list as a separate, stopped database with "(old <version>)" after its name. If a step fails, the old version starts again with the same data, and the job says so if it does not answer. It is safest to try the new version first with **Restore to a new database…**.

## Common cases

- **"The setup did not finish"**: the container could not be created at all because the image could not be downloaded, and there is no data in it. **Try the setup again…** on the card continues with the same name, port and password.
- **"The container is gone"**: the container was deleted outside the panel. If its data is still in the volume, the button on the card installs the container again with the same volume, port and password.
- **The password cannot be renewed**: the PostgreSQL, MySQL, MariaDB and MongoDB password changes only while the database is running. Start it first.
- **The app cannot connect after the password is renewed**: the old password becomes invalid at once. Write the new connection string into the app's environment variables and restart the app.
- **Deleting** removes the container, the volume and the dumps on the server. It cannot be undone. The copies in the backup repository stay until the retention rule deletes them. If Docker cannot delete the container or the volume, the database stays in the list. The **Delete the record even if Docker cannot delete it** option still removes the record and the dumps, and you delete what is left behind on the server yourself.
