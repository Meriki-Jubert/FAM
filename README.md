# Family Academic Management System (FAMS) — Phase 1 Foundation

Self-hosted, LAN-only academic management foundation built as a two-container modular monolith (`app` + `database`). Serves the mobile-first React PWA and Express API directly over HTTPS with PostgreSQL-backed sessions, role-based access control, account lifecycle management, and an audit log.

No cloud services, Firebase, external CDNs, or reverse proxies are used. Results, GPA calculations, study timer, and AI features are intentionally deferred to later phases.

---

## Architecture

- **Containers**: `app` (Node.js 22 + Express + built React Vite PWA) and `database` (PostgreSQL 16 Alpine).
- **Network**: Only `${APP_PORT}` (default `8443`) is published on the host LAN. PostgreSQL stays strictly inside the internal Docker network.
- **HTTPS**: Express reads `cert.pem` and `key.pem` from `${CERTS_DIR}` mounted read-only at `/app/certs`. If either file is missing or invalid, the server stops immediately with a clear error and never falls back to HTTP.
- **Persistent storage**: Named Docker volumes `fams_pgdata` (PostgreSQL) and `fams_storage` (reserved for future uploads). No bind mounts point to files inside this repository.
- **Portainer CE compatible**: `docker-compose.yml` has no `env_file:` directive and passes every setting through `environment:` variables.

---

## Prerequisites on Linux Mint

1. Install Docker Engine and Docker Compose plugin (or verify existing installation):
   ```bash
   docker --version
   docker compose version
   ```
2. Find your Linux Mint server's LAN IP address:
   ```bash
   hostname -I
   ```
   Example: `192.168.1.50`. Reserve a static DHCP lease for this server on your home router so phones always reach the same address.

---

## Step 1: Generate LAN HTTPS Certificates (`CERTS_DIR`)

Pick an absolute host path on your Linux Mint server, such as `/opt/fams/certs`.

### Option A: `mkcert` (Recommended for iPhone & Android PWA install)

Install `mkcert`:
```bash
sudo apt update && sudo apt install -y libnss3-tools curl
curl -JLO "https://dl.filippo.io/mkcert/latest?for=linux/amd64"
chmod +x mkcert-v*-linux-amd64
sudo mv mkcert-v*-linux-amd64 /usr/local/bin/mkcert
```

Generate certificates using the included script:
```bash
chmod +x scripts/generate-certs.sh
sudo mkdir -p /opt/fams/certs
sudo ./scripts/generate-certs.sh /opt/fams/certs 192.168.1.50 fams.local
```

This creates `/opt/fams/certs/cert.pem` and `/opt/fams/certs/key.pem`, and prints the path to `rootCA.pem`.

### Trusting the `mkcert` Root CA on Phones (Required for Installable PWA + Secure Cookies)

- **iPhone / iPad (iOS Safari)**:
  1. Transfer `rootCA.pem` (from `mkcert -CAROOT`) to the device via AirDrop, local share, or email.
  2. Open the file to install the profile: **Settings → General → VPN & Device Management → Downloaded Profile → Install**.
  3. Enable full trust: **Settings → General → About → Certificate Trust Settings → Enable full trust for the mkcert root CA**.
  4. Visit `https://192.168.1.50:8443` in Safari, tap **Share → Add to Home Screen**.
- **Android (Chrome)**:
  1. Copy `rootCA.pem` to the phone.
  2. Go to **Settings → Security & privacy → More security settings → Encryption & credentials → Install a certificate → CA certificate**.
  3. Select `rootCA.pem` and confirm.
  4. Open `https://192.168.1.50:8443` in Chrome and tap **Install App** inside FAMS (or Chrome menu → **Add to Home screen**).

### Option B: OpenSSL Self-Signed Fallback

If `mkcert` is not installed, `scripts/generate-certs.sh` automatically falls back to OpenSSL (`subjectAltName` includes your LAN IP and hostname). Note that browsers will display a trust warning unless the certificate is trusted on each device.

---

## Step 2A: Deploy with Portainer CE (Git Stack)

