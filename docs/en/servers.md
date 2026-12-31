# Other servers

The **Other servers** window opens from any page, with the icon after **Files** at the top of the menu. It shows several of your servers in one place: which one answers, how full the CPU, memory and disk are, and whether there are open alerts.

Every server has its own panel and works on its own. This panel only asks the others. It cannot change anything on them. If one goes down, the others are not affected. To do work on a server, the connection button in its row opens that server's panel in a new tab. You sign in there with your own account.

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

1. In the other panel, in the **Settings › API** tab, press the **Add a key…** button. Give **Read** for **Server** and **Alerts**, and leave the other sections at **None**. If you write this server's address in the **Allowed addresses** field, the key cannot be used from anywhere else.
2. In this panel, press the **Add server…** button. With **Has the panel** selected, enter the name, the panel address and the key.

You can also create the key from the terminal: on the other server, `sudo atc pair <name of this server>` writes the address and the key. `sudo atc pair --remove <name>` deletes this key.

The connection is tested before it is saved. If no answer comes, or if the key's permission is missing, the reason is written under the field.

- The address must start with `https://`. With an `http://` address, the key travels over the network as plain text. Accept this only for a VPN or a local network.
- The key is stored encrypted and is not shown again. If you change the address, you need to enter the key again.
- At most 50 servers can be added. The same server cannot be added twice.

## Monitoring and notifications

Every server is asked once a minute. If no answer comes three times in a row, a notification is sent. If the server does not accept the key, or another server is at the address, the notification comes at the first look and its title says why. When the server answers correctly again, the notification closes. If this panel's own DNS is not working, the other servers are not blamed.

The other server's own alerts (disk, service, backup) are only visible here. That server's panel sends the notifications to its own channels.

**Details…** shows the last answer: the panel version, uptime, load, use and open alerts. For a server that does not answer, these belong to the moment the last answer was received.

If the last attempt failed, or the last answer is older than five minutes, the state reads **Cannot be confirmed now**. After three failed attempts in a row it reads **Not responding**, and a notification goes out.

## Removing from the list

**Remove from the list…** ends the monitoring and deletes the saved key. Nothing changes on the other server. Revoke the key separately in the **Settings › API** tab there.
