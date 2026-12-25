# Family Academic Management System (FAMS) — Phase 1–10a

Self-hosted, LAN-only academic management system built as a three-container modular monolith (`app` + `database` + `backup`). Serves the mobile-first React PWA and Express API directly over HTTPS with PostgreSQL-backed sessions, role-based access control, account lifecycle management, PDF result uploads with AI-first reading (personal details redacted on server first; scanned PDFs ask consent; local `pdfjs-dist` parser kept as backup), grade verification, grading scales (including `UB /4.0`), GPA analytics with bundled Recharts charts, weak-course detection, target GPA calculator, resit tracker, a server-authoritative Focus Timer with anti-cheat check-ins and live parent status, the Family League (XP, streaks with weekly auto-freeze, badges, 5 students-only boards, Weekly Champion history, shared family goal), parent dashboard child cards, result comments & replies, deduplicated in-app notifications, automated daily backups, a sandboxed Tool Centre with approval workflow, versioning/rollback, and per-student saved work, a rule-based Adaptive Study Planner, Semester Wrapped (admin-configured semester dates, swipeable highlight cards, browser PNG export), and Phase 10a AI Companions (multi-provider encrypted key vault for Gemini, Hugging Face Router, Groq, and OpenRouter presets, automatic fallback, daily per-user limits, Student Tutor with Teach/Guide/Show modes, homework photos, and study-note PDFs, plus an anonymized Parent Companion).

No cloud databases, Firebase, or external CDNs are required. Configure `GEMINI_API_KEY` (optional default provider) and `AI_SECRET_KEY` (32-byte key/passphrase for AES-256-GCM DB key encryption) in `.env` / Portainer environment variables.


---

## Architecture

- **Containers**: `app` (Node.js 22 + Express + built React Vite PWA), `database` (PostgreSQL 16 Alpine), and `backup` (PostgreSQL 16 Alpine running as UID `1000:1000`).
- **Network**: Only `${APP_PORT}` (default `8443`) is published on the host LAN. PostgreSQL stays strictly inside the internal Docker network.
- **HTTPS**: Express reads `cert.pem` and `key.pem` from `${CERTS_DIR}` mounted read-only at `/app/certs`. If either file is missing or invalid, the server stops immediately with a clear error and never falls back to HTTP.
- **Persistent storage**: Named Docker volumes `fams_pgdata` (PostgreSQL) and `fams_storage` (versioned result PDFs + extracted Tool Centre packages under `tools/`, random UUID directories, verified writable by UID 1000 `node:node` on server boot). No bind mounts point to files inside this repository.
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

Covers bcrypt hashing, session token hashing, login rate limiting, strict TLS loading, CSRF origin checks, PDF content validation (magic header, trailer, structure, 10 MB limit, filename sanitization, SHA-256), storage path confinement, grading scale validation (`/20`, `/100`, letter grades), Phase 2.5 local `pdfjs-dist` table extraction across multiple fake PDF layouts, Phase 3 GPA math (including 34 credits / 54.5 grade points = 1.60), Phase 4 Focus Timer & credit×factor suggestions, Phase 5 Family League (180 XP/day cap, streaks with 1/week auto-freeze, Night Owl 8pm–2am and Early Bird 4am–8am with 20+ focus min and pause exclusion, minimum-sleep rule, badges, tie-aware `1,1,3` ranking, and Weekly Champion maths), Phase 6 notification rules (new/verified result, comment, `>=10%` GPA shift, weekly target hit/missed, deduplication keys) plus backup status parsing, Phase 7 Tool Centre (safe unzip blocking path traversal/symlinks/encrypted/zip bombs, HMAC signed URLs, sandbox CSP without `allow-same-origin`, `localStorage` shim escaping, and per-student storage quotas), Phase 8 Adaptive Study Planner (`tests/planner.test.ts`: priority ranking, 3h/5h daily caps, 25–50 min blocks, low energy/heavy day/late return adjustments, bedtime and fixed commitment avoidance, and dismissal suppression with urgent/resit safety net), and Phase 9 Semester Wrapped (`tests/wrapped.test.ts`: `Africa/Douala` inclusive bounds, post-end-date unlock rule, skipping empty/zero cards, verified-only GPA & positive course jump, streak with weekly freeze, and family total hours):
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
- Audit logs record login success/failure, permission denials, password resets, status toggles, family link changes, and all Phase 2 result events (upload, replace, delete, grade edits with old/new values, verify/unverify)
- Duplicate active PDFs per student (SHA-256) are blocked with `409 Conflict`; fake PDFs are rejected with `400 Bad Request`
- Editing a verified grade or replacing a verified PDF automatically resets status to `unverified` until re-verified
- Replaced and soft-deleted PDFs remain retained on disk and accessible to authorized parents/admins through authenticated routes

