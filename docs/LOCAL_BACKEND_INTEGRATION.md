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
- On the VM, send `/api/` directly to port 4000 through the reverse proxy, with the remaining paths going to the frontend port. Preserve cookies, the original origin, range headers and request bodies. For video PUTs enable request streaming, allow the supported 500 MiB payload and allow time for the transfer. Keep the API loopback-bound when the reverse proxy is on the same host.

## Pilot acceptance

### Edited recording approval

For MP4 and M4V upload review, install FFmpeg with libx264 and AAC support on the backend VM. Set `FFMPEG_PATH` to its executable or install `ffmpeg` on PATH. The backend prepares an H.264/AAC playback copy and keeps the smaller file for review and publication. It runs one encoder at a time per backend process. Allow staging space for the source and candidate copy. MongoDB stores the original byte count in `sizeBytes` and the accepted count in `storedSizeBytes`. WebM and MOV retain their uploaded format.

Tutors submit edited files from the curriculum upload form. The backend stages the bytes in a private directory and queues the recording in the Schools database. In production, configure `VIDEO_REVIEW_DIR` on a persistent backend volume with space for pending recordings. When using multiple backend instances, mount the same volume on each instance.

A signed-in super admin opens `/admin/recordings` to preview and approve or reject the file. Approval copies it to the private Azure container and checks its size, content type and ETag before publishing the course video. If Azure is unavailable, use **Retry Azure transfer** on the approved item. Rejection removes the staged file. The tested account is `thinkovastorage` and the private container is `thinkova-videos`.

After submission, **Preview recording** opens the staged copy through an authenticated GET on the tutor upload ID. It checks the upload owner and current tutor scope. The upload ID is also the filename stem in Azure. The approval service uses an HTTPS create-only SAS valid for 30 minutes. The playback API checks access before issuing a read-only SAS valid for two hours. Each signed link grants its permission to whoever holds it until expiry.

To evaluate the transfer, set `THINKOVA_TEST_AZURE_REVIEW=1` and run `scripts/test-recording-backend.ps1` from the repository root with Docker running. The test generates a two-second MP4 with audio, exercises the tutor and admin APIs, downloads and decodes the approved copy, then deletes the test blob. Private SAS URLs are excluded from test output.

For the optional OpenWA container, run Compose with `docker compose --env-file backend/.env -f docker-compose.openwa.yml up -d` so it reads the backend's API key.

1. Run `node scripts/check-service-split.mjs` with both processes running. It checks that private APIs return 401 through both ports and that opening `/tutor` signed out redirects to tutor login.
2. Use the linked tutor login and select the assigned batch and Robotics Starter. Save the supplied Google Meet link, class title and start/end time. Check the response to `POST /api/tutor/class-sessions` and retain the class ID. The class lives in the dashboard database and its audit event in Schools.
3. Sign in as the parent in a separate browser profile. Select the enrolled student. Confirm the scheduled class ID appears in `GET /api/learning/class-sessions?studentId=...`. Eligibility joins the Commerce enrollment to the dashboard class by both batch and course, then checks the Schools assignment.
4. Within ten minutes before start and before the scheduled end, click Join. Confirm the authenticated POST returns the tutor's saved URL. Reopen once and verify one attendance record for that student and class. Record HTTP status, class ID and timestamps in eval notes. Keep session cookies, private links and SAS tokens out of logs. Meet admission and tutor-confirmed presence are separate checks.
