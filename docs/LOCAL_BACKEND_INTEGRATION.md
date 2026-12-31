# ThinkOva backend integration

## Run locally

Use Node 22 and install dependencies once from the repository root with `npm ci`. Start each workspace in its own terminal.

| Folder | Development | Production build | Start built app |
| --- | --- | --- | --- |
| `backend/` — port 4000 | `npm run dev` | `npm run build` | `npm start` |
| `frontend/` — port 3107 | `npm run dev` | `npm run build` | `npm start` |

Open `http://localhost:3107`. The browser calls relative `/api/...` URLs. Locally Next forwards those requests to the API. The frontend page guard asks the backend to validate the current session. Database drivers, session signing, payment handlers, notification dispatch and the recording delivery scheduler run in the API process. Both workspaces use the repository lockfile and the contracts and course definitions in `shared/`.

## Configuration and migration

- `frontend/.env` holds public site settings and server-side `BACKEND_ORIGIN`. Backend configuration lives in `backend/.env`. Start fresh installations from the corresponding example files. Use `DASHBOARD_ORIGIN=http://localhost:3107` for local browser requests. Keep the session secret unchanged during cutover to preserve signed sessions.
- Configure Schools and Commerce connection strings with their original database names. The tutor dashboard uses the Schools MongoClient to access `thinkova_tutor_dashboard`. Each configured domain driver shares one connection attempt across concurrent callers. The default limit is 20 pooled connections **per client per MongoDB server**, plus monitoring connections. Replicas and API processes multiply the connection budget. Change `MONGO_MAX_POOL_SIZE` after measuring Atlas connections, latency and queue timeouts.
- Run `node scripts/provision-class-scheduling.mjs --dashboard-only` for a read-only legacy count. If either count is positive, stop legacy writers and back up both databases before running the existing `--dashboard-only --apply --migrate-dashboard-records` copy. Verify source IDs and counts against the destination before restarting writers. Existing enrollments, sessions, Blob objects and upload IDs retain their current locations.
- For existing disk-backed videos, set `VIDEO_UPLOAD_DIR` to the absolute path of the existing video directory. For private Azure storage, set the storage connection string and container in the backend environment. Configure the recording automation URL and token there. On a VM run one scheduler, and point externally configured callbacks at the public HTTPS API path.
- On the VM, send `/api/` directly to port 4000 through the reverse proxy, with the remaining paths going to the frontend port. Preserve cookies, the original origin, range headers and request bodies. Enable request streaming and allow at least 8 MiB per chunk request. If you serve the legacy video endpoint, allow its 500 MiB single-request payload. Keep the API loopback-bound when the reverse proxy is on the same host.

## Pilot acceptance

### Direct tutor recording publication

Tutor uploads and publication require an assigned batch and course. Admins can unpublish from **Published recordings**. Unpublishing hides the recording and stops new signed playback links. Previously issued Azure SAS links can be used until their expiry. The blob is retained. The recording worker removes expired private staging files after a one-hour grace period and leaves queued and running jobs available for recovery.

```mermaid
flowchart LR
  Tutor[Tutor Cloud uploads] --> Gate[Active course and batch assignment]
  Gate --> Chunks[Private source chunks and Mongo job]
  Chunks --> Worker[FFmpeg checkpoint worker]
  Worker --> Azure[Private Azure MP4 under course slug and UUID]
  Azure --> Publish[Verify and publish in a Mongo transaction]
  Publish --> TutorLibrary[Tutor recording library]
  Publish --> Admin[Admin in-web notification]
  Publish --> Lesson[Student lesson recording list]
  Lesson --> Access[Check learner ownership and current enrollment]
  Access --> Replay[Read-only Azure playback URL]
```

The recording UUID identifies an object under `{course-slug}/week-{week}/{uuid}.mp4` for current Cloud uploads. Azure represents the course folder as a blob prefix. MongoDB writes the upload state and the current lesson video pointer in Schools and the immutable publication entry in `thinkova_tutor_dashboard.tutor_recording_publications` in one transaction. Run the normal class provisioning script to install the tutor, lesson and recent-notification indexes.

The tutor library is partitioned by tutor ID and stores the course, optional batch, lesson week and authorized UUID path. The existing roster joins those course and batch IDs to Commerce enrollments and students. Student visibility follows the current enrollment, including changes after publication. Course-wide recordings appear for the course and batch recordings appear for the matching batch. The admin feed polls every ten seconds while the recordings page is open and links to the authenticated playback route.

