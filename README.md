# OpenLDAP + FusionAuth LDAP Connector

A minimal, reproducible setup for running **OpenLDAP** (with the phpLDAPadmin
web UI) in Docker and wiring it into **FusionAuth** as an
[LDAP Connector](https://fusionauth.io/docs/lifecycle/migrate-users/connectors/ldap-connector).

It covers two scenarios:

1. **Local deployment** — FusionAuth and LDAP on the same machine/network.
2. **ngrok tunnel** — exposing a local LDAP server so a **hosted / SaaS**
   FusionAuth instance can reach it (for testing only).

> All examples use the throwaway domain `example.org`. Change it before doing
> anything real.

---

## Contents

| File | Purpose |
|------|---------|
| `docker-compose-sample.yml` | Template for the OpenLDAP + phpLDAPadmin services — copy to `docker-compose.yml` |
| `seed.ldif` | An `ou=users` container and one test user (`jdoe`) |
| `reconcile-lambda.js` | FusionAuth reconcile lambda mapping LDAP attrs -> user |
| `.gitignore` | Ignore local secrets / OS noise |

> `docker-compose-sample.yml` is the version-controlled template. Your working
> `docker-compose.yml` holds your own credentials and is **gitignored** — it
> stays on your machine and is never committed.

---

## Prerequisites

- Docker + Docker Compose
- A FusionAuth instance (self-hosted or SaaS)
- [`ngrok`](https://ngrok.com/) — only for the tunnel scenario

---

## 1. Start the LDAP server

First create your local compose file from the template and edit its credentials
(`LDAP_ADMIN_PASSWORD`, `LDAP_DOMAIN`, etc.):

```bash
cp docker-compose-sample.yml docker-compose.yml
```

`docker-compose.yml` is gitignored, so your credentials stay local. `docker
compose` picks it up automatically:

```bash
docker compose up -d
docker compose ps -a
docker compose logs openldap
```

**Success looks like:** both containers `Up`, and the openldap logs end without
`Killing all processes...`. If openldap shows `Exited`, see
[Troubleshooting](#troubleshooting).

Derived from `LDAP_DOMAIN=example.org`:

| Thing | Value |
|-------|-------|
| Base DN | `dc=example,dc=org` |
| Admin (bind) DN | `cn=admin,dc=example,dc=org` |
| Admin password | `ChangeMe123!` (from `LDAP_ADMIN_PASSWORD`) |

---

## 2. Seed a test user

```bash
docker cp seed.ldif openldap:/tmp/seed.ldif
docker exec openldap ldapadd -x -H ldap://localhost \
  -D "cn=admin,dc=example,dc=org" -w 'ChangeMe123!' -f /tmp/seed.ldif
```

Verify:

```bash
docker exec openldap ldapsearch -x -H ldap://localhost \
  -D "cn=admin,dc=example,dc=org" -w 'ChangeMe123!' \
  -b "dc=example,dc=org" "(uid=jdoe)" dn cn uid mail
```

Test login credentials created: **`jdoe` / `password123`**.

---

## 3. Explore with the web UI

Open <http://localhost:8081> and log in:

- **Login DN:** `cn=admin,dc=example,dc=org`
- **Password:** `ChangeMe123!`

---

## 4. Make LDAP reachable from FusionAuth

### Scenario A — Local / self-hosted FusionAuth

If FusionAuth runs on the **same machine or network**:

| FusionAuth runs as | LDAP URL |
|--------------------|----------|
| A container on the **same Docker network** as openldap | `ldap://openldap:389` |
| A container (Docker Desktop) reaching a published host port | `ldap://host.docker.internal:389` |
| A process **directly on the host** | `ldap://localhost:389` |

> `localhost` from *inside* a FusionAuth container means the container itself,
> not your machine. Use `host.docker.internal` or a shared network instead.

### Scenario B — Hosted / SaaS FusionAuth via ngrok tunnel

A SaaS FusionAuth cannot reach your laptop's `localhost`. Expose port 389 with
an ngrok TCP tunnel:

```bash
ngrok tcp 389
```

ngrok prints a forwarding line such as:

```
Forwarding  tcp://2.tcp.us-cal-1.ngrok.io:17526 -> localhost:389
```

Your **LDAP URL** is that host and port:

```
ldap://2.tcp.us-cal-1.ngrok.io:17526
```

**Verify the external path before touching FusionAuth** (this takes the exact
route FusionAuth will):

```bash
ldapsearch -x -H ldap://2.tcp.us-cal-1.ngrok.io:17526 \
  -D "cn=admin,dc=example,dc=org" -w 'ChangeMe123!' \
  -b "ou=users,dc=example,dc=org" "(uid=jdoe)" dn cn uid mail
```

`result: 0 Success` means the tunnel works.

> ⚠️ **Security — read this.**
> - An ngrok TCP tunnel forwards **plain, unencrypted** LDAP; the bind password
>   crosses the internet in cleartext. **Testing only.**
> - The free-plan URL/port **changes every restart** — update the connector each
>   time.
> - **Stop the tunnel** (`Ctrl+C`) as soon as you finish testing.
> - Never expose a directory containing real/PII users this way. For production,
>   host LDAP on a routable server, enable **LDAPS (636)**, and restrict access
>   by IP/VPN.

---

## 5. Create the reconcile lambda in FusionAuth

Navigate to **Customizations -> Lambdas -> Add**, type **LDAP Reconcile**, and
paste the contents of [`reconcile-lambda.js`](./reconcile-lambda.js).

Why it matters: FusionAuth requires a **stable, unique** `user.id`. We map it
from OpenLDAP's built-in `entryUUID` (already a UUID). Without it you get:

```
Warning, discarding user because it was missing a unique id in the [user.id] property.
```

---

## 6. Configure the Connector

**Settings -> Connectors -> Add -> LDAP Connector**

### Connector tab

| Field | Value |
|-------|-------|
| Name | `OpenLDAP Server` |
| LDAP URL | from step 4 (e.g. `ldap://2.tcp.us-cal-1.ngrok.io:17526`) |
| Security method | `None` (dev only) |
| Connect timeout | `5000` (raise for tunnel latency) |
| Read timeout | `5000` |
| Reconcile lambda | the lambda from step 5 |
| Enable debug logging | ✅ on (System -> Event Log) |

### Directory tab

| Field | Value |
|-------|-------|
| Base structure | `ou=users,dc=example,dc=org` |
| System account DN | `cn=admin,dc=example,dc=org` |
| System account password | `ChangeMe123!` |
| Login identifier attribute | `uid` |
| Identifying attribute | `cn` |
| Requested attributes | `cn`, `sn`, `givenName`, `mail`, `uid`, **`entryUUID`** |

> `entryUUID` is an *operational* attribute — LDAP only returns it if you
> explicitly request it. Don't omit it or the lambda's `user.id` will be empty.

---

## 7. Enable the Connector for your tenant

A connector does nothing until a **Connector Policy** points traffic at it.

**Tenants -> (your tenant) -> Connectors -> Add policy**

- **Connector:** `OpenLDAP Server`
- **Domains:** `*` (all) or a specific email domain
- **Migrate user:** off = LDAP stays the system of record; on = user is copied
  into FusionAuth after first successful login.

---

## 8. Test

Log in as **`jdoe` / `password123`**. With debug logging on, System -> Event Log
shows the full flow: system bind -> search -> user bind -> lambda -> resolved
user. A healthy run ends **without** the "discarding user" warning.

---

## Troubleshooting

| Symptom | Cause / Fix |
|---------|-------------|
| `http://localhost:8081` won't load | phpLDAPadmin serves on port **80**; map `8081:80`. Set `PHPLDAPADMIN_HTTPS=false` to avoid the 443 redirect. |
| openldap `Exited (1)`, log says `hostname: Temporary failure in name resolution` | The image runs `hostname -f` on first init. Set `hostname:` and `domainname:` on the service (already done in the compose here). |
| phpLDAPadmin: **Can't contact LDAP server (-1)** | The LDAP server isn't running, or the containers aren't on the same network, or a TLS mismatch. Check `docker compose ps -a`; disable backend TLS via the `#PYTHON2BASH` host string. |
| Admin bind fails after changing `LDAP_DOMAIN`/password | The env vars only apply on a **fresh** init. Re-init: `docker compose down -v && docker compose up -d`, then re-seed. |
| FusionAuth: **discarding user … missing unique id [user.id]** | Add `entryUUID` to Requested attributes **and** set `user.id = entryUUID` in the lambda. |
| FusionAuth can't connect, but external `ldapsearch` works | The problem is connector config (URL/port typo, timeout, missing policy), not networking. |
| Connector never triggers | Add a Connector Policy on the tenant (step 7). |

---

## Changing the admin password on a running server

`cn=admin,...` is the database **rootDN**; its password lives in `cn=config`
as `olcRootPW`, not as a normal entry (so `ldappasswd` won't work).

```bash
# 1. hash the new password
docker exec openldap slappasswd -s 'NewStrongP@ss'   # copy the {SSHA}... output
```

Create `chpw.ldif`:

```ldif
dn: olcDatabase={1}mdb,cn=config
changetype: modify
replace: olcRootPW
olcRootPW: {SSHA}PASTE_HASH_HERE
```

```bash
docker cp chpw.ldif openldap:/tmp/chpw.ldif
docker exec openldap ldapmodify -Y EXTERNAL -H ldapi:/// -f /tmp/chpw.ldif
```

Then update the connector's **System account password** to match.

For a throwaway dev setup it's simpler to just set a new `LDAP_ADMIN_PASSWORD`
in your local `docker-compose.yml` and re-init with `docker compose down -v && docker compose up -d`.

---

## Teardown

```bash
docker compose down       # stop, keep data volumes
docker compose down -v    # stop and wipe all directory data
```

And stop the ngrok tunnel with `Ctrl+C`.

---

## Production notes

This repo is intentionally dev-friendly (plain LDAP, ngrok, weak default
password). For production:

- Use **LDAPS (636)** with a trusted cert; set FusionAuth **Security method** to
  `LDAPS`.
- Host LDAP on a routable server or in the same VPC as FusionAuth — no public
  tunnels.
- Restrict inbound 636 to FusionAuth's IPs / a VPN.
- Use a dedicated **read-only** system account instead of `cn=admin`.
- Store secrets outside the compose file (e.g. a `.env`, already gitignored).