1. Push this repository to your Git remote (ensure `.env` and `certs/` are not committed — `.gitignore` excludes them).
2. In Portainer CE, open **Stacks → Add stack**.
3. Choose **Repository** and enter your Git URL and branch. Set **Compose path** to `docker-compose.yml`.
4. Under **Environment variables**, add the variables from `.env.example`:
   - `APP_PORT` = `8443`
   - `CERTS_DIR` = `/opt/fams/certs` (must already exist on the Linux Mint host with `cert.pem` and `key.pem`)
   - `POSTGRES_DB` = `fams`
   - `POSTGRES_USER` = `fams_user`
   - `POSTGRES_PASSWORD` = `<strong random password>`
   - `ADMIN_USERNAME` = `admin`
   - `ADMIN_PASSWORD` = `<strong admin password, min 8 chars>`
   - `ADMIN_DISPLAY_NAME` = `Family Administrator`
   - `SESSION_COOKIE_NAME` = `fams_session`
   - `SESSION_TTL_HOURS` = `168`
   - `LOGIN_RATE_LIMIT_WINDOW_MINUTES` = `15`
   - `LOGIN_RATE_LIMIT_MAX_ATTEMPTS` = `10`
5. Click **Deploy the stack**.
6. Wait for both containers (`database` and `app`) to report healthy, then open `https://<SERVER_LAN_IP>:8443`.

---

## Step 2B: Deploy with Docker Compose CLI

```bash
cp .env.example .env
# Edit .env with strong passwords and set CERTS_DIR=/opt/fams/certs
nano .env

docker compose up -d --build
```

Check container status and logs:
```bash
docker compose ps
docker compose logs -f app
```

---

## Step 3: Verify & Test

### 1. Health Endpoint

```bash
curl -k https://127.0.0.1:8443/health
```

Expected response:
```json
{
  "status": "ok",
  "service": "fams",
  "database": "connected",
  "timestamp": "..."
}
```

### 2. Verify HTTPS Fail-Fast (No HTTP Fallback)

Running the server without certificates stops immediately:
```bash
CERTS_PATH=/tmp/nonexistent-certs POSTGRES_PASSWORD=test npm start
```
You should see a clear error stating FAMS requires `cert.pem` and `key.pem` and will never fall back to HTTP.

### 3. Unit Tests (no PostgreSQL required)

Covers bcrypt hashing, session token hashing, login rate limiting, strict TLS loading, and CSRF origin checks:
```bash
npm test
```

### 4. PostgreSQL Auth & Role Permission Integration Tests

Runs end-to-end checks against a dedicated **disposable test database** (it drops and recreates tables inside `TEST_DATABASE_URL` — never point it at your production database):

```bash
# Example using a temporary Postgres container on localhost:5433
docker run --rm -d --name fams-test-pg \
  -e POSTGRES_DB=fams_test \
  -e POSTGRES_USER=fams_test \
  -e POSTGRES_PASSWORD=fams_test_pw \
  -p 127.0.0.1:5433:5432 \
  postgres:16-alpine

TEST_DATABASE_URL="postgresql://fams_test:fams_test_pw@127.0.0.1:5433/fams_test" npm test

docker stop fams-test-pg
```

Verified behaviors:
- Secure, HttpOnly, SameSite cookie flags on login
- Rate limiting (`429 Too Many Requests` + `Retry-After`)
- Forced password change blocks `/api/dashboard`, `/api/students`, and `/api/admin/*` until changed
- Admin password reset forces change on next sign-in and invalidates existing sessions
- Disabling a user revokes active sessions and blocks sign-in; self-disable is blocked
- Students can access only their own record (`403` on other students)
- Parents can access only linked students (`403` on unlinked students and immediately after unlink)
- Parents and students receive `403` on all `/api/admin/*` endpoints
- Audit logs record login success/failure, permission denials, password resets, status toggles, and family link changes

---

## Security Notes

- **Never commit `.env`, `cert.pem`, or `key.pem`.** Both are excluded in `.gitignore`.
- **Database port isolation**: `database` has no `ports:` mapping in `docker-compose.yml`.
- **Firewall**: On Linux Mint (`ufw`), allow only port `8443/tcp` from your home subnet, e.g.:
  ```bash
  sudo ufw allow from 192.168.1.0/24 to any port 8443 proto tcp
  ```
- **Backups**: Periodically dump PostgreSQL from the running container:
  ```bash
  docker compose exec -T database pg_dump -U fams_user fams > fams_backup_$(date +%F).sql
  ```

---

## Included Roles & Capabilities (Phase 1)

- **Administrator**: Create users, reset passwords (forcing change on next sign-in), disable/reactivate accounts, link/unlink parents to students, and filter/search the audit log.
- **Parent**: View linked students and account settings (plus Auto/Light/Dark theme switcher).
- **Student**: View own profile and linked parents/guardians, change password, and install FAMS to the home screen.