Install ffprobe alongside FFmpeg, or set `FFPROBE_PATH` to its executable. When publishing, the backend reads runtime, resolution, audio availability and embedded chapter titles from the stored playback copy. The lesson player shows those details below the video. Older native videos and uploads with unavailable probe details can show runtime and resolution after the browser loads their metadata.

Tutors upload edited files from the curriculum form. The backend reserves a UUID, stages the file privately, uploads it to Azure and verifies size, content type and ETag before publishing the course replay. The super-admin page at `/admin/recordings` lists published recordings for playback.

Install FFmpeg with libx264 and AAC support on the backend VM. Set `FFMPEG_PATH` or install `ffmpeg` on PATH. Set `VIDEO_REVIEW_DIR` to a persistent private volume shared by the API and every worker. Budget space for source chunks, assembled sources, segments, and final MP4s.

Tutor Cloud uploads accept up to 1 GiB. The browser sends up to two 8 MiB chunks concurrently and keeps the most recent upload ID for the signed-in tutor in browser storage. Reselect the same file for an interrupted upload to verify and skip the chunks already on the backend. The legacy single-request upload still caps at 500 MiB.

Incomplete upload tickets are swept after expiry. Jobs that exhaust retries keep their staging files for roughly one hour so the tutor can retry. The recording worker then expires the job and deletes its scratch files. It also removes leftover local files from published chunked uploads and checks expired staged uploads for committed, unpublished Azure blobs. Azure handles expiry of uncommitted blocks.

After receiving the source, the API queues compression in MongoDB and returns so the tutor can close the browser. FFmpeg reports progress and writes validated 60-second video segments by default. A worker reclaiming the job verifies saved segment checksums before reusing them. Audio is encoded once from the source during MP4 assembly to avoid gaps from independently encoded audio segments. Once the final MP4 is validated, the worker queues Azure publication under the same UUID.

For a separate worker, run `npm run build:recording-worker` after the backend build. On the API set `ENABLE_RECORDING_WORKER=false`. Start the worker with `npm run start:recording-worker` from the repo root. Both processes use the existing MongoDB databases and the same persistent, private `VIDEO_REVIEW_DIR` mounted at the same absolute path. The volume must support hard links. FFmpeg runs in the worker process, with separate leases for encoding and publishing. Use `THINKOVA_MULTI_REPLICA=true` on every API replica to disable in-process cron and recording workers. Hosts without a shared persistent volume need a different staging backend before they can accept resumable uploads.

Compare the mount configuration from the API and worker service definitions. An identical path can still point to separate container volumes. Both service accounts need to read, create, and remove staging files. On Linux, use the same service account or an exclusive shared service group with a private setgid mount directory (mode `2770`) and a service umask of `0007`. The API uses group-accessible permissions for new chunks under a setgid root. Check existing staged files separately since their ownership and modes were set at creation.

Review commerce indexes with `node scripts/provision-class-scheduling.mjs --commerce-indexes-only`. Add `--apply` only against the intended environment. Review the number of expired session records first because the TTL index starts removing them when enabled. The lookup indexes are non-unique for compatibility with imported data.

Schedule one authorized request per cron job using `POST /api/cron` with a single `jobId`. Schedule `job.admin_payment_summary` every five minutes and run it once when setting up production. The Admin home reads its saved totals, with no financial directory scan in the production request. The refresh job still computes the full ledger in the background. Configure the Upstash REST URL and token for shared rate limiting. Use distinct `RATE_LIMIT_NAMESPACE` values across environments and configure the ingress to overwrite forwarded client IP headers.

`VIDEO_DIRECT_HLS_MEDIA=true` issues five-minute, read-only media URLs from an authorized playlist. Segments then go directly to the storage origin or CDN. A previously issued media URL is usable until expiry. Test range requests, CORS, expiry and playback on the configured origin before enabling this option.

The UUID identifies both the upload and the Azure object. After staging, the backend reconciles Azure's uncommitted blocks, sends missing 2 MiB blocks, and commits them in order with an overwrite precondition. The 30-minute create-only (`sp=c`) or backend 30-minute read/write (`sp=rw`) SAS stays isolated to direct Azure Blob Storage (`*.blob.core.windows.net`).

### Protected CDN playback & media format verification

