# Mail

The **Mail** page installs an optional mail server on this server: mailboxes with your own domain name, sending, receiving, and reading from a phone and a computer (IMAP). [docker-mailserver](https://github.com/docker-mailserver/docker-mailserver) runs underneath. On a server where it is not installed, no container runs for mail and no port is opened.

## Before you install

- You need a **fixed IP address** and a **domain name**.
- **Docker** must be installed. If it is not, the page offers to install it.
- At idle it uses about **160 MB of memory** and **1 GB of disk** for the image.
- Ports **25, 465, 587 and 993** must be free, and they must be opened in your server provider's firewall. If the server's own mail program (most often Postfix) holds them, the page offers to switch it off: the **Switch off …** button stops the program and keeps it from starting with the server, and it does not delete it. If another program holds a port, the panel tells you and you stop it yourself.
- Many providers keep outgoing port 25 closed. To send directly, you need to have it opened.

## Setup

1. Point a name such as `mail.yourdomain.com` to this server's IP address. This name cannot be used on a site.
2. Press the **Set up a mail server…** button. Enter the server's mail name, the first mail address and its password (twice). The password is not stored, only its digest is kept.
3. The panel gets the certificate, downloads the image and starts the server.

If the certificate cannot be obtained at once, the server starts with a **temporary, self-signed** certificate, and the page says so. The panel looks once an hour. When the real certificate comes, it takes effect without a restart.

A certificate that you uploaded to the panel is used only if it covers this name and comes from an authority that everyone recognizes. Mail programs do not accept a Cloudflare Origin certificate or a certificate from an in-house authority. The panel gets a separate certificate for this name.

## Mailboxes

A mailbox is made of an address, a password and an optional size limit. The list shows how full each mailbox is. No new mail enters a full mailbox. The last mailbox cannot be deleted, because the mail server runs with at least one mailbox.

**Deleting a mailbox** also deletes the mail in it. If the mail cannot be deleted at that moment, the panel tries again every hour. Until it is deleted, a new mailbox cannot be opened with the same address, so that a new mailbox is not opened with the old one's mail.

### Connecting from a phone and a computer

**Connection details…** in the mailbox's menu shows these. In the mail app, add an IMAP account:

| Field | Value |
| --- | --- |
| User name | the full mail address |
| Incoming server (IMAP) | the server's mail name, port 993, SSL/TLS |
| Outgoing server (SMTP) | the server's mail name, port 465, SSL/TLS (or 587, STARTTLS) |

## Aliases

An alias is an address that has no mailbox. Incoming mail is forwarded to at most 20 addresses, and these can also be at another provider. The owner of the target mailbox can send mail from the alias.

The addresses `postmaster@`, `abuse@` and `mailreports@` must exist on every domain. Until you open a mailbox or alias for them, the mail of these addresses goes to the first mailbox of the domain.

## Domains

These are the domain names for which the server receives mail. A signing key (DKIM, RSA 2048) is generated for every domain that is added. The private key stays in the panel, encrypted. A domain that has a mailbox or alias cannot be deleted.

Changes are applied in a few seconds without restarting the server. The one exception is deleting the first domain that was added: the server's warnings go to it, so the mail server restarts.

## DNS

The **DNS** tab shows the records that are needed for each domain, their current state and their values. If your domain is in the DNS account that is connected to the panel, **Write the records to DNS…** first lists the changes it will make, and writes them when you confirm. If one of them is refused, those already written are taken back. The changes are noted before they are written: if the provider stops answering half way or the panel stops, the old records are put back by themselves within an hour; if they cannot be, the panel names them and tries again every hour. A record somebody else changed meanwhile is left alone, and you are told so. If it is at another provider, you copy the values and add them by hand.

| Record | What it is for |
| --- | --- |
| Server address (A) | The mail name points to this server. The Cloudflare proxy (orange cloud) must be off. No IPv6 record is asked for, because the mail server listens only on IPv4. |
| MX | The server where incoming mail is delivered. |
| SPF | Who can send from this domain. Existing permissions are kept. If there is more than one SPF record, they are merged into one record. |
| DKIM | The public key that verifies the signature of the mail that is sent. |
| DMARC | What to do with fake mail sent in your name. Your existing rule is not touched. If your SPF record has other senders, the rule only watches at first (`p=none`). If not, fake mail goes to the spam folder (`p=quarantine`). |
| MTA-STS | Mail that comes to you is carried only encrypted. The panel publishes the rule page. Until the real certificate comes, it is in test mode. |
| TLS-RPT | The reports that come in if encrypted delivery fails. |
| Auto configuration | Apps such as Thunderbird find the connection details themselves. |

The reports come to the `mailreports@` address, that is, to the first mailbox of the domain. If the domain's mail is at another provider, when the MX record changes, new mail comes to this server. Old mail is not moved.

## Sending

The **Sending** tab sets the path of outgoing mail:

- **Directly**: the mail goes to the recipient's server. Your provider must have opened outgoing port 25.
- **Sending service**: the mail of all domains goes through an SMTP service (Brevo, Amazon SES, Mailgun and the like). It connects with port 587, 2525 or 25 and with STARTTLS. 465 is not supported. The password stays in the panel, encrypted, and it is sent only to the server whose certificate belongs to that address. Also add the DNS records that the service asks for.

**Test mail** sends from the mailbox you choose and shows the answer of the server on the other side. If that server does not take the mail, the panel reads its reply and writes what happened, why, and what to do step by step. For example, if Microsoft blocks the address of your server, the link to the request form and the text for the company you rent the server from are ready. The **Waiting mail** card has the same explanation under each recipient. The reply of the other server itself is under **What do I do?**.

**Waiting mail** shows the mail that could not be delivered yet and the reasons. The server tries again by itself for five days. You can check all of them at once, or delete them.

If an app on this server will send mail, there are environment variables to copy in the mailbox's **Connection details…** window.

## Delivery score

The **Delivery score** tab scores out of 100 the settings that your mail needs to be accepted on the other side: the address of the server name, reverse DNS (PTR), outgoing port 25, the certificate, blocklists, MX, SPF, DKIM, DMARC and the encryption rule. Each shortcoming is a task in the **To do** card: how many points it gains, the reason, where to do it, the steps and the values to copy. The task that gains the most points comes first. The panel measures again every night. You can measure at once with **Check now**.

- Only the place where you rent the server can change the reverse DNS. The panel shows the value to write and the text of the support request for that company.
- Spamhaus does not answer questions that come from public DNS servers. In that case the panel does not count it as "listed". It gives you a link so that you can look yourself.
- If you use a sending service, reverse DNS, port 25 and the blocklists are the service's responsibility, and they get full score.
- 100 points shows that the technical settings are complete. The history of your IP address, the age of your domain and what you write also affect the result.

The **Reports of receivers (DMARC)** card summarizes the last 30 days of the DMARC reports that receivers such as Gmail send: how much mail was verified, and from which address the mail that was not verified came. The reports come to the `mailreports@` address. If you forward this address to another provider, the summary stays empty. Reports that were read before 1.68.4 are recognized by their content. Reports whose mail is no longer in the mailbox are also counted in the summary for 30 days. If you ran 1.68.4 or 1.68.5 and the mailbox was restored from a backup before that, a few reports from that period may be missing from the summary.

## Server

The state of the mail server, its certificate, webmail, blocked addresses, and turning off and removal are in this tab.

### Webmail

The **Webmail** card in the **Server** tab installs Roundcube, which opens mailboxes from the browser. The panel suggests the name of the mail server and an address (`webmail.yourdomain`). Open the address with HTTPS, because your password passes through it. You sign in with the mailbox's full address and password.

The switch of the card turns webmail off and on. The mailboxes and mail programs are not affected. Updating and removal are in the **App store › Installed** tab. Webmail connects to the mail server from inside the same server, and the connection does not go outside.

### Turning off and removing

- **Turning off** removes the container and closes the ports. The mailboxes and mail stop. The sending servers try the mail again for a few days.
- **Removing** also deletes the settings. You can keep the mailboxes and mail, or delete them together. What is kept comes back when you install again. The dialog lists the DNS records that lead to this server (address, MX, SPF, DKIM, DMARC, the encryption rule and its report, automatic setup) and removes them at the DNS provider once you confirm. Records that lead to another provider, the other senders in SPF, and names that one of your sites uses are not touched. If the DMARC or encryption reports also go to other addresses, or if it is not certain that the panel wrote the policy, only the report address of this server is taken out and the policy stays. Policies written before 1.88.0 stay as well, because who wrote them is not known. If the provider refuses to delete a record, or if the mail server cannot be removed, the deleted records are written back. If the panel stops meanwhile, or if the domain cannot be reached, it tries again every hour. If you or somebody else changed the record in the meantime, that one stays and the panel notifies you which record it is. Records in a domain that the panel cannot reach are shown so that you can delete them by hand.

The mail server's stack (`atc-mail`) appears on the Docker page, but it is changed only from the Mail page.

### Security

- An IP address that tries a wrong password ten times in one hour is blocked for an hour. It doubles each time it repeats, up to one week. The blocked ones are in the **Blocked addresses** card in the **Server** tab, and you can remove them from there. A phone that has an old password left on it can be blocked this way too. Private network addresses are not blocked, because webmail and the apps on the server connect from there.
- Nobody can send mail without signing in. No network is trusted.
- An account can send only from its own address.
- The certificate's private key never comes to the panel. The root agent copies it from Caddy to the mail folder.

## Notifications

The panel looks every ten minutes and notifies you about the following:

- The mail server is not running when it should be, or it is running but does not pass the health check (in two looks in a row). The "running again" notification comes only when the health check passes.
- Less than 7 days remain until the certificate expires.
- The encryption policy (MTA-STS) changed. The policy changes together with the certificate. If the domain name is in the connected DNS account, the panel also renews the number in DNS. If it cannot, the notification is critical and tells you the value to write in the record: sending servers do not read the new policy until the number changes.
- A mailbox that has a size limit is 90% full.
- A mailbox sent mail to 200 or more recipients in the last hour. If you did not do this, its password may have been stolen: change the password, and delete the waiting mail in the **Sending** tab.
- At least three mails could not be sent for more than four hours. The reasons are in the queue on the **Sending** tab.

## Backup and restore

The nightly backup covers the mailboxes, the mail and the settings. For this, backing up the Docker data must be on in the plan (it is on at installation). To restore, open a file backup in the **Backups › Snapshots** tab:

- **Docker › atc-mail**: returns the whole mail server (the mail, mailboxes, passwords, signing keys) to its state on that day. The mail that came after the backup, and the mailboxes, aliases and domains opened after the backup, are gone.
- **Panel data › Mailboxes**: adds the domains, mailboxes, aliases and the sending service in the backup to today's. For the same address, the one in the backup takes the place. Records that are not in the backup and today's mail are not touched: if there is no sending service in the backup, today's stays. The address and password of a mailbox you deleted by mistake come back this way. The mail inside it does not.

If the same domain stands on this server, today's signing key is kept, because your DNS record points to it. If you are restoring to another server, change the server address (A) record to the new IP address.

- While a restore is in progress, no other change can be made to the mail server, no DNS record can be written and the queue cannot be touched. The panel says so. If there is a mailbox deletion, DNS writing or certificate job in progress, it first waits for that to end.
- The restore ends when the mail server starts with this server's files and passes the health check. If it cannot start, everything is returned to its previous state.
- A backup can also be restored to another server. The signing keys and the sending service's password are encrypted again with the new panel's key.
