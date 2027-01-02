# REST API

The panel's REST API lets scripts and other systems use the panel with a key. Write requests run the panel's own actions: the same checks, the same jobs, the same audit records. There is no second application.

## Creating a key

1. In the **Settings › API** tab, press the **Add a key…** button.
2. Give it a name (at most 40 characters; letters, digits, spaces, dots, hyphens). There cannot be two keys with the same name.
3. Choose a permission for the sections: **None**, **Read** or **Write**. You must choose read or write in at least one section.
4. If you want, choose **Valid for**: no limit, 1, 7, 30, 90 or 365 days.
5. If you want, write **Allowed addresses**: one IP address or range on each line (`203.0.113.10`, `10.0.0.0/8`), at most 20 lines. If it is empty, the key is used from every address. If it is filled, a request that comes from another address gets 403.
6. Press **Create the key**. The key starts with `atc_` and is **shown only once, in this window**. The panel stores only its SHA-256 digest and its first characters. If you lose it, revoke the key and create a new one.

There can be at most 50 keys.

## Permissions

Read and write are given separately for every section. Write also covers read for the same section.

| Section | Read | Write |
| --- | --- | --- |
| `server` | Server information: release, use, number of open alerts, state of the panel update | Updating the panel |
| `alerts` | Open alerts | none (read only) |
| `sites` | Sites | Deploying a static site from its Git source |
| `apps` | Apps and their processes | Deploy, start, stop, restart, reload without a gap |
| `docker` | Containers | Starting, stopping and restarting a container |
| `databases` | The list of databases; for a panel that keeps a standby, their logs and full copies. **Reads all of the data** | Handing over to a standby server, taking over by itself, being a witness |
| `services` | System services | Starting, stopping and restarting a service |
| `backups` | Backup repositories and the last runs | Taking a backup now |
| `jobs` | The state and log of a job | none (read only) |

If the needed permission is missing, the request returns 403 and `{"error":"scope","needed":"…"}`. Permissions are given when the key is created and are not changed later.

## Request format

- The base path is `/api/v1`. Example: `https://panel.example.com/api/v1/sites`.
- The key goes in the `Authorization: Bearer atc_...` header on every request. The browser session cookie is not accepted. CSRF is not needed.
- The request and response bodies are JSON. The body is at most 64 KB. More than that gets 413. Unknown fields in the body and in the address (`?limit=`, `?after=`) are refused (400). A query field is not sent to an endpoint that defines no query field.
- Long jobs such as deploy and backup return a `jobId`. The state and the log are read with `GET /api/v1/jobs/{id}` (`?after=` says from which line to read). `notReady` lists the services whose health check had not settled when the job ended. `warnings` lists what was left out although the job ended well (what a restore did not bring back). The `jobs:read` scope reads the log of every job; give it only to a key that needs it. If the connection breaks before you get the answer, look at the jobs before you repeat the request: while a job runs on the same target the repeated request gets 409, and after it has ended it starts a new job.
- The error response is in the form `{"error": "..."}`. Invalid fields are also written by name in `fieldErrors`. The codes: 400 (an invalid or unknown field), 401 (no key, invalid or expired), 403 (permission or address), 404 (a path or record that does not exist), 405 (the path exists but not with this method), 409 (another job is running on the same target, or the request cannot be done in that state), 413 (the body is too big), 429 (the limit was exceeded), 500 (the panel's own error; the detail is in the panel log), 502 (the server agent cannot be reached), 503 (the server is busy; the `Retry-After` header says after how many seconds you can try again), 504 (the agent did not answer in time). The 409, 502, 503 and 504 answers also have a `reason` field: `conflict`, `unreachable`, `busy`, `timeout`. Every field that is sent to an endpoint that takes no body is refused with 400 `invalid_body`.
- The `processKnown` field in `/apps` answers says whether the process manager (pm2) answered. If it is `false`, the `process` field comes as `null`, but this does not mean the app has no process: the state could not be read. Ask again after a short time.
- A request to an app or site ID that does not exist returns 404, whether it is read or write (if you have the permission). Deploying a site that is not static gets 409 and `not_a_static_site`: such a site is deployed as its own app.
- `POST /server/update` moves the panel to the newest release it finds; if the `version` field is given, only to that one. If there is no newer release, it returns 409 `up_to_date`. If the newest release is another one, it returns 409 `other_version`. The update begins when the running work has ended, and the panel does not answer for a short time. Follow the result with `GET /server/update`.
- The ID in the address starts with a letter or a digit and contains only letters, digits, `_`, `.`, `:`, `-`. Any other character gets 400.

## List paging

The `/sites`, `/apps` and `/containers` lists are paged:

- `limit`: the number of records on a page, from 1 to 500, 100 by default.
- `offset`: the number of records to skip from the start, 0 by default.
- The response body is a plain array. The total number of records comes in the `X-Total-Count` header. If there is a next page, the `Link: <...>; rel="next"` header gives its address.

## Limits

- 120 requests a minute for each key. If it is exceeded, 429 and `retryAfter` (seconds) are returned. The pieces of a database log (`GET /databases/{id}/log/{piece}`) are not counted.
- If one address makes 20 attempts with a wrong or missing key, that address is blocked for 15 minutes (429).
- The key's last use (time and address) is written at most once a minute.

## The OpenAPI document

The OpenAPI 3.1 document at `https://panel.example.com/api/v1/openapi.json` gives all the endpoints, their permissions and their schemas. The document is read without a key. The endpoints ask for a key. The "API reference" card in the **Settings › API** tab also lists the endpoints, with address copying and an example command.

## Examples

List the sites (the first 20 records):

```bash
curl -s -H "Authorization: Bearer atc_..." \
  "https://panel.example.com/api/v1/sites?limit=20"
```

Deploy an app from its Git source and look at the state of the job:

```bash
curl -s -X POST -H "Authorization: Bearer atc_..." \
  https://panel.example.com/api/v1/apps/APP_ID/deploy
# {"ok":true,"jobId":"..."}

curl -s -H "Authorization: Bearer atc_..." \
  https://panel.example.com/api/v1/jobs/JOB_ID
```

Take a backup now (only to chosen repositories):

```bash
curl -s -X POST -H "Authorization: Bearer atc_..." \
  -H "Content-Type: application/json" \
  -d '{"repos":["REPO_ID"]}' \
  https://panel.example.com/api/v1/backups/run
```

## Audit log

Every change made with the API is written to the audit log with the actor **API: key name** (**Settings › Audit log**). Which account created the key is written in the key's creation record.

## Revoking

**Revoke…** in the key's menu deletes the key. Scripts that use it start getting 401 at once. The audit records of what it did stay.
