# Deployment runbook

## Status and scope

### Current release preparation (2026-11-29)

- Deployment workflow is manual-only (`workflow_dispatch`). Publishing to GHCR
  additionally requires repository variable `PUBLISH_GHCR=true`; no push deploys
  automatically. Keep optional hosting variables unset unless deliberately used.
- `.env.example` supplies the public-origin placeholder. Replace it with the exact
  HTTPS domain, without a trailing slash. Never deploy the placeholder unchanged.
- `deploy/nginx.conf.example` supplies a host-level proxy configuration with
  authentication, upload limits, connection limits and rate limits. It is an HTTP
  bootstrap template, not a finished TLS configuration. Create the password file,
  replace the hostname, validate Nginx, and provision HTTPS before using credentials.
- Container logs rotate at 10 MB with three files. `.atl/`, backups and distribution
  artifacts are excluded from the Git/build context.
- First target is a restricted beta on one VM, conditional on capacity and explicit
  owner authorization. No remote provisioning, publication or transfer is implied.
- Python dependencies are constrained by `requirements.lock`, resolved from the
  tested Linux image. The 2026-11-29 pip-audit check reported no known vulnerabilities
  in those packages; this is not an OS-image security audit or a safety guarantee.
  ARM build/inference verification, TLS, actual media processing and backup/restore
  remain release gates, not completed checks.

**Hosting correction:** The free-tier table below is historical, not a current
quote. Official documentation checked on 2026-11-28 says creating a Hugging Face
Docker Space requires a paid plan (personal PRO: USD 9/month), despite CPU Basic
having no hourly charge. Oracle's current Always Free documentation states A1
quotas equivalent to 2 OCPU / 12 GB, not the older 4 / 24 figures. Confirm eligibility,
capacity and total account usage in the provider console before provisioning.
Sources: https://huggingface.co/docs/hub/spaces-overview,
https://huggingface.co/pricing,
https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm.

This repository contains a local-first application and a **single-instance deployment baseline**, not a claim of production readiness. No repository has been published and no remote host has been accessed. Hosting, DNS, certificates, credentials and deployment require separate authorization. Unit tests do not validate live YouTube downloads, model quality, or resource exhaustion.

The built-in Python HTTP server is not an Internet-facing production server. Keep its port private behind a production reverse proxy. The SQLite library is shared by everyone using the instance: there are no per-user accounts, ownership boundaries or tenant isolation. Restrict access to a trusted group; do not offer this configuration as an anonymous public service.

## Local container

Install Docker with Compose. Download the model locally using the README setup, then:

```sh
docker compose config --quiet
docker compose up --build -d
```

Open **http://localhost:8000** (not another hostname). The exact origin is checked on API writes. The model directory is mounted read-only; the SQLite library persists in the `lyrics-data` named volume. Do not use `docker compose down -v` unless intentionally deleting the library. The image runs as UID 1000, without Linux capabilities, with a read-only filesystem and a bounded temporary filesystem. The default budget is 2 CPUs, 2 GiB RAM and 128 processes. Measure real peak memory for your clips and hardware; these are starting limits, not capacity guarantees. Container inference is CPU-only. A missing model does not prevent the demo or health endpoint from running.

Optional WhisperX alignment is not included in this image. The standard image supports transcription; use a separately tested image and persistent Hugging Face/NLTK caches if alignment is needed. Do not install dependencies interactively into the read-only running container.

## Before exposing a trusted deployment

1. Run the Python and Node suites and build the image in CI. Freeze and audit resolved Python dependencies and base-image digests for each release; the current requirements intentionally allow dependency updates, especially yt-dlp compatibility fixes. Record the image digest for rollback. Scan the resulting image and review dependency/model licenses.
2. Provision a reverse proxy on the same host, with a valid TLS certificate and authentication (prefer identity-provider access control; use separately managed credentials). Bind the application to loopback as in Compose. Never publish port 8000 on all interfaces. A containerized proxy needs a private Docker network instead of a publicly published application port.
3. Set `LYRICS_PUBLIC_ORIGIN=https://lyrics.example.com` before starting Compose. The proxy must preserve the public `Host` header and browser `Origin`. The server accepts one configured exact origin; do not rewrite requests to localhost or use wildcard origins. Do not rely on spoofable forwarded headers as authentication.
4. At the proxy enforce authenticated access to **all** pages, APIs and job polling; body size at most 50 MiB, connection limits, conservative request rates and much stricter transcription limits. Start with one transcription request per minute per identity and reject bursts. Use finite upstream timeouts and bound the number of open connections. Verify real limits against malformed/slow requests and large media. The application's locks are not a substitute for ingress abuse protection.
5. Restrict outbound traffic to required media/model providers, monitor subprocess and CPU/memory usage, set disk quotas for the data volume, and configure log rotation. Do not provide browser cookies or account credentials to download tools. Keep one application instance: in-memory work coordination and local SQLite are not a distributed queue.
6. Back up and restore the library, run a real authorized short-media smoke test, and verify rejection of invalid origins, unauthenticated requests and oversized uploads before granting access. Confirm restart recovery and explain that in-flight jobs may be lost on restart.

Use a managed worker queue, durable job state and user-scoped storage before scaling horizontally or supporting untrusted users. That adds operational complexity but provides isolation and reliable recovery the single-process baseline cannot promise.

## Health and operations

`GET /healthz` is a lightweight liveness check, not proof that a model is installed or inference succeeds. Observe `docker compose ps` and `docker compose logs --tail=100 app`. Alert on unhealthy state, repeated job failures, memory pressure and data-volume growth. Do not expose logs containing private lyrics or request details publicly.

