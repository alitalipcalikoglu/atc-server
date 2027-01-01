# WireGuard VPN

The panel sets up a WireGuard tunnel on the server and manages its devices. You find the VPN in the **Server › VPN** tab. This page describes the setup, the devices, the connection address and opening the panel or SSH only to the VPN.

## What it does

- The `wg0` interface is created on the server. Devices reach only the VPN network through this tunnel. Their internet traffic goes through their own connection (`AllowedIPs` in the device file is only the VPN subnet).
- The tunnel runs over UDP. The default port is 51820 and the default subnet is `10.88.0.0/24`.
- If you want, you open sites, apps, the panel, SSH or a single port only to the VPN devices (below).

## Setup

1. In the **Server › VPN** tab, press the **Install WireGuard…** button. The `wireguard-tools` and `dnsmasq-base` packages are installed. No service on the server is restarted and no port is opened.
2. With **Set up the VPN…**, enter the following:
   - **UDP port**: from 1 to 65535.
   - **Subnet**: a private IPv4 network, from `/16` to `/29`. It must not overlap another network of the server. It cannot be changed after setup.
   - **Connection address**: the public IP address or domain name through which devices reach the server.
   - **Private DNS**: if on, devices ask for names from the server's VPN address (below).
3. During setup, the server's key pair is generated. The private key is stored encrypted with `APP_KEY`. If the firewall is on, an allow rule is added for the VPN port.

All of these actions are written to the audit log. The keys are not written.

If the server has a `wg0` connection that the panel did not set up, the panel leaves it alone and does not set up a VPN; the tab says so. The panel's own file starts with the line `# Written by ATC Server`. To use the panel's VPN, move the existing connection to another name or remove it.

## Devices

A phone or a computer is a device.

- **Add a device…**: give it a name (at most 40 characters; letters, digits, spaces, dots, hyphens, underscores). At most 250 devices can be added. The device gets an address in the VPN network and a key pair.
- The device's private key is **not stored** on the server. The configuration file and the QR code are shown **once**, only when the device is added or new keys are given. On a phone, in the WireGuard app, choose Add tunnel › Scan QR code. On a computer, download the file and add it to the app as a tunnel. When you close the window, you cannot see the file again.
- **Give new keys…**: the old file becomes invalid at once, and the new one is shown once. Use it for a lost device or a leaked file.
- **Disable…** / **Enable…**: the device's connection is cut or restored without deleting it. The same file stays valid.
- **Delete…**: the device's key is deleted, it can no longer connect, and it is removed from the access rules.
- The table shows each device's state, the time of its last handshake and its total traffic. A device counts as "Connected" within 180 seconds after its last handshake. The last connection and the total traffic are sampled and stored every 5 minutes.

## Connection address

WireGuard sends UDP straight to the server. For this reason the address cannot be any of the following, and the panel does not save it:

- **A domain name that goes to Cloudflare's proxy** (orange cloud on): Cloudflare does not pass UDP traffic to the server. The device stays "Not connected" without saying anything. The panel checks the ranges that Cloudflare publishes.
- **A private (local network) address**: it cannot be reached from the internet.
- **A domain name that does not resolve**.

Enter the server's public IP address, or a domain name whose proxy is off (DNS only). The panel suggests an address.

## Port and address change

With **VPN settings…** you change the port, the connection address and the private DNS. When the port or the address changes, the files on the devices become old: give every device new keys and load its file again.

While there is a "VPN only" rule for the panel or SSH, **the VPN port cannot be changed**, because the files on the devices carry the old port and nobody would be able to connect. Remove those rules first. Removing the VPN completely is free. It removes the rules too.

## Private DNS

When it is on, devices ask for names from the server's VPN address. The names of sites that are open only to the VPN go to the server, and the others go to the server's resolver. If `example.com` is open only to the VPN, `shop.example.com` is not affected by it. All the names below it go to the server only if `*.example.com` is added. The public IPv6 records of these names are not given to devices. In this way, internal names that have no public DNS record work too. In the card, the state appears as "Running", "On, not running" or "Off".

## Access only through the VPN

In the **Access only through the VPN** table (and in the "VPN access" card in the site and app settings), you choose a target: a site, an app, the panel, SSH or a port. Only the devices you choose (or "Every device") reach the target.