---

## Security Notes

- **Never commit `.env`, `cert.pem`, or `key.pem`.** Both are excluded in `.gitignore`.
- **Database port isolation**: `database` has no `ports:` mapping in `docker-compose.yml`.
- **Firewall**: On Linux Mint (`ufw`), allow only port `8443/tcp` from your home subnet, e.g.:
  ```bash
  sudo ufw allow from 192.168.1.0/24 to any port 8443 proto tcp
  ```
- **Automated Daily Backups (`backup` service)**:
  The `backup` service runs `postgres:16-alpine` as UID `1000:1000` with `fams_storage` mounted read-only (`/storage:ro`). It runs once on container start and then every 24 hours, creating `fams_backup_<UTC_TIMESTAMP>.tar.gz` (containing `database.sql`, all result PDFs, and all Tool Centre packages under `tools/`) in `${BACKUP_DIR:-/opt/fams/backups}` and keeping the **last 14 archives**. Failures are logged to stderr while preserving the previous `lastSuccessAt` timestamp in `last_backup.json`, which the Admin Overview displays.

  Before the first deploy on Linux Mint, create the backup directory owned by UID `1000:1000`:
  ```bash
  sudo mkdir -p /opt/fams/backups
  sudo chown -R 1000:1000 /opt/fams/backups
  ```

  Set `BACKUP_DIR=/opt/fams/backups` in Portainer or `.env` (defaults to `/opt/fams/backups`).

### Tested Restore Steps (PostgreSQL + Result PDFs)

1. **Choose the backup archive** in `/opt/fams/backups`:
   ```bash
   BACKUP_FILE="/opt/fams/backups/fams_backup_YYYY-MM-DDTHH-MM-SSZ.tar.gz"
   ls -lh "$BACKUP_FILE"
   ```
2. **Stop the `app` and `backup` containers** so nothing writes while restoring (keep `database` running):
   ```bash
   docker compose stop app backup
   ```
3. **Extract the archive** into a temporary folder:
   ```bash
   RESTORE_TMP="$(mktemp -d)"
   tar -xzf "$BACKUP_FILE" -C "$RESTORE_TMP"
   ls -la "$RESTORE_TMP"
   # Confirm database.sql and results/ are present
   ```
4. **Restore PostgreSQL** (replace `fams_user` and `fams` if customized). Resetting `public` ensures a clean match to the dump:
   ```bash
   docker compose exec -T database psql -U fams_user -d fams -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
   docker compose exec -T database psql -U fams_user -d fams < "$RESTORE_TMP/database.sql"
   ```
5. **Restore result PDFs into the `fams_storage` volume** with UID `1000:1000` ownership:
   ```bash
   docker run --rm \
     -v fams_storage:/storage \
     -v "$RESTORE_TMP":/restore:ro \
     alpine sh -c 'rm -rf /storage/* && cp -a /restore/. /storage/ && rm -f /storage/database.sql && chown -R 1000:1000 /storage'
   ```
6. **Restart services and clean up** the temporary directory:
   ```bash
   rm -rf "$RESTORE_TMP"
   docker compose start app backup
   curl -k https://127.0.0.1:8443/health
   ```
7. **Verify in FAMS**: Sign in as Admin, confirm the **Last Successful Backup** card, user list, audit logs, and open a result PDF to confirm file integrity.

---

## Included Roles & Capabilities (Phase 1–9)

