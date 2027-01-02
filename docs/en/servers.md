# Other servers

The **Other servers** window opens from any page, with the icon after **Files** at the top of the menu. It shows several of your servers in one place: which one answers, how full the CPU, memory and disk are, and whether there are open alerts.

Every server has its own panel and works on its own. This panel asks the others. Whether it can change something on them depends on the permissions of the key that the other panel gave. With a key that only has read permission, it cannot change anything. If one goes down, the others are not affected. To do work on a server, the connection button in its row opens that server's panel in a new tab. You sign in there with your own account.

## Installing on a new server

If you have an empty server, this panel installs the panel there. The server must run an operating system that the panel supports, and it must be reachable from this server over SSH.

1. Press the **Add server…** button and choose the **Without the panel** option.
2. Write the name, the server address, the SSH port and the user. The user must be `root` or must be able to use sudo without asking for a password. You sign in with a password or with a private key.
3. **Domain of the panel** is optional. If you write it, the domain name must already point to that server, and the panel opens with `https`. If you do not write it, the panel is watched at `http://<server address>`, and you need to accept this separately.
4. Press the **Continue** button. The window writes the fingerprint of the key that the server shows. You should see the same fingerprint in your server provider's console too, and the window gives the command for it. If it is different, do not install: the server you are connecting to may not be yours. A password or a private key is not sent anywhere before you confirm.
5. Press the **The fingerprint is right, install** button. The installation takes a few minutes, and its log streams in the window.

When it ends, the server appears in the list with the **No first account** badge. **Open the first account…** in the row menu gives the setup token and the link of the setup page. When the first account is opened, the copy of the token here is deleted.

- The password, the private key and the key's password are not stored. They are not written to the log either.
- The installed release is the same as this panel's release. The server downloads the release from GitHub itself, so it must be able to reach the internet. If your update settings name a private repository, the server cannot download it, because your GitHub access token is not sent there.
- You can cancel the installation at any stage: the key that was created on the other server is deleted, and the server does not enter the list. The panel that was installed stays where it is.
- Only one installation is done to the same machine at a time. Even if the address is written differently, the machine is recognized from its SSH key.
- If the installation is cut off halfway, start it again with the same details. If the panel is already installed, it is not installed from the beginning. It is only added to the list.
- If another program uses port 80 or 443, the installation stops without changing anything and writes the reason.

## Adding a server that is already installed

The panel on the other server must be installed and be 1.77.0 or newer.

1. In the other panel, in the **Settings › API** tab, press the **Add a key…** button. To watch the server, give **Read** for **Server** and **Alerts**, and leave the other sections at **None**. If you will also manage that server from here, add the permissions [below](#managing-the-servers-from-here). If you write this server's address in the **Allowed addresses** field, the key cannot be used from anywhere else.
2. In this panel, press the **Add server…** button. With **Has the panel** selected, enter the name, the panel address and the key.

You can also create the key from the terminal: on the other server, `sudo atc pair <name of this server>` writes the address and the key. `sudo atc pair --remove <name>` deletes this key. This key is only enough for watching.

The connection is tested before it is saved. If no answer comes, or if the key's permission is missing, the reason is written under the field.

- The address must start with `https://`. With an `http://` address, the key travels over the network as plain text. Accept this only for a VPN or a local network.
- The key is stored encrypted and is not shown again. If you change the address, you need to enter the key again.
- **Group** is optional. Servers with the same group stand together in the list and can be updated together.
- At most 50 servers can be added. The same server cannot be added twice.

## Monitoring and notifications

Every server is asked once a minute. If no answer comes three times in a row, a notification is sent. If the server does not accept the key, or another server is at the address, the notification comes at the first look and its title says why. When the server answers correctly again, the notification closes. If this panel's own DNS is not working, the other servers are not blamed.

The other server's own alerts (disk, service, backup) are only visible here. That server's panel sends the notifications to its own channels.

**Details…** shows the last answer: the panel version, uptime, load, use and open alerts. For a server that does not answer, these belong to the moment the last answer was received.

If the last attempt failed, or the last answer is older than five minutes, the state reads **Cannot be confirmed now**. After three failed attempts in a row it reads **Not responding**, and a notification goes out.

## Managing the servers from here

The permissions of the key that you create in the other panel decide what can be done from here:

| What is done from here | Permission of the key |
| --- | --- |
| Updating the panel | **Server**: Write |
| Seeing the apps; starting, stopping and restarting them | **Apps**: Read; Write |
| Seeing the containers; starting, stopping and restarting them | **Docker**: Read; Write |
| Seeing the system services; starting, stopping and restarting them | **Services**: Read; Write |
| [Keeping a standby of a database here and taking over](databases.md#standby-server-and-taking-over) | **Databases**: Write |

The permissions of a key do not change later. For a server that you added before, create a new key in the other panel and write it in the **Edit…** window of the row menu.

Keys with write permission are kept in this panel, so somebody who gets in here can manage the other servers too. Give only the permissions that you will use, and write the address of this server in the **Allowed addresses** field of the key.

**Apps and services…** (in the row menu) shows what runs on the other server at that moment. The release of the other server must be 1.96.0 or newer. What you start and stop is written to the audit log of that server with the name of the key.

**Update the panels…** updates the servers that have a new release waiting, in turn:

1. The first server in the list is updated on its own. The work that runs on that server is waited for.
2. The new release is watched for a minute. If the panel answers, the release is right and no new critical alert was opened, the next ones follow. You choose how many are updated at the same time.
3. If the update fails on a server, if the server goes back to the old release, if it does not answer for ten minutes or if a new critical alert is opened, the next ones are not begun. Those that are being updated at the same time finish their own update.

All servers move to the release that the first one moved to. If a newer release is published in between, the job stops. Cancelling the job keeps it from beginning another server. An update that began on a server goes on there. The panel of this server is not in the list. Update it in the **Settings › Updates** tab.

## Removing from the list

**Remove from the list…** ends the monitoring and deletes the saved key. If a standby of a database here depends on that server, you are asked to remove the standby first. Nothing changes on the other server. Revoke the key separately in the **Settings › API** tab there.