For updates, back up first, rebuild a reviewed image and restart the service in a maintenance window. Keep the previous image digest and a database backup. Test schema compatibility before rollback; an old binary may not read a newer schema.

## Backups

SQLite must be copied consistently. For a simple offline backup:

```sh
docker compose stop app
docker compose run --rm --no-deps app python -c "import sqlite3; s=sqlite3.connect('/app/data/lyrics.sqlite3'); d=sqlite3.connect('/app/data/backup.sqlite3'); s.backup(d); d.close(); s.close()"
# Create a local backups directory first, then export the consistent snapshot.
docker compose cp app:/app/data/backup.sqlite3 ./backups/lyrics.sqlite3
docker compose start app
```

Run this after the library has been created. Protect the exported file with the same access restrictions as the live database. Keep encrypted, versioned backups outside the host and rehearse restoring a copy. Stop the app before restoring `lyrics.sqlite3`, ensure UID 1000 can write the restored database, and preserve the original until verification. Models are reproducible downloads; record their identifiers/checksums separately rather than backing them up with private library content.

## Media permissions and privacy

Only process media and lyrics you are entitled to download, transcribe, store and display. Public availability is not permission. Review provider terms and obtain rights for your actual deployment; this app grants none. Do not commit downloaded audio, models, private library databases, secrets or cookies. Transcription runs locally, but YouTube playback/downloads and LRCLIB searches contact their respective providers. Automatic preparation may send track/artist search fields inferred from a YouTube title to LRCLIB; manual reference lookup sends the entered search fields. Audio is not sent to LRCLIB. The server-side library is shared, not a private user vault.

## GitHub CI/CD pipelines

Two workflows are included under `.github/workflows/`:

1. **`.github/workflows/test.yml`** — runs on every push and pull request: executes `python -B -m unittest discover -v`, `node --test`, validates `compose.yaml`, builds the Docker image, and checks `GET /healthz`.
2. **`.github/workflows/deploy.yml`** — runs only on manual dispatch:
   - **`verify`**: re-runs the Python and Node test suites.
   - **`publish-ghcr`**: builds the Docker image and pushes it to GitHub Container Registry (`ghcr.io/<owner>/lyrics-learn`) using the built-in `GITHUB_TOKEN`. Set repository variable `INSTALL_WHISPER_MODEL=1` if you want the Whisper model baked into the GHCR image.
   - **`deploy-huggingface`** *(optional)*: runs when repository variable `HF_SPACE_ID` (e.g. `username/lyrics-learn`) and secret `HF_TOKEN` are set. Automatically injects the Hugging Face Spaces Docker frontmatter and `LYRICS_AUTO_DOWNLOAD_MODEL=1` and pushes to the Space's Git repository.
   - **`deploy-render`** *(optional)*: runs when repository variable `RENDER_DEPLOY_ENABLED=true` and secret `RENDER_DEPLOY_HOOK_URL` are set.

## Historical hosting comparison — revalidate before use

Because local transcription uses `faster-whisper` (`base.en` ≈ 141 MB on disk, ~500–900 MB peak RAM during transcription) plus `yt-dlp` and Node.js, free PaaS memory limits matter:

| Platform | Free resources | GitHub integration | Whisper fit & tradeoffs |
| :--- | :--- | :--- | :--- |
| **Hugging Face Spaces (Docker SDK)** | 2 vCPU, **16 GB RAM** | Synced automatically via `.github/workflows/deploy.yml` (`HF_SPACE_ID` + `HF_TOKEN`) | **Best free fit for `base.en` transcription.** `SPACE_HOST` is auto-detected for same-origin checks. Sleeps after inactivity; free Spaces have ephemeral disk across rebuilds. |
| **Render (`render.yaml`)** | 0.1 CPU, **512 MB RAM** | Native auto-deploy on `git push` via `render.yaml` Blueprint | Easy 1-click GitHub connect with TLS and `RENDER_EXTERNAL_URL` auto-detection. Uses `LYRICS_WHISPER_MODEL=tiny.en` in `render.yaml` to stay near 512 MB RAM; sleeps after 15 min idle; ephemeral disk on free tier. |
| **Koyeb (Free Web Service)** | 0.1 vCPU, **512 MB RAM** | Native GitHub Dockerfile deploy | Auto-deploys from GitHub with TLS and `KOYEB_PUBLIC_DOMAIN` auto-detection. Set `LYRICS_AUTO_DOWNLOAD_MODEL=1` and `LYRICS_WHISPER_MODEL=tiny.en` for 512 MB RAM; sleeps after ~1 h idle. |
| **Oracle Cloud Always Free (ARM VM)** | Up to 4 OCPU, **24 GB RAM** | Pull `ghcr.io` image from `deploy.yml` + `docker compose` | Always-on with persistent volume for SQLite and `base.en`, behind Caddy/Nginx TLS. Requires manual VM provisioning rather than a PaaS GitHub button. |

> **Note:** On platforms without persistent disks (free HF Spaces, Render Free, Koyeb Free), the SQLite cache (`data/lyrics.sqlite3`) resets when the container restarts or redeploys. On all free tiers, YouTube audio downloads still depend on YouTube allowing unauthenticated datacenter requests.

## GitHub handoff (local only)

Before publishing, inspect every staged file for private data and choose a code license you own the rights to grant. Model/provider licenses are separate. The repository includes a CI workflow, ignore rules and container configuration. If no Git repository exists:

```sh
git init
git add .
git diff --cached --stat
git commit -m "feat: prepare lyrics practice application"
```

Review the complete staged diff, not only its summary. Create/push to a remote only after the owner explicitly authorizes the destination, operation and credential/session. No remote commands are part of this runbook's execution.

