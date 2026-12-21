# Proxy Manager

Independent web control plane for NGINX reverse proxies, automatic certificates, rate limiting, WAF policies, GeoIP controls, and application-scoped RBAC.

## Repository

```text
apps/web/          React, Vite, TanStack Router and Query UI
cmd/server/        Unprivileged HTTP API and web server
cmd/agent/         Privileged local NGINX and certificate agent
internal/model/    Declarative gateway configuration contract
internal/nginx/    Validated NGINX configuration renderer
internal/agent/    Atomic apply, reload and rollback implementation
db/migrations/     PostgreSQL schema
deploy/systemd/    Service definitions
docs/              Architecture and feature scope
```

## Development

Requirements: Go 1.27+, Node.js 24+, and pnpm.

```bash
pnpm install
pnpm dev:web
pnpm dev:server
```

Run checks:

```bash
pnpm test
pnpm lint
pnpm build
```

Production builds are written to `bin/proxy-manager-server`,
`bin/proxy-manager-agent`, and `apps/web/dist`.

## Expose the control plane

Keep the Go server on `127.0.0.1:8080`. Copy
`deploy/nginx/proxy-manager-ui.conf.example` into the NGINX HTTP configuration,
replace `proxy.example.com`, validate with `nginx -t`, then reload NGINX.

Set `PROXY_MANAGER_COOKIE_SECURE=true` after HTTPS is active. The generated
gateway routes also require this line inside NGINX's `http` block:

```nginx
include /etc/nginx/proxy-manager/active.conf;
```

## Docker

The safe Docker layout keeps the privileged agent on the NGINX host. Only the
web server and PostgreSQL run in Compose:

```bash
cp .env.docker.example .env
docker compose up -d --build
```

The server publishes only `127.0.0.1:8080`; expose it through the host NGINX.
The agent Unix socket is bind-mounted into the server container. Set
`PROXY_MANAGER_AGENT_GID` to the numeric ID of the host
`proxy-manager-agent` group.

Do not put the agent in a privileged container and do not mount the Docker
daemon socket into it. The agent intentionally remains a small systemd service
with access limited to NGINX, Certbot, and its own state directories.

The agent intentionally refuses to start without `PROXY_MANAGER_AGENT_TOKEN`. It should run only on the gateway host under systemd.

## Apply proxy hosts

Saving a Proxy Host writes the desired state and a durable reconciliation job
in one PostgreSQL transaction. The server immediately validates and applies the
new complete gateway configuration. Concurrent saves are serialized by
PostgreSQL locks, stale revisions cannot replace newer revisions, and temporary
agent failures retry automatically. NGINX keeps serving the last valid revision
until a newer revision passes validation and reloads successfully.

The Overview page shows configuration history and exposes a retry action only
when a revision fails permanently. A normal save requires no separate deploy
step.

Editing, enabling, disabling, or deleting a Proxy Host follows the same path.
Every mutation checks the record version, writes an audit event, creates a new
complete gateway revision, validates it, and atomically activates it. A stale
browser cannot silently overwrite a newer change.

## Automatic certificates

Point the primary domain and every alias to this gateway. Forward public TCP
ports 80 and 443. In **Proxy hosts**, save the host, then open **Edit** and
**Advanced settings** to request a certificate. Redirect changes take effect
with a successful certificate request. Certbot keeps a valid certificate until
renewal is due.

For existing installations, set `proxy_read_timeout 300s;` in the dashboard
proxy location. Rebuild installs the renewal hook if Certbot is available
and enables the host-wide `certbot.timer` when present. If the distribution
uses another scheduler, verify that it runs `certbot renew`. The hook checks
the default active configuration and skips unrelated certificates.

1. The control plane saves the host and opens `/.well-known/acme-challenge/`
   backed by `/var/lib/proxy-manager/acme` (`0755` so NGINX can read challenges).
2. The agent runs Certbot in non-interactive webroot mode with `--cert-name` set
   to the primary domain (keeping aliases on the same lineage) and verifies the
   key pair, validity dates, and domain coverage before enabling HTTPS.
3. Renewals use the deploy hook at `/etc/letsencrypt/renewal-hooks/deploy/proxy-manager-reload-nginx`
   (from `deploy/certbot/reload-nginx.sh`, which runs `nginx -t` before reload).
4. Once issued, the server records the certificate and regenerates a revision
   with HTTPS on port 443. Host detail reads actual certificate expiry from the
   agent.

## IP access rules

Open **Proxy hosts** and expand **Advanced settings**. Owners and security
administrators can set rules at creation or edit time. Enter individual IPv4
or IPv6 addresses or network CIDRs. Deny rules take priority. With an empty
allowlist, all other addresses can connect. For LAN-only access, allow the
actual LAN subnet, for example `192.168.1.0/24`.

Rules apply to proxied traffic. The HTTP certificate challenge remains public.
Check deployment status before relying on a change. NGINX uses the client IP
it sees. If a router or another proxy replaces the source IP with its own LAN
address, a LAN allowlist may admit internet traffic. Verify from outside the LAN.

## Gateway settings and request logs

For the single-VM installation, keep server settings in the Compose `.env`
and agent settings in `/etc/proxy-manager/agent.env`. Keep both private.
The server listens on loopback by default. Restrict the dashboard virtual
host to the LAN or VPN separately from public proxy hosts.

