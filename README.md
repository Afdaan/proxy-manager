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
