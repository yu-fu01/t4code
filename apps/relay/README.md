# T4 Relay (Self-Hosted Server)

Standalone self-hosted relay server for T4 Code. It provides multi-account password authentication, automatic same-account device discovery, live online/offline presence updates, and a single-port multiplexed reverse WebSocket tunnel so machines behind NAT can be reached securely over a public IP or domain.

## Quick Start (Docker Compose)

From `apps/relay/`:

```bash
export T4_RELAY_ADMIN_USER=admin
export T4_RELAY_ADMIN_PASSWORD='change-me-strong-password'
# Optional when using a domain with HTTPS:
# export T4_RELAY_PUBLIC_URL=https://relay.example.com
docker compose up -d --build
```

### Automatic HTTPS with a domain (recommended)

```bash
cp Caddyfile.example Caddyfile
# Edit Caddyfile with your domain name
export T4_RELAY_PUBLIC_URL=https://relay.example.com
docker compose --profile caddy up -d --build
```

## Quick Start (Bare Metal Node.js >= 22.16 / 24+)

```bash
# Create initial admin account
T4_RELAY_DATA_DIR=~/.t4-relay node apps/relay/src/bin.ts user create admin 'change-me-strong-password' --admin

# Start server
T4_RELAY_PORT=8787 T4_RELAY_DATA_DIR=~/.t4-relay node apps/relay/src/bin.ts serve
```

## Managing Accounts

```bash
node apps/relay/src/bin.ts user create alice 'secret-pass'
node apps/relay/src/bin.ts user passwd alice 'new-secret-pass'
node apps/relay/src/bin.ts user disable alice
node apps/relay/src/bin.ts user enable alice
node apps/relay/src/bin.ts user delete alice
node apps/relay/src/bin.ts user list
```

Admins can also manage accounts, online tunnels, active sessions, and registration policy directly from the built-in WebUI console at `http://<host>:8787/` (or `/admin`), as well as from the T4 Code account settings dialog.