| Agent setting | Default | Purpose |
| --- | --- | --- |
| `PROXY_MANAGER_TRAFFIC_LOGS` | `false` | Enable the request viewer for managed virtual hosts |
| `PROXY_MANAGER_ACME_WEBROOT` | `/var/lib/proxy-manager/acme` | HTTP challenge directory shared by Certbot and NGINX |
| `PROXY_MANAGER_STATE_DIR` | `/var/lib/proxy-manager` | Revision storage and crash recovery |

To opt in, set `PROXY_MANAGER_TRAFFIC_LOGS=true` in the agent environment.
Restart the agent and apply a new gateway revision. Confirm deployment
succeeded. Repeat with `false` to stop logging. Restarting the agent alone
does not change the active NGINX configuration.

When enabled, managed hosts use `/var/log/nginx/proxy-manager.log` **instead of
inherited access logs**. Check that local log rotation covers this file and
that any existing monitoring still receives the fields it needs. The format
records the primary domain, requested host, timestamp, HTTP method, status
and duration. It excludes request paths, query strings, headers and client IPs.

Platform admins can open **Proxy hosts → Edit → Load requests**. Each refresh
samples the last 128 KiB of the current file and returns at most 50 completed
entries for that primary domain, including its aliases. **HTTP errors only**
filters this sample to 4xx and 5xx responses. Detailed NGINX errors stay on the
gateway because they can contain sensitive request data.

## Backup and recovery on Proxmox

Use a whole-VM backup for a dedicated gateway with local storage. In Proxmox,
schedule a backup of the gateway VM to protected storage outside the host.
Include every disk containing the PostgreSQL volume, the Compose project,
`/etc/proxy-manager`, `/var/lib/proxy-manager`, `/etc/nginx`, and
`/etc/letsencrypt`. External volumes and excluded disks require separate
backups. Treat backups as secrets because they include TLS keys and sessions.

1. Choose a quiet period between deployments and renewals. For an online
   snapshot, verify the guest agent and filesystem freeze work. A stopped
   backup requires planned downtime for all public routes.
2. Restore a test copy under a **new VM ID** with its network disconnected.
   Leave the original VM and router rules untouched. Keep automatic renewal
   isolated from public DNS and ACME during the test.
3. From the guest console, check `docker compose ps` in the project directory,
   `systemctl is-active proxy-manager-agent nginx`, `sudo nginx -t`, and
   `curl -fsS http://127.0.0.1:8080/api/v1/health`. Verify the dashboard
   lists the expected routes, IP rules and certificate dates on an isolated
   test network. Test a representative route against a reachable test backend.
4. For actual recovery, confirm the original gateway is offline before
   reconnecting its replacement with the original LAN address. Verify HTTP,
   HTTPS and renewal scheduling before directing public traffic to it.
   Keep the original VM available for rollback.

## Access management

The bootstrap account is the first platform administrator. Platform
administrators can manage users from **Access**:

- Create accounts with a temporary password.
- Assign one application role per application.
- Grant or remove platform administration.
- Disable accounts and revoke every active session immediately.
- Reset passwords and revoke existing sessions.
- Review the latest audit records with actor and source IP.

User changes use optimistic versions and a PostgreSQL advisory lock. Concurrent
admin edits cannot silently overwrite each other, and the final enabled
platform administrator cannot be disabled or demoted.

### Workspace restrictions

The dashboard defaults to **Unrestricted** for new workspaces, including Default on fresh installs. Choose **Restricted** at creation to block publishing until the allowlists are ready. Existing workspaces keep their current permissions.
Existing sites keep running. Only platform admins can publish in legacy workspaces until the first policy is saved.

1. Optionally open **Access → Workspaces → Protected IPs** as a platform admin. Enter router, gateway or management addresses and CIDRs, including IPv6 where applicable. The list starts empty and applies across workspaces immediately after saving. Clear it to remove the extra blocks.
2. Open **Access → Workspaces → Restrictions**. Choose **Unrestricted** to skip workspace allowlists and permit SSL according to role. Both modes require literal backend IPs, including backups, and enforce protected addresses. Choose **Restricted** to limit publishing. Grant only the required IPs, ports and domains. For example, allow `192.168.255.10`, `8080` and `*.school.example.org`. The wildcard includes nested subdomains and excludes the apex. Public SSL is a separate permission.
3. For Restricted mode, preview impact. Fix or disable conflicting hosts and wait for the gateway to apply those changes. Preview again and save. Restrictions apply to admins too. Empty lists block restricted publication. Switching to Unrestricted keeps previously saved lists for later.

Protected addresses override workspace allowances. Conflicting live or pending hosts prevent saving. Legacy hostname backends cannot be checked against IP ranges. Replace them with literal IPs before relying on the block list. Use network firewall rules for independent enforcement.

## Gateway revisions

Each successful deployment creates an immutable revision:

```text
/var/lib/proxy-manager/revisions/
└── 2026-11-21_03-30-42Z--rev-42--a81c7f/
    ├── nginx.conf
    ├── manifest.json
    ├── globals/
    │   ├── 00-runtime.conf
    │   ├── 10-rate-limit-zones.conf
    │   └── 20-geoip-maps.conf
    └── hosts/
        └── dashboard.example.com--bb819a.conf
```

`/etc/nginx/proxy-manager/active.conf` remains a symlink to the active
revision's `nginx.conf`. The agent keeps the ten newest revisions and preserves
the previous revision for rollback.

See `docs/ARCHITECTURE.md` for security boundaries and the implementation roadmap.
