# Sites

The **Sites** page manages domain names, certificates, the panel's own address and the proxy in front of you. Caddy serves the sites. The panel generates Caddy's configuration, and you do not edit it by hand. The sections are in the order of the tabs on the page.

## Sites

### Domain names

- **Which site answers.** A name written in full always comes before a wildcard name. If one site has `*.example.com` and another has `api.example.com`, the second site gets the requests for `api.example.com`. The order in which the sites were added does not change the result.
- **A name that belongs to no site.** A name that reaches the server but is not written in any site gets a 404 answer. The panel's sign-in page does not open with such a name.
- **Names in Turkish and other alphabets.** You can enter names such as `çiçek.com` or `пример.рф` as they are written. The panel stores the name in the form that DNS and certificates use (`xn--iek-1lab.com`), and shows it in its readable form in the list and the form. The two forms are the same name.

### Built static sites

The files to publish for a site made with a tool such as Astro, Vite, Eleventy, VitePress or an exported Next.js are not in the repository. They are produced by a build. The **"Build before publishing"** switch in the **Deploy** tab of a static site leaves this to the panel. In every deploy (by hand, with an archive or with a push), the order is:

1. The source is put into a new release folder.
2. The commands you wrote run in order. The suggested commands are `npm ci --include=dev` and `npm run build`. If the project uses pnpm, yarn or bun, the install step recognizes it.
3. The output folder (`dist`, `build`, `out`, `_site`…) becomes the release itself. The source code, `node_modules` and `.env` are deleted.
4. The site switches to the new release. If a step fails, the release that is live is not touched.

No app keeps running on the server for this site. Caddy serves the files. Rolling back to an earlier release needs no build.

- **The build account.** The commands run with the site's own Linux account (`site-<id>`). This account cannot read the certificates, the panel's files or the apps' folders. The package cache is in the `/srv/site-builds/<id>` folder, and like the apps' caches it is cleaned at night when it goes over its limit. When the site is deleted, both the account and the folder are deleted.
- **Environment variables** are stored encrypted in the database. The build tool can write them into the pages (`VITE_…`, `PUBLIC_…`). Everyone who opens the site sees the value that is written.
- **The output cannot escape.** If the output folder, or a link inside it, points outside the release, the deploy stops.
- Projects that have code running on the server (an API, pages produced on the server) must be installed as an app.

### Sites that are off or not responding

- **A site that is turned off returns 503.** The name of a site you disabled does not fall to another site or to the panel. The visitor gets a 503 answer. No first certificate is requested for a site that is off, but one it already has is renewed. If an HTTPS site has a valid certificate, the answer also comes over HTTPS. If it has none, the browser shows a connection error.
- **If the target does not answer.** When the app or the target server does not answer, the visitor sees a short page in Turkish and English (502, 503, 504) instead of an empty error. If the target is an app on this server, Caddy waits for the answer for at most 5 seconds. In the short moment when the app restarts, requests do not get an error.
- **The target address.** The target is written as `127.0.0.1:3000` or `https://10.0.0.5:8443`. The port number must be from 1 to 65535. The site form and the path rules make the same check.

### Cache

The **Cache** tab of a site does two jobs.

**Keeping times.** They set how long browsers and the proxy servers in between keep a file, by path. Each line has one or more paths and a time at the end. The first line that fits counts:

```
/assets/* 1y
*.png *.jpg *.woff2 7d
* 0
```

- The time is written with `s`, `m`, `h`, `d` or `y`, and it is at most one year. `0` asks the server every time (the file does not download again if it has not changed). `off` keeps nothing.
- The rules are added only to successful answers that do not send their own `Cache-Control` header. Answers that send a cookie, and error pages, are left alone.
- For sites protected with a password, an allowed address list or the VPN, only the visitor's own browser keeps the copy. The proxy servers in between do not. The same applies to the answer for requests to the app that carry a cookie or session information.
- In single-page apps, the time is given only to files that really exist. The `index.html` that comes back in place of a deleted file is not kept.
- A copy in a browser cannot be taken back before the time you gave is over. Give a long time only to files whose name changes with their content.

