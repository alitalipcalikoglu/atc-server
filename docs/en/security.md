# Security

The **Security** page manages the server's doors: the firewall, SSH, Linux users and fail2ban. The panel's own sign-in and privileges are in separate documents: [Settings, Sign-in security](settings.md#sign-in-security) and [Panel security](panel-security.md).

## Overview

The **Findings** card lists the risks that the server leaves open at the moment, with their severity (High or Medium). Each one is fixed in the related tab:

- The panel runs over plain http ([Panel running on plain http](panel-security.md#panel-running-on-plain-http)). It is fixed in the **Sites › Panel address** tab.
- The firewall is off or is not installed.
- Docker ports skip the firewall (container ports are open to all addresses, and Docker lets them pass before the rules). In the stacks that the panel installs, a port written without an address (`8080:80`) is opened only on `127.0.0.1` by itself. The finding is for containers that are deliberately opened to every address, such as `0.0.0.0:8080:80`, or that are started outside the panel. To close it, write `127.0.0.1:` at the start of the port in the compose file and deploy the stack again.
- Docker's open ports could not be read (Docker does not answer). It is not known whether a container is open to the outside. The finding goes away by itself when Docker answers again.
- The guard of VPN-only ports is missing (the rule is not in force, or the firewall is off). The ports are written in the **Server › VPN** tab.
- The guard of VPN-only ports could not be checked (the running rules of the firewall or of Docker could not be read).
- SSH password sign-in is on. Root can sign in with a password.
- A change in the SSH settings or in the firewall is in its trial period and is waiting for confirmation ([Trial period](#trial-period)).
- fail2ban is not installed or is not running.

If there is no finding, it says "All clear". The number of findings is also shown on the panel's home page.

### Trial period

A change that could leave you outside the server is applied at once but is not permanent: a warning that shows the remaining time appears at the top of the page. After you see that you can reach the server and the panel with the new settings, you confirm with **Keep the change**. If it is not confirmed before the time is up, the server goes back by itself to the settings from before the change. This way, an SSH port that is not open in the provider's firewall, or a rule that closes the path to the panel, cannot cut off access to the server for good.

| Change | Time |
| --- | --- |
| The SSH port, turning off password sign-in, narrowing root sign-in | 10 minutes |
| Turning on the firewall, adding a Deny rule, deleting an Allow or Limit rule | 5 minutes |

- Changes that widen access (turning on password sign-in, adding an allow rule, turning off the firewall) do not enter the trial period.
- New changes made during the trial period restart the time. If they are not confirmed, all of them are undone together, and the last confirmed state returns.
- **Go back to the earlier settings…** undoes it without waiting for the time.
- The server's own timer does the return (`systemctl list-timers 'atc-undo-*'`). It happens even if the panel or the server service is not running at that moment. If the server restarts meanwhile, it is completed at start. When a return happens, the panel sends a notification ("Security change that was undone" on the **Notifications** page) and writes it in the related tab for one day.
- If SSH is open only to the VPN, on a return the VPN guard also goes back to the old port.
- After you change the SSH port and confirm, the firewall rule that the panel opened for the old port is deleted. The rules you added yourself are not touched.
- The SSH and firewall settings restored from a backup also enter the trial period. The job log says so.
- If there is a trial period waiting when the panel is removed, it is ended: the settings at that moment stay, and it does not go back later ([Removal](installation.md)).
- What is undone is only SSH's settings that the panel wrote, and the firewall's rules and its on or off state. Users, keys and fail2ban settings do not enter the trial period (the lockout checks before saving apply to them).

## Firewall

The firewall is managed with `ufw`.

- While it is on, incoming connections are refused by default, and only the rules let them pass. When you turn it on, the SSH port and the panel's ports 80/443 are allowed automatically. Existing SSH sessions are not cut.
- Rule: port (single, list or range), protocol, action (Allow, Deny, Limit), optional source address and a note. **Limit** blocks more than 6 connections from the same address in 30 seconds.
- **Where the rule goes.** The firewall applies the first rule that fits. A new rule is put before the first rule that covers the same ports and addresses and says the opposite: a Deny for `8080` works while `8000:9000` is open. A narrower rule that disagrees with only a part of the new one (`8080` is allowed, `8000:9000` is denied) stays in front, and the panel says so.
- **Lockout checks**: if the SSH ports cannot be read, the firewall is not turned on. If a rule added by hand closes SSH to everyone, the firewall is not turned on, and the rule to delete is shown. When you delete the rule that allows the SSH port, a warning appears.
- Turning on the firewall, adding a rule that blocks, and deleting a rule that allows enter the [trial period](#trial-period). If they are not confirmed, the firewall goes back to its earlier rules and state. Other rules you added during the trial go too, and the notification names them. If SSH was moved to another port in the meantime, that port stays allowed. If you turn the firewall off during the trial, the trial ends and the firewall stays off. A change that stops half way is undone at once.
- If the firewall is turned off, all ports stay open. The rules are kept but not applied. While a port is open only to the VPN ([VPN](vpn.md)), the panel does not turn the firewall off.

## SSH

You set the SSH port, root sign-in (On, Keys only, Off) and password sign-in. When you save, sshd is reloaded. Open sessions are not cut.

- Changing the port, turning off password sign-in and narrowing root sign-in enter the [trial period](#trial-period). Without closing your open SSH session, open a second session with the new settings. If it opens, keep the change. If it is not confirmed, SSH is reloaded with its earlier settings.
- When the port changes, an allow rule for the new port is added to the firewall. If sshd also listens on other ports (from other configuration files), the list is shown. The change here does not close them.
- Saves that are refused: for "Keys only", if root has no key; for turning off password sign-in, if there is no sudo user who has a key; if no administrator who can sign in with SSH would be left after the change; and if another sshd configuration file overrides this setting.
- If sshd does not start with the new settings, the earlier settings are restored, and SSH is started with them. If it does not start with them either, the page says so: at that moment you cannot sign in to the server with SSH. Without closing the session, look at the cause with `systemctl status ssh` on the Terminal page. After you fix it, `systemctl reset-failed ssh ssh.socket` and `systemctl restart ssh` bring SSH back.
- Settings can be saved one after another: systemd's "five starts in ten seconds" limit does not count the panel's own restarts.

## Users

The shell users who can sign in to the server are listed, with their sudo rights and the number of SSH keys. From here you add a user, change a user's password, give or take away sudo, add an SSH public key, and delete (the panel's "Add key…" window also shows the steps to generate a key). If no administrator who can sign in with SSH would be left without this user, taking away sudo, deleting a key and deleting the user are refused.

- To count as "able to sign in with SSH", it must really be possible for the account to be accepted. An expired account, an account that the SSH settings leave out (`AllowUsers`, `DenyGroups` and the like), and an account whose key file has permissions that SSH does not accept are not counted.
- When a user is deleted, the sign-in is first closed and the processes are terminated. If the deletion is cut off halfway, the account goes back to its earlier sign-in state. If it cannot, the page says the account stayed closed.

## fail2ban

If fail2ban is not installed, you install it from here. Once installed, it turns on for SSH. You set the number of failures, the time, the ban time and the ignored addresses (at most 50). The banned addresses are listed. You ban and unban by hand. If the ban time is `-1`, it is permanent. The settings of a fail2ban that is turned off are saved and checked; the service is not started. Do not ban your own address.