- **CDN endpoint selection (`AZURE_VIDEO_CDN_ENDPOINT`)**: When configured, `GET`/`HEAD /api/learning/videos/blob/{uploadId}` authenticates the session, verifies active course/batch enrollment or tutor/admin scope, and issues a `307` `private, no-store` redirect to an HTTPS-only, read-only (`sp=r`) SAS URL on the configured Azure Front Door / HTTPS CDN endpoint (fixed 30-minute playback TTL, overriding legacy TTL settings, `AZURE_VIDEO_CDN_STRIP_CONTAINER=true` if the origin path already maps to the container). When `AZURE_VIDEO_CDN_ENDPOINT` is unset, playback directs securely to the private Azure Blob endpoint.
- **Cache behavior**: Playback SAS tokens cryptographically sign `rscc=private, no-store`, `rscd=inline`, and `rsct=<mime>` so both edge CDN and browser caches never serve protected video bytes to unauthenticated or post-expiry requests, and `blob/[uploadId]` responses include `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`, and `Vary: Cookie, Authorization, Origin`.
- **FFprobe / FFmpeg playback format enforcement**: Every MP4 and MOV upload is inspected with `ffprobe` (`inspectPlaybackFormat`) and normalized via FFmpeg so published MP4s strictly use H.264 (`yuv420p`) video, AAC/MP3 (or silent) audio, and `+faststart` (`moov` atom before `mdat`) for instant HTTP `206` byte-range seeking. Smaller MP4 inputs are only kept un-transcoded when `inspectPlaybackFormat` confirms they are already browser-playable and faststart-ordered (or losslessly remuxed via `ensureFastStartMp4`).
- **Player recovery**: `LessonPlayerSection` binds native `<video>` progress, duration, chapter/note seeking, and completion events, passes `studentId` on playback requests, and probes `HEAD` on playback errors to refresh expired short-lived SAS tokens while restoring `currentTime` (or surfaces an explicit access error when a session or enrollment has been revoked).
- Run `node scripts/validate-cdn-playback.mjs --require-cdn --blob <test-recording-path> --load-requests 24 --concurrency 4` to test a designated recording on the configured edge. The probe checks SAS and cache policy, range status and length, anonymous access before and after load, and p50 and p95 request times. With `--require-cdn`, a missing `AZURE_VIDEO_CDN_ENDPOINT` stops the probe before any requests. For a storage-origin-only check, omit `--require-cdn` and verify the report's `viaCdn` field.

The worker retries interrupted Azure transfers with a fresh SAS and the same staged file. If automatic retries are exhausted, use **Resume transfer** in Cloud uploads. Persistent staging is required to recover across backend restarts.

For a live Azure test, set `THINKOVA_TEST_AZURE_REVIEW=1` and run `scripts/test-recording-backend.ps1` with Docker running. It checks tutor publication, access, byte ranges and decoded frames, then submits four simultaneous uploads and reports the input and stored sizes. It removes the test blobs afterward.

For the optional OpenWA container, run Compose with `docker compose --env-file backend/.env -f docker-compose.openwa.yml up -d` so it reads the backend's API key.

1. Run `node scripts/check-service-split.mjs` with both processes running. It checks that private APIs return 401 through both ports and that opening `/tutor` signed out redirects to tutor login.
2. Use the linked tutor login and select the assigned batch and Robotics Starter. Save the supplied Google Meet link, class title and start/end time. Check the response to `POST /api/tutor/class-sessions` and retain the class ID. The class lives in the dashboard database and its audit event in Schools.
3. Sign in as the parent in a separate browser profile. Select the enrolled student. Confirm the scheduled class ID appears in `GET /api/learning/class-sessions?studentId=...`. Eligibility joins the Commerce enrollment to the dashboard class by both batch and course, then checks the Schools assignment.
4. Within ten minutes before start and before the scheduled end, click Join. Confirm the authenticated POST returns the tutor's saved URL. Reopen once and verify one attendance record for that student and class. Record HTTP status, class ID and timestamps in eval notes. Keep session cookies, private links and SAS tokens out of logs. Meet admission and tutor-confirmed presence are separate checks.

### Class recordings and adaptive playback

The tutor library at `/tutor#recordings` reads `/api/tutor/recordings`. The existing admin chunk upload and recording worker produce an MP4 plus aligned four-second HLS byte ranges at 240p, 360p and up to 720p, limited by source height. Allow additional worker time, staging space and private blob capacity. Existing MP4 recordings continue playing directly.

The player probes the protected UUID endpoint with `?stream=info`. Master and quality playlists use same-origin links. Every media range request to the app checks current access before redirecting to a read-only 1800-second SAS. Previously issued links can still work until expiry. Keep redirects and signed media out of shared caches and logs. Allow the portal origin on Azure/CDN for GET, HEAD and OPTIONS, allow Range and expose Content-Range, Accept-Ranges and Content-Length. Preserve query strings and byte ranges through the CDN. Without working range delivery the player can fall back to MP4.

Run `./scripts/test-recording-backend.ps1 -AdaptiveOnly` with Docker, FFmpeg and FFprobe to exercise encoding, simulated private storage, publication, playback and revocation.