- For sites and apps, Caddy returns 403 to everyone else, and the port itself is also closed to everything outside the VPN in the firewall.
- SSH's port and ports 80 and 443 cannot be closed with the **Port** kind. The panel asks you to choose the **SSH**, **Panel** or **Site** kind instead. Those kinds check whether the rule would leave you outside. A rule like this that was added earlier also keeps the last device from being removed.
- A port that a container publishes goes through Docker's own path and skips the firewall. For this reason, the panel also closes every VPN-only port (the site, app, SSH and port rules) on the Docker side. A container that starts to publish the port later stays closed too.
- While the panel is open only to the VPN, repository servers such as GitHub cannot reach the panel either: the automatic deploy call does not arrive. The panel itself looks at the branch's last commit once an hour and deploys the new one. If you do not want to wait, deploy by hand.
- The panel reads whether the rules are really in force from the running rules of the firewall and of Docker, separately for IPv4 and IPv6. It also checks that the packets really reach these rules, and whether an earlier rule opens the port. If a port stayed open or the rules could not be read, the VPN tab and **Security › Findings** say so. The ports that an allowed device cannot enter appear in the VPN tab. When an action that changes the VPN or the firewall ends, the same check is made, and if there is a problem, it is written in the result of the action. The server sets up the rule on the Docker side again by itself. The ones in the firewall are set up again when the VPN settings are saved again.
- If the firewall has a rule of yours that lets everybody in to the same port, the VPN-only rule stands above it and closes the port. Your rule is not deleted. It counts again when you remove the VPN-only rule.
- For a rule to be saved, the **firewall must be on** (**Security › Firewall**). While a port is open only to the VPN, the panel does not turn the firewall off, and it names those ports. Remove the rules first. If the firewall is turned off outside the panel, these ports are open to everyone, and they are shown that way. If another program deletes the rules while the firewall is on, the panel sets them again within half an hour and writes this to the audit log.
- While the VPN is off, the allow list matches nobody: the target stays closed to everyone and is not opened to the internet.
- An app's rule also applies to the paths of the site that serves it.

### Not locking yourself out

- The **panel** rule is saved only if you opened this page from an allowed device, through the VPN.
- For the **SSH** rule, you must have opened the page from an allowed device through the VPN, or an allowed device must be connected right now. If the server's SSH ports cannot be read (`sshd -T`), the rule is not saved. Nothing changes, so that the wrong port is not protected.
- While the panel or SSH is open only to the VPN, you cannot delete or disable **the last allowed device**, give it new keys, or turn off the VPN. You are asked to remove that rule first.
- On a server that nobody can already enter, these checks refuse nothing.

If you still end up locked out, the `sudo atc recover open-access` command on the server removes the "VPN only" rule for the panel and SSH. See [Installation, Signing in to the panel again](installation.md#12-signing-in-to-the-panel-again).

## Devices that cannot connect

If a device has never connected, the panel looks at the packet counter of the firewall rule for the VPN port and writes a line:

| Counter | Meaning | What to do |
| --- | --- | --- |
| No packets at all | Packets do not reach the server: the provider's firewall (such as the security group in the cloud panel) closes the port, or the address on the device is wrong. | Open `port/udp` at the provider. Check the endpoint address on the device. |
| Packets, no handshake | Packets arrive but the keys do not match: the configuration on the device is old. | Give the device new keys and scan the new QR code. |

## Backup and restore

The VPN is one of the **Panel data** parts of a backup (together with monitoring, tasks, DNS and your own templates). The backup carries the VPN settings, the devices and the access rules. The devices' private keys are not in the backup either, because they are not on the server.

When you restore:

- **The panel and SSH rules are not taken**: because of the risk of locking out. Add them by hand afterwards.
- If the VPN is already set up on this server, its address and port are kept.
- If the VPN server key in the backup is different from this server's key, the devices are not taken.
- After you move to another server, you need to correct the server address on the devices to match the new server (the warning after restore on the Backups page reminds you of this).
- If WireGuard cannot apply the new state after the records are written, the records go back to their old state.

Details: [Backup and restore](backups.md).