**Cloudflare cache.** Caddy and the panel keep no copies. If your domain name goes through the Cloudflare proxy, the copies are there. **Clear the cache…** clears only this site's names, and it does not touch the other sites in the zone. When **Clear after a deploy** is on, the same job is done by itself after every successful deploy. If the site is connected to an app, the app's deploy counts. If clearing fails, the deploy stays successful, and the reason is written to the audit record. Wildcard names (`*.example.com`) cannot be cleared alone. For this, the token of the [DNS provider](settings.md#dns) needs the **Zone › Cache Purge › Purge** permission.

### Access log

The **Access log** tab of a site shows the requests that come to the site: time, response code, requested address, the visitor's IP address and the time of the response. The button on the row also opens the browser and the page the visitor came from.

- You can filter by response (for example only 5xx), and search in the address, the IP, the browser or the page the visitor came from. The newest 500 matches are shown. The filter stays in the address bar, so you can share the link.
- Records are kept for 14 days and take at most 110 MB per site. The panel sets aside the records that get old every night. On a site that gets few visits, the time is the same. **Clear log…** deletes all of it, together with what the firewall wrote for these requests. If a file that cannot be deleted remains, the panel writes its name.
- Cookies, request headers and passwords are not written. `REDACTED` is written in place of values such as `token`, `password` and `code` in the address and in the page the visitor came from. If you have a site that carries a secret in the address under another name, turn **Write the address query down too** off: the part of the address after the `?` sign is then not written at all. Older entries stay as they are.
- The log is on for every site, new and old. When **Record requests** is turned off, the records are deleted, and new requests are written nowhere. An IP address is personal data. State this in your privacy text.
- If the site is behind a proxy, the real visitor address is visible when the proxy is trusted: [Front proxy](#front-proxy).
- On the server the files are named `/var/log/caddy/site-<id>.log`. Requests whose name belongs to no site, and the panel's own requests, are in the `/var/log/caddy/access.log` file. Headers and cookies are not written to that file either, and it is kept for at most 14 days and 300 MB.

### Protection

The **Protection** tab of a site has two settings: the request limit and the web application firewall (WAF). Both work with the **protection component**, a Caddy build that contains these features. The component is installed once for all sites.

- **Install…** downloads about 60 MB and restarts Caddy. All the sites and the panel do not answer for a few seconds. Caddy's memory grows by about 100 MB. If the server does not have 256 MB of free memory, the installation does not start. If the new build does not start, the panel goes back to the old one.
- If a new panel release brings a newer build, it is installed during the night maintenance. There is again an outage of a few seconds. You can also renew it at once from **Settings › Dependencies**.
- **Remove…** works when no site has a limit or the firewall turned on.
- **The protection does not disappear silently.** If the component does not run (a restore to a new server, a deleted or changed file), the sites that have a request limit and have **Block** selected do not open unprotected: they return 503. The sites that have **Watch only** selected and those that have no rule keep running. A "Site protection that does not run" notification comes, and the panel tries to install the component again at once, and if that does not work, every night.
- The panel decides that the component is running not from the settings file but by asking the running Caddy itself. If the component's file is deleted while Caddy is running, the protection continues and the sites stay open. The panel still notifies you and puts the file back.

#### Request limit

Write a path and a limit on each line. The paths are like those in the [cache rules](#cache).

| Line | Meaning |
|---|---|
| `/login 10/1m` | 10 requests a minute to the sign-in page |
| `/api/* 100/10s` | 100 requests in 10 seconds to the API |
| `* 600/1m` | 600 requests a minute to the whole site |

- A request is counted in all the lines that it fits. A line can be at most 1000 requests and 1 hour.
- A visitor who goes over the limit gets the 429 code, the `Retry-After` header and a short explanation page until the time is up.
- Visitors are told apart by IP address. On IPv6, the /64 network is counted. All the staff of an office may come out from one address: keep the limit on the whole site wide. If the site is behind a proxy, first [trust the proxy](#front-proxy). Otherwise all the visitors count as one person.
- A page sends dozens of requests with its images and scripts.

#### Web application firewall

It recognizes known attacks such as SQL injection, XSS and command execution with the OWASP CRS rules (first level). It is a pre-filter. It does not replace keeping the app up to date.

- **Watch only** writes the suspicious requests but lets them through. Run it like this for a few days and look at what was caught with the **Findings** button.
- **Block** turns away a request that counts as an attack, with the 403 code and a short page.
- If an ordinary request is caught, open the request's details in the access log and add the rule number that is written to the **Skipped rules** field. A skipped rule does not run on the whole site.
- Apps that edit text send formatted text and code snippets as ordinary work. With **Block** selected, posts cannot be saved. In such an app, write the editor's paths in the **Paths not examined** field. For WordPress: `/wp-admin/*` and `/wp-json/*`. The firewall does not look at these paths at all, and it keeps checking the rest of the site. The request limit still applies to them.
- The request's address, headers and the first 128 KB of its body are examined. The rest passes without being checked. Responses, and raw files such as images and archives, are not examined.
- The findings are kept in the `/var/log/caddy/waf.log` file for at most 14 days and 20 MB. The file has the rule's number and name, but not the caught part of the request: that can be a password. Only root and Caddy read the file. If the site's access log is off, the findings do not appear in the tab.

### Response headers

The response headers you write in the **Access and redirects** tab of a site take the place of the header with the same name that the app sends. If you write the same name on more than one line, the values are joined in one header. A header that takes a single value (such as `Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options`) cannot be written twice. The save tells you which line is extra.

In a redirect, `*` at the end of the path covers every address below it. If the target also ends with `/*`, the rest of the path is carried there: the rule `/old/* /new/*` sends `/old/a/b` to `/new/a/b`. The part of the address after the question mark (`?page=2`) is carried too. In the target, `*` is used only in this form.

### Site password

The password given in the **Access and redirects** tab of a site is asked with the browser's own user name and password window (HTTP Basic). The password is stored as an argon2id digest and **is checked by the panel**: Caddy asks the panel before it serves anything from the site.

- One password digest is computed at a time. 8 requests wait in the queue for at most 5 seconds, and the rest get 503 and `Retry-After`. The later requests of a browser that has sent the right password do not need a new computation.
- If one address sends 10 wrong passwords to a site in 15 minutes, it is refused at that site for 15 minutes without any check (429). The right password does not lift the lock. It opens when the time is up. On IPv6, the /64 network is counted instead of the address (in the limits of sign-in, API keys and setup tokens too). The same wrong password that comes at the same time counts as one attempt.
- If the number of wrong passwords that come to a site in 15 minutes reaches the failed sign-in threshold in **Notifications › Rules**, a "Site password attempts" notification is sent. It writes the addresses that tried the most.
- Sites protected with a password **do not open while the panel is not running** (502): since the password cannot be asked, the content is not served either. This is so for a few seconds while the panel updates.
- If the sites are left when the panel is removed, the passwords are kept: the removal script converts Caddy's configuration so that Caddy itself checks the passwords. The limits that the panel holds (queue, lock, notification) go away with the panel.

### Addresses that are not published or are closed

- **Files that start with a dot are not published.** In static sites and static apps, every file and folder whose name starts with a dot (`.env`, `.env.production`, `.npmrc`, `.git`, `.htpasswd`…) returns 404, at whatever depth it is. The one exception is the top `.well-known` folder (certificate validation, `security.txt`, app links). Names with a dot below it are hidden too.
- **Addresses in a static site.** If there is no file with that name, the address `/about` opens the `about.html` file. An address that is not found is answered with the `404.html` page (with the 404 code) if there is one in the site's top folder. When the single-page app option is on, every address that is not found opens with `index.html`.
- **A site cannot be pointed at the panel's own port.** A site, path and container redirect whose target is one of this server's local addresses together with the panel's port is not saved (including `127.0.0.1`, `localhost`, the server's own addresses and forms of them such as `127.1` and `0x7f.0.0.1`). Otherwise the panel's sign-in page would open to everyone under that site's name, and the panel's "VPN only" restriction would be bypassed.
- **A site rule that cannot be read closes the site.** If the saved access rules of a site (password, address restriction, redirects) cannot be read, the site does not open unprotected: it returns 503, and the **Sites** list and the site's page say so. Saving the rules again opens the site.

### Loading the configuration

- **Order.** When a site is saved, the panel first writes the certificate files, then loads the configuration, and deletes the unused files last. The loaded configuration never points to a file that does not exist.
- **If Caddy is not running**, the configuration is validated during the save, written to the file, and Caddy is started.
- **At start.** If the panel cannot load the configuration when it starts, it keeps trying at longer intervals and gives the "The Caddy configuration cannot be loaded" warning. When the load succeeds, the warning closes.
- **A site that Caddy does not accept.** If Caddy now refuses a site that it accepted earlier (this can happen after a Caddy update or a restore), the panel finds that site, puts it on a 503 answer, and opens a warning that names it. The other sites keep being saved. Correcting the site's settings and saving opens the site. If what is refused is the change you are saving right now, the error says which site it belongs to, and the change is undone.
- **Long connections.** When a site is saved, open WebSocket connections get 10 minutes. Then they are closed and the client connects again. Downloads, uploads and live streams that are under way are not cut: they go on to their own end.
- **HTTP/3 is off.** Sites are served with HTTP/1.1 and HTTP/2. Port 443/udp is not opened in the firewall.

## Certificates

- **On a new site.** On a site added with automatic HTTPS, if the domain name does not yet point to this server, the site does not open until the certificate comes. Caddy keeps trying by itself. When the name points here, the certificate comes. If the certificate does not come, the panel gives a warning.
- **When HTTPS is turned on.** When you turn on HTTPS on a running site from its button or from the **Settings** form, the panel waits for the certificate to come for every name of the site, and writes the result to the job's log. If the certificate authority refuses a name, HTTPS is turned off again. The site stays reachable over http. Adding a new name to a site that already has HTTPS on does not affect the others. If the DNS provider is not connected for a wildcard name, the job gives an error. If you turn on HTTPS on several sites at the same time, the requests queue up. The site that is waiting is not turned off.
- **When the DNS provider is connected or removed**, the panel reloads Caddy's configuration at once. The wildcard certificates that are waiting are requested at that moment.
- **The certificates of the mail server** appear in the list under the name "Mail" as in use, and they are not deleted together with the unused ones.
- **Certificates the panel gets itself.** While the DNS provider is connected, the panel gets the certificates of wildcard names and of sites reached only through the VPN by way of DNS. "Renew now…" for these names uses the same way. When such a name is no longer needed (the VPN rule was removed, the site was deleted), the certificate is kept until it ends but is not used. For a site that is public again, Caddy gets the certificate.
- **An unused certificate.** When a site is deleted or its name changes, the certificate the panel got is not deleted at once. It is kept until it expires. If the name comes back, no new certificate is requested. You can remove a kept certificate yourself in the **Certificates** tab.
- **If a renewal fails**, the old certificate stays in place. If the panel or the agent restarts in the middle of a renewal, the old certificate is put back at start.

## Panel address

It sets the address from which the panel opens. A change restarts the panel and takes you to the new address.

- **Domain name**: it must first point to this server. Before the panel saves, it looks at where the name leads. If it leads to another address, or has no record, it does not change it and writes the reason. If the name goes through a proxy server, you can continue with **Change it all the same**. If it is left empty, the panel opens from the server's IP address.
- **Automatic HTTPS**: the domain name's certificate is obtained and renewed by itself. Sessions that were opened over plain http are closed at that time.

The risks of the panel running on plain http: [Panel security](panel-security.md#panel-running-on-plain-http).

### HTTPS without a domain name

No certificate authority that everyone knows issues a certificate for an IP address. For this reason, Caddy's own authority on the server signs the certificate.

- **The browser warns.** Because it does not know the authority, at the first opening it says "your connection is not private", and you choose to continue. The connection is still encrypted, but while the warning is there, the browser cannot verify that the server on the other side is really yours.
- **To remove the warning, add the root certificate to your device.** **Sites › Panel address › Root certificate › Download** gives the file (`atc-server-root.crt`). You add it to your operating system's or browser's trusted root certificates. The root certificate's key never leaves the server. Installing the panel as an app and browser notifications also need a trusted certificate.
- **The certificate is for a single address**: the address you open the panel from when you turn the option on (in cloud servers, the address that is visible from outside). If the server's address changes, or you open the panel from another of its addresses, the tab says so. **Save…** moves the panel to that address and has the certificate written again.
- The certificate lasts a few hours, and Caddy renews it by itself. It does not appear in the **Certificates** tab, and it does not produce an expiry warning.
- **Port 443 must be reachable from outside** (including the provider's firewall). If it is closed, the panel does not open.
- When the option is turned on, **all the sessions that were opened over plain http are closed**: a cookie that has passed over the network unencrypted does not stay valid on HTTPS.
- If the server is installed on another machine from a backup, Caddy's authority is created again. You need to download the root certificate again and add it.

If you cannot reach the panel (443 closed, the address changed), this command on the server puts the panel back on plain http. The sites and settings stay where they are:

```bash
cd /opt/atc-server/current
sudo atc setup --no-ssl --yes
```

## Front proxy

If visitors come through Cloudflare or a load balancer, say so in the **Sites › Front proxy** tab. Then sites, allow lists and the panel's sign-in limits see the visitor's address, not the proxy's. The address that a trusted proxy reports is accepted without question, so trust only a proxy that really stands in front of you.

### Cloudflare

**Trust in Cloudflare** has three options:

| Option | What it does |
| --- | --- |
| Automatic (default) | The domain names of the panel and the sites are resolved every half hour and at every site change. If one of them leads to a Cloudflare address, Cloudflare is trusted. If none does, it is not trusted. |
| Always | The addresses Cloudflare publishes are trusted in every case. |
| Never | The address Cloudflare reports is not trusted. If the sites are behind Cloudflare, all visitors appear with Cloudflare's address. |

- Cloudflare's address list is renewed once a week.
- In earlier releases, Cloudflare was trusted on every installation. After the update, the option becomes **Automatic**. A server that is in use keeps trusting as before until the domain names are resolved for the first time. If the name servers do not answer, the state does not change: because of something unknown, trust is neither given nor taken.
- The reason it is not trusted when the server is not behind Cloudflare: anyone who can send a request through Cloudflare (with their own Cloudflare account or Workers) reaches your server from Cloudflare's address and can write the visitor's address as they like.

**A server behind Cloudflare has the same hole.** It cannot be told from the address whether a request that comes from Cloudflare's address came from your account or from someone else's. In this case the tab shows the warning "The address Cloudflare reports is not verified". To close it:

1. In Cloudflare, set the SSL/TLS mode to **Full (strict)** and turn on **Authenticated Origin Pulls**.
2. With **Cloudflare client certificate › Require…**, paste the authority's certificate (PEM): the authority in Cloudflare's Authenticated Origin Pulls document, or, if you uploaded your own client certificate to Cloudflare, the authority that signed it.

After this, connections that come from Cloudflare's addresses and do not show a certificate signed by that authority are refused while TLS is being set up. Plain HTTP requests that come from the same addresses are redirected to HTTPS (so the **Flexible** mode does not work). Connections from other addresses are not affected. Cloudflare's shared authority is the same for all Cloudflare customers. To accept only your own account, upload your own client certificate to Cloudflare and give the authority that signed it here. If the authority's time runs out, the certificate is not requested, and the tab says so.

### Other proxies and the header that is read

- **Other proxies**: one address or network on each line (`203.0.113.7`, `10.0.0.0/24`). Write only the proxies that you manage yourself. The requests that come from these addresses report the visitor's address themselves. A network wider than `/8` is not accepted. If it is empty, none is trusted.
- **Only `X-Forwarded-For` is read**: the header is read from the end to the start, and the trusted proxies are skipped. `CF-Connecting-IP` is not used, because a proxy that is not Cloudflare could pass this header as if it came from the visitor, and anyone could fake their address.
- Not a chain, only the visitor's address goes to the site and the panel. In the request that goes to the panel, Caddy sends a signature derived from `APP_KEY` in the `x-atc-proxy` header. If this signature is missing, `X-Forwarded-For` is ignored, and the connection's own address is used.
- The VPN restriction always looks at the connection's own address ([VPN](vpn.md)).
- The detailed answer of the `/api/health` address (`?deep=1`, `?usage=1`) is given only when it is asked from the server itself and on the panel's own port. A proxy saying "the visitor is 127.0.0.1" is not enough.

### Caddy settings

**Caddy settings** in the **Sites › Front proxy** tab apply to all sites.

#### Certificate e-mail

When no address is given, certificates are obtained only from Let's Encrypt. When you write an address, it is reported to the Let's Encrypt and ZeroSSL accounts. When Let's Encrypt cannot issue a certificate (limit exceeded, outage), ZeroSSL is tried. Existing certificates do not change.

#### Custom request headers

Caddy drops request headers that have an underscore or a dot in their name (`x_api_key`, `x.trace.id`) without passing them to the app. If your app expects such a header, write its name in this list. Names that contain a hyphen (`X-Api-Key`) are always passed and are not written in the list. Two limits to know:

- Headers with underscores and dots that are not in the list are dropped silently. The request is not refused.
- If the headers of a request go over 16 KiB in total (mostly very big cookies), the request is refused with a 431 answer. This limit cannot be changed from the panel.