- **Administrator**: Create users, reset passwords (forcing change on next sign-in), disable/reactivate accounts, link/unlink parents to students, create and assign grading scales per student, configure **Semester Wrapped** start/end dates per student and preview locked recaps early, monitor **Last Successful Backup** status on Overview, approve/reject/roll back Tool Centre packages and versions, review all submitted results, GPA summaries, live focus status, read-only exam dates and plan follow-through (never student energy check-ins), read-only comment threads, and filter/search the full audit log (including deleted focus sessions, result comments, tool actions, planner updates, and wrapped periods).
- **Parent**: Rich Overview dashboard with one card per linked child (latest verified GPA + trend, weekly hours vs target progress bar, streak + freeze status, weak courses, and who is studying now), filter results by student/year/semester/status, inspect and download PDFs (including archived/replaced versions and optionally soft-deleted records; Auto-Read PDF Extraction panel is hidden and blocked server-side), leave comments and replies on results (audit logged), receive deduplicated in-app notifications with unread badge, open approved Tool Centre apps read-only, view linked children's unlocked **Semester Wrapped** cards read-only (with PNG save), view linked children's exam/assignment dates and whether their study plan was followed (energy check-ins are hidden and blocked server-side), and review GPA/resits/Focus/League read-only.
- **Student**: Upload PDF results (max 10 MB, validated by content, duplicate SHA-256 blocked), enter/edit/delete course grades validated against the assigned grading scale, verify grades, replace PDFs (keeping old versions), soft-delete entries (keeping PDFs on disk), reply to parent comments on results, receive in-app notifications (new comments, big GPA shifts, weekly target hit/missed), track GPA/resits, upload and use sandboxed Tool Centre apps (with private per-student saved work preserved across updates/rollbacks), run the server-timed Focus Timer (one active timer per student, 45-min check-in prompt, 5-min auto-pause rollback, 3-hour auto-stop, daily/weekly goals, and suggested hours per course), use the rule-based Adaptive Study Planner, and swipe through unlocked **Semester Wrapped** cards (saving any card as PNG directly in the browser).

---

## Upgrading to Phase 2–9

`001_initial_schema.sql` through `011_study_planner.sql` are untouched. On container start, FAMS automatically applies:
- `002_results_and_grading_scales.sql` (result PDFs, grades, verification, grading scales)
- `003_pdf_extraction_and_ub_scale.sql` (extraction summary columns, `ca_mark`/`exam_mark`, `printed_gpa`/`credits_earned`, `grade_points`, and the seeded **`UB /4.0`** scale: `A=4, B+=3.5, B=3, C+=2.5, C=2, D+=1.5, D=1, F=0`)
- `004_gpa_and_resits.sql` (per-grade `grade_earns_credit` rules with `UB /4.0` defaulting to `F`, `D`, and `D+` not earning credit; `app_settings` for retake policy `'all_attempts'`/`'latest_attempt'` and weak-course threshold; and `resit_statuses` for tracking `pending` / `registered` / `passed`)
- `005_focus_timer.sql` (server-authoritative `focus_sessions` with partial unique index enforcing one active timer per student, `focus_courses` for current-semester custom courses, and `focus_goals` for daily/weekly targets in `Africa/Douala` with Monday-start weeks)
- `006_focus_suggestion_settings.sql` (`max_weekly_study_hours` defaulting to `21`, and `focus_excluded_courses` for student course exclusions)
- `007_family_league.sql` (`league_family_goal` for shared weekly hours + reward, and `league_weekly_champions` for permanent past weekly winners)
- `008_focus_session_segments.sql` (`focus_session_segments` to record exact non-paused active intervals for Night Owl `8pm–2am` and Early Bird `4am–8am` badges)
- `009_parent_comments_and_notifications.sql` (`result_comments` for parent comments & student replies, and `notifications` with `UNIQUE (recipient_user_id, dedupe_key)` to guarantee zero duplicates)
- `010_tool_centre.sql` (`tools`, `tool_versions`, and `tool_student_storage` keyed by `(tool_id, student_id)` so updating or rolling back a tool never deletes saved student work)
- `011_study_planner.sql` (`planner_settings`, `planner_checkins`, `planner_deadlines`, `planner_day_plans`, `planner_plan_items`, and `planner_item_events` for the rule-based Adaptive Study Planner)
- `012_semester_wrapped.sql` (`semester_wrapped_periods` for admin-configured semester start/end dates per student)

All existing users, family links, sessions, results, GPA settings, focus history, league history, tools, planner data, and audit logs are preserved.

### Optional AI Fallback (`GEMINI_API_KEY`)

PDF auto-reading runs locally on the server with `pdfjs-dist` and requires no API key or internet connection. If you optionally want a Gemini API fallback button for messy or scanned transcripts, set `GEMINI_API_KEY` in your Portainer stack environment variables or `.env`. When unset (the default), the button is hidden and `/api/results/:id/ai-extract` returns `503 AI_DISABLED`. When enabled, FAMS still asks for explicit user confirmation before sending any PDF and never auto-verifies extracted grades.
