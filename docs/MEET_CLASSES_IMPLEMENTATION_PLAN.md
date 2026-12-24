# ThinkOva Meet classes implementation plan

Prepared 8 December 2026. Based on the supplied architecture version 2.0 and the current working tree.

Deliver this journey: **tutor saves a Google Meet link for an assigned class → enrolled students join → tutor records and edits externally → uploads the edited video → SUPER_ADMIN reviews and publishes → enrolled students watch the replay.**

This is the implementation specification. Application code, tutor accounts and cloud collections have not been changed in this planning pass. Reuse the existing MongoDB databases; a third database or a database per tutor/class is unnecessary.

The dedicated Tutor and Admin dashboards are upcoming products. Build their shared services and API contracts first so each dashboard can connect when its design is ready. The existing tutor screen is a reference for current controls, and the existing student dashboard is the first integration target. Enable the full recording workflow for pilot users once both staff dashboards can complete their parts of the flow.

## 1. Current readiness and blockers

Read-only checks against the configured cluster succeeded on 8 December 2026. The initial restricted-network probe failed; the subsequent network-enabled probe connected successfully.

| Area | Observed state | Implementation requirement |
| --- | --- | --- |
| MongoDB | `thinkova_schools` and `thinkova_commerce` both respond to ping. | Reuse their existing routed connections. |
| Tutor login | One ACTIVE tutor profile in schools; **zero users with role TUTOR** in commerce. | Link the approved tutor profile to a real authenticated user. A profile is not a login account. |
| Class/media collections | `class_sessions`, `recordings`, `audit_events`, `batch_course_assignments`, `video_uploads` and `course_videos` were absent from schools. | Create collections, validators and indexes through an idempotent migration. Code for the last two exists locally but that does not create remote collections until provisioning/writes occur. |
| Azure | Neither a storage connection string nor the account-name/key pair is configured locally. | Provision a private container and server credentials; deployed configuration remains a separate check. |
| Tutor scheduling | The current Schedule tab contains hardware inventory and a demo-day notice. | Build the scheduling API first. Connect the assigned class form and list in the upcoming Tutor dashboard. |
| Student live classes | API generates a demo URL; main panel uses fixed calendar/replay data and a disabled Join button. | Replace both API and component fixtures with stored sessions. |
| Replay | Lesson player has a real video element; RecordingModal uses canvas, simulated time and synthesized audio. | Reuse a real player for class replays and remove simulation from that production path. |
| Approval | Tutor upload/publish controls and `POST /api/tutor/videos` publish directly. | Introduce admin review and close all alternative publication paths. |
| Admin | No admin dashboard route or recording-review API was found in this checkout. SUPER_ADMIN login currently redirects to `/tutor`. | Build role-protected review APIs first. Add the Admin dashboard route and update its login redirect when that dashboard is ready. |

Existing upload/playback/CORS tests: **14 passed across two files** on 8 December. These use local/mocked storage paths; real Azure upload, seeking and CDN delivery are still acceptance work. Dashboard findings above are from source inspection, not a browser acceptance run.

## 2. Responsibilities and workflow

| Responsibility | Owner |
| --- | --- |
| Create the meeting, admit participants, control microphone/camera, end the call | Tutor in Google Meet |
| Store schedules, validate assignments, disclose the correct meeting link | ThinkOva APIs and MongoDB |
| Start/stop recording, download and edit the recording | Tutor's external recording tool and editor |
| Accept uploads and store replay files privately | ThinkOva APIs and Azure Blob Storage |
| Review, approve, publish, replace and unpublish | SUPER_ADMIN through the admin dashboard |
| Check student ownership, enrollment, course, batch and publication | ThinkOva on every join/replay authorization |

```mermaid
flowchart TD
    T[Tutor dashboard] -->|Save assigned class and Meet link| API[ThinkOva API]
    API <--> DB[MongoDB]
    S[Student dashboard] -->|Authorized join request| API
    API -->|Validated link| M[Google Meet]
    T -->|Host and record externally| M
    M --> E[Tutor computer and external editor]
    E -->|Edited file| U[Cloud Upload]
    U -->|Object scoped upload SAS and direct PUT| B[Private Azure Blob]
    U -->|Submit exact revision| A[Admin review queue]
    A -->|Approve and publish| API
    S -->|Replay authorization| API
    API -->|Temporary read SAS| S
    B -->|MP4 bytes| S
```

For manually pasted meeting URLs, ThinkOva controls its own class status and Join actions. The meeting organizer controls the provider room. A join event records that the learner opened the link. Built-in Meet recording depends on the organizer account's capabilities.

### Managed Google Meet

Enable the Google Meet API on the organizer's Google Cloud OAuth project. Configure `GOOGLE_MEET_CLIENT_ID`, `GOOGLE_MEET_CLIENT_SECRET`, and `GOOGLE_MEET_REFRESH_TOKEN` through backend secret configuration using organizer consent for `https://www.googleapis.com/auth/meetings.space.created`. Schedule the class with **Create a managed Google Meet at class start**. The organizer opens the new room with the authorized Google account and admits attendees.

**End class** first blocks new ThinkOva joins. Google must confirm the switch to creator-app-only entry before ThinkOva calls `endActiveConference`. The application does not provide a creator-owned join entry point. The public Meet URL is expected to stop admitting guests once Google applies the entry restriction. If Google closure is unconfirmed, the admin can retry from class management. The app records completion after Google accepts termination. Managed classes require this explicit closure, including after scheduled time elapses.

For live verification, create a fresh test class, join with the organizer and a second test Google account, copy the public URL, then click **End class**. Verify both test accounts are disconnected and that pasting the copied URL into a fresh guest browser context cannot enter the room. Record provider behavior separately from ThinkOva API results. [Google Meet entry-point policy](https://developers.google.com/workspace/meet/api/guides/meeting-spaces-configuration) · [Google Meet termination](https://developers.google.com/workspace/meet/api/reference/rest/v2/spaces/endActiveConference)

## 3. Dashboard frames and fixtures

### Upcoming Tutor dashboard

Use the current tutor screen as a reference for roster, assessments, doubts and video upload. The upcoming dashboard owns **Live Classes** and **Cloud Upload and Recordings**. The frame below describes the fields and actions those modules need. The final navigation and layout can follow the dashboard design.

```text
Tutor dashboard
  Assigned course [select]  Assigned batch [select]
  Live Classes                              [+ Schedule class]
  Title | Date/time | Status | Meet link saved | Recording status | Actions

  Schedule or edit class
    Course and batch: assigned options only
    Lesson/week, title, preparation notes
    Date, start, end, timezone
    Google Meet URL [https://meet.google.com/abc-defg-hij]
    [Save class] [Open Meet] [Mark ongoing] [Complete] [Cancel]

  Cloud Upload and Recordings
    Class [select]  Edited video [choose file]  [Upload]
    Progress / retry / verification / private preview
    [Submit for review]  Review result and rejection reason
```

Saving a class persists MongoDB metadata; it does not create a Meet room or send a raw meeting link to every student. Students fetch their authorized schedule. Refetch after tutor mutations and student tab focus; use modest polling, for example 60 seconds, for an open student dashboard. This is not WebSocket delivery.

Default uploads to the selected assigned class/batch. Disable the current unrestricted course-wide choice for ordinary tutors. Replace “Save & Publish to Students” with “Submit for review”; use actual API success before showing confirmation. Keep course/week lesson uploads compatible where existing content needs them.

### Student dashboard

```text
Selected child [select]  Enrolled course [select]
  Next class: title, actual date/time, timezone, tutor, preparation notes
  [Join class] or “Join opens at …” / Cancelled / Completed
  Upcoming: real class occurrences
  Replays: published recordings only → real video player
```

`LiveClassesSection`, `AppSidebar` and the learning page should consume the same class DTO and course selection. No production fallback to demo links, fake dates, sample tutors, static replay cards or the first enrollment. Retain layout, checklist UI and decorative motion. Show loading, empty, denied, offline and cancelled states explicitly. Clear stale video/class state on child/course changes and on denied responses; cancel stale requests.

Replace `RecordingModal`'s simulated media path with a reusable `<video controls playsInline preload="metadata">` player. Bind duration, progress and seeking to media events. Reuse the existing lesson player's real-video capability, keeping its surrounding learning UI. Do not use an iframe for managed MP4 files or silently fall back to simulated playback.

The current reminder button reports success even after a failed/non-success request. Bind reminders to real class IDs and durable outcomes before enabling that promise; otherwise keep reminders outside this release.

### Upcoming Admin dashboard

Connect the recording review module to the protected queue, preview, review, publish and unpublish APIs when the Admin dashboard is ready. The planned `/admin/recordings` screen shows filters, class/course/batch, tutor, submitted time, revision, private preview, reason and Approve/Reject controls. Publish becomes available after approval. Show the currently published revision beside a proposed replacement and include audit history. These controls require SUPER_ADMIN.

## 4. MongoDB connection and tutor login

Keep `SCHOOLS_DATABASE_URL` pointed at `thinkova_schools` and `STUDENTS_COMMERCE_DATABASE_URL` at `thinkova_commerce`. Preserve URI authentication options and store secrets only on the server. The driver uses `client.db()`, so the database name must be explicit in each configured URI; a generic URI fallback can otherwise route both domains to the same database.

Provision in this order:

1. Verify environment targets, database names, Atlas network access and narrowly scoped database-user permissions. Reuse the process-level router/connection promise; do not create a client per API request.
2. Run a migration in validation/dry-run mode first, then create missing collections, validators and indexes. Do not reseed or overwrite existing students, users or enrollments. Report duplicate records before adding unique indexes.
3. For the approved tutor, create or deliberately promote the matching commerce user to TUTOR and attach `tutors.userId` to that user's ID. Do not promote users through public signup, a client-supplied role or automatic email matching. Public signup currently creates PARENT accounts.
4. Use the existing verified password-setup/reset flow for an account without a password hash. No shared/default password; dispatch an invite only as a deliberate onboarding action.
5. Sign in through the existing `/api/auth/login`. It checks the password, writes a durable session and redirects TUTOR to `/tutor`. Update role redirects when the corresponding dashboards are available.
6. Require the current user role, ACTIVE linked tutor profile and assignment on every privileged request. Add account-disable handling and session revocation for offboarding.

Current `verifySessionToken` reads the session and user from commerce on each verification; no separate session cache was found. The proxy and route can duplicate these reads. Use request-scoped reuse after measurement, while preserving server verification. Do not add a long-lived role/assignment cache that outlives revocation. Session TTL cleanup is housekeeping; authorization must check expiry regardless of deletion timing.

The production commerce path already rejects a missing durable Mongo driver; extend that requirement explicitly to school/class/media routes. Production school routing can otherwise select the memory driver if configuration is absent. Durable class writes must return 503 rather than succeed in memory.

## 5. Data model and indexing

Use the existing string-ID convention and BSON Dates. UTC stores the scheduled instant; retain the IANA timezone `Asia/Kolkata` for display. The current batch entity has no `courseId`, so batch ownership alone cannot authorize an arbitrary course.

| Database and collection | Fields or change | Principal indexes |
| --- | --- | --- |
| commerce.users / sessions | Existing login and session records; approved role assignment; account-disable field | Normalized email uniqueness after duplicate check; sessions userId; expiry TTL on Date field |
| schools.tutors | Add explicit userId to existing ACTIVE/INACTIVE profile | Unique userId for linked records, using a partial index compatible with legacy profiles |
| schools.batch_course_assignments | id, batchId, courseId, status, createdAt, updatedAt; tutor authority remains `batches.tutorId` | Unique batchId + courseId; courseId + status |
| schools.class_sessions | id, courseId, batchId, tutorId, lessonId/weekNumber, title, prepNotes, startsAt, endsAt, timezone, provider, meetingUrl, status, revision, activeRecordingId, publicationRevision, audit timestamps | batchId + courseId + startsAt + id; tutorId + startsAt + id |
| schools.video_uploads | Existing fields plus classSessionId, recordingId, revision; immutable blob reference, size/type, ETag and readiness | Unique id; ownerUserId + createdAt; classSessionId + revision |
| schools.recordings | One immutable document per revision: id, classSessionId, uploadId, revision, ownerUserId, state, review decision/reason, timestamps; durationSeconds when verified | Unique classSessionId + revision; unique uploadId; state + submittedAt + id |
| schools.course_videos | Preserve as compatibility projection for legacy lesson clients; add classSessionId, recordingId and publication revision | Unique normalized course/batch/week scope after duplicate/mapping review |
| schools.audit_events | actorUserId, action, targetId, revision, reason, occurredAt, requestId | targetId + occurredAt; actorUserId + occurredAt |

`class_sessions.activeRecordingId` is the authoritative published replay for a class. `course_videos` is a compatibility projection, not an independent publication authority. Multiple class occurrences can belong to one week: each remains playable by class ID; the weekly lesson projection must designate one primary replay explicitly. Do not overwrite unrelated class replays with the same week key.

Use revision-checked conditional updates for edits/review/publication. The generic driver currently exposes neither compare-and-set results nor aggregation/index/collection migration methods. Add typed repository/driver capabilities that return match counts; a read followed by the existing blind `upsert()` is not a concurrency check.

Keep recordings, class publication pointer and audit writes in a **schools transaction**. The existing commerce transaction helper does not cover the separate schools MongoClient. MongoDB sessions must belong to the client performing the operations; do not pass a commerce session into the schools driver. See [MongoDB transactions](https://www.mongodb.com/docs/drivers/node/current/crud/transactions/).

State machines:

```text
Class:     SCHEDULED → ONGOING → COMPLETED; cancellation is explicit.
Upload:    UPLOADING → READY; failure/expiry can be retried with a new upload.
Recording: DRAFT → PENDING_REVIEW → APPROVED → PUBLISHED
                         └→ REJECTED → new revision for resubmission
Published: UNPUBLISHED or ARCHIVED through explicit admin action.
```

Uploading a replacement must not overwrite the published object or remove the previous replay. An admin atomically switches the active pointer after approving the replacement. A stale revision yields 409.

## 6. API contracts and formatting

Use Next.js Node route handlers, strict Zod input schemas, explicit IDs and ISO-8601 timestamps in JSON. Derive actor, tutor ID, storage location and review identity on the server. Never accept a role, approval flag, blob name or SAS URL as authority from the browser.

| Method and route | Contract |
| --- | --- |
| GET `/api/tutor/class-sessions?batchId=&courseId=&cursor=&limit=` | Assigned scope, bounded list and pagination; do not silently select the first batch. |
| POST `/api/tutor/class-sessions` | Validate assignment, exact Meet URL, course/batch binding and start/end; create and audit. Return 201. |
| PATCH `/api/tutor/class-sessions/{classId}` | Update allowed fields with expectedRevision; forbid client changes to ownership and published pointers. |
| GET `/api/learning/live-classes?studentId=&courseId=` | Resolve the selected student's active enrollment and return real next/upcoming/published-replay DTOs. No raw Meet URL in general listing. |
| POST `/api/learning/class-sessions/{classId}/join` | Body studentId. Recheck ownership, matching enrollment, course/batch, assignment validity, cancellation and join window. Return `{joinUrl}` privately. |
| POST `/api/tutor/videos/upload` | Reuse existing JSON upload ticket; add classSessionId and expected class revision. Server reserves recording revision and returns uploadId, uploadUrl, headers, expiry. |
| PUT `<Azure upload SAS>` | Browser sends bytes directly to the accepted object. This is Azure's upload operation. |
| POST `/api/tutor/videos/upload/{uploadId}` | Existing completion: verify owner/scope and committed Azure properties; mark READY. Repeated completion is safe. |
| POST `/api/tutor/recordings/{recordingId}/submit` | Owner submits the exact READY revision; stays private. |
| GET `/api/admin/recordings?state=PENDING_REVIEW&cursor=&limit=` | SUPER_ADMIN review queue. |
| GET `/api/tutor/recordings/{recordingId}/preview` and admin equivalent | Current owner/assigned tutor or SUPER_ADMIN only; issue temporary private read access. |
| POST `/api/admin/recordings/{recordingId}/review` | decision APPROVE/REJECT, reason and expectedRevision. SUPER_ADMIN only; save audit atomically. |
| POST `/api/admin/recordings/{recordingId}/publish` | Approve-state check and revision-checked atomic pointer switch; SUPER_ADMIN only. |
| POST `/api/admin/class-sessions/{classId}/unpublish` | Clear active pointer conditionally and audit. |
| GET `/api/learning/recordings/{recordingId}/play?studentId=` | Resolve exact published recording and selected-student entitlement; temporary read redirect. |
| Existing `/api/tutor/videos`, `/api/learning/videos` and `/api/learning/videos/blob/{uploadId}` | Delegate to the same authorization/publication service; no legacy bypass. |

For Join in a new tab, open a placeholder window synchronously on the button click, then POST authorization and navigate that window to the returned URL. Close it and show the error on failure. A 307 redirect from a POST would preserve POST at Google Meet; do not use that for this join contract. A server-redirect variant must use suitable GET navigation/303 semantics.

Suggested new request/response envelopes, retaining existing route shapes through adapters:

```json
{
  "courseId": "robotics-starter",
  "batchId": "batch_example",
  "weekNumber": 3,
  "title": "Sensors workshop",
  "startsAt": "2026-12-10T12:30:00.000Z",
  "endsAt": "2026-12-10T14:00:00.000Z",
  "timezone": "Asia/Kolkata",
  "meetingUrl": "https://meet.google.com/abc-defg-hij"
}
```

```json
{"success":true,"data":{"classSessionId":"cls_example","revision":1,"status":"SCHEDULED"},"requestId":"req_example"}
```

```json
{"success":false,"error":{"code":"REVISION_CONFLICT","message":"This class changed. Refresh before saving."},"requestId":"req_example"}
```

The IDs and Meet link above illustrate formatting, not provisioned resources. Return 400 invalid input, 401 missing/invalid login, 403 forbidden role, non-disclosing 404 for unavailable scoped objects, 409 state/revision conflicts, 413 oversized upload, 429 rate limits and 503 required service failure. Do not return raw database exceptions. Apply `Cache-Control: private, no-store` to sensitive API payloads, joins, preview and playback authorization.

Validate Meet URLs using parsed HTTPS scheme, exact `meet.google.com` hostname, approved meeting-code path, no credentials, port override or unapproved query/fragment. Do not fetch user-supplied URLs server-side. Proposed join window: 10 minutes before start through scheduled end, with any extension explicit and audited; server time decides availability.

Protect `/api/admin/*` in the proxy and require SUPER_ADMIN in each handler from the first backend release. Protect the Admin dashboard page when it ships. Same-origin is the initial deployment assumption. The current CORS helper covers video routes only; separate-origin class/review routes need deliberate OPTIONS handling, allowed headers/methods and actual-request authentication. Cookie mutations also require an Origin/CSRF policy; CORS alone is not authorization.

## 7. Function calls and aggregation changes

Keep UI functions thin and place policy in reusable services. Proposed names below are new work.

```text
saveClass(form)
  → validateClassInput()
  → requireTutorAssignment(userId, batchId, courseId)
  → classSessionsRepository.createOrUpdate(expectedRevision)
  → writeAuditEvent()

getStudentClasses(studentId, courseId)
  → requireStudentOwnership()
  → resolveActiveEnrollment()
  → classSessionsRepository.listForBatchCourse()
  → attachPublishedReplaySummaries()

joinClass(classId, studentId)
  → requireStudentClassAccess()
  → validateJoinWindowAndStoredUrl()
  → returnPrivateJoinUrl()

uploadTutorVideo(file, classId)
  → reserveRecordingRevision() → createVideoUpload()
  → browser PUT → verifyVideoUpload()
  → submitRecordingForReview()

publishRecording(recordingId, expectedRevision)
  → requireSuperAdmin() → verifyApprovedArtifact()
  → schoolsTransaction(switchActivePointer, updateProjection, writeAudit)

playRecording(recordingId, studentId)
  → requireStudentClassAccess() → resolveActivePublishedRecording()
  → resolveImmutableBlob() → generateReadCapability() → 307 GET redirect
```

Refactor these existing bottlenecks and ambiguous fallbacks:

| Existing code | Required change |
| --- | --- |
| `/api/tutor/batches` lists all tutors, picks the first batch and sequentially looks up each student/parent. | Resolve tutor by indexed userId, accept authorized batch selection, paginate roster, bulk-read student/parent IDs with projections. Return only required parent fields. |
| `verifyTutorVideoAccess` authorizes any active tutor for course-wide content and does not receive courseId. | Require explicit course/batch/class scope; validate the course-to-batch binding and active linked tutor identity. |
| Live-class API selects first ENROLLED record and uses batch RUNNING as live status. | Resolve explicit enrolled course and stored class occurrence; derive display status from schedule plus tutor-reported state. |
| `getSharedCurriculum` downloads all course videos and filters in memory; missing batch can select another batch's video. | Query authorized scopes in MongoDB and use one publication resolver. Missing batch is not permission to expose every batch. |
| `getCourseVideos` / `getCourseVideoByWeek` and lesson fallbacks resolve separate copies of URLs. | Use canonical publication IDs and deliberate, approved legacy/course-wide compatibility. Enforce the same policy on blob, local-stream and metadata routes. |
| Tutor publication loops batches/enrollments and sequentially writes every student's progress. | Switch one publication pointer transactionally; progress stores watch activity, not copies of publication URLs. |
| Blob playback loops every child and enrollment for a parent. | New route requires selected studentId and targeted checks. Keep legacy route parent-entitlement compatibility bounded while clients migrate; it must still require active approved publication. |

For class/review lists, use indexed `$match`, stable sort and bounded pagination before expanding results; use projections and bounded `$lookup` only where appropriate within schools. Commerce and schools are separate databases: resolve enrollment/ownership in commerce, then query schools using validated IDs. Do not assume a normal `$lookup` joins across these databases. Add typed repository aggregation support only for necessary use cases; the current generic driver has none.

Retain client pooling, add measured pool/wait limits for the deployment's replica count, and avoid full-collection status scans. MongoDB recommends reusing a client within a process; see [connection pools](https://www.mongodb.com/docs/drivers/node/current/connect/connection-options/connection-pools/).

## 8. Secure upload and playback

### Upload

Reuse `uploadTutorVideo` → upload ticket → direct Azure PUT → completion → property verification. Keep create-only upload permission and generate a new object for every revision. Store account/container/blobName, ETag and verified metadata in MongoDB; never persist SAS URLs as permanent video references.

Current limit is 500 MiB with a 30-minute single-PUT ticket/client timeout. A maximum-size file needs about 35 minutes at 2 Mbps before overhead. Test a representative edited lesson on the expected tutor connection; increase scope to resumable block upload/renewal if that fails. READY verifies accepted properties, not codecs or malware. Require an actual browser-playable MP4 pilot sample and a review checklist. H.264/AAC with fast-start metadata is a proposed export profile; confirm it on supported devices. Merely renaming a MOV to MP4 does not convert it.

Use private Blob containers with HTTPS. Browser-to-Blob upload still needs a network-reachable storage endpoint and correctly scoped SAS. Configure Blob CORS separately from API CORS for exact frontend origins, PUT/GET/HEAD, required content/x-ms/range headers and necessary exposed headers. Real upload, no-credential denial, overwrite rejection and seeking are release gates.

### Playback correction

The API checks identity and publication **before generating** a SAS for the recorded blob. Azure validates the SAS when bytes are requested. There is no saved SAS to match and no Azure POST in the playback path.

```mermaid
sequenceDiagram
    participant Student as Student video player
    participant API as ThinkOva API
    participant DB as MongoDB
    participant Blob as Private Azure Blob
    Student->>API: GET recording play route with studentId
    API->>DB: Verify ownership, enrollment, class scope and active publication
    DB-->>API: Immutable approved recording and blob reference
    API-->>Student: 307 redirect to read-only HTTPS SAS
    Student->>Blob: GET MP4, optionally with Range
    Blob-->>Student: 200 or 206 video bytes
```

Use the stable API URL as the video `src`; do not fetch the whole MP4 into application memory. Browser range requests enable seeking. Azure documents full reads as 200 and range reads as 206; see [Get Blob](https://learn.microsoft.com/en-us/rest/api/storageservices/get-blob).

The existing read SAS lasts two hours. Proposed improvement: configurable shorter expiry, for example 15 minutes, with reauthorization on expiry, restored currentTime and bounded retry. Test long playback and late seeking. A disclosed SAS remains a bearer capability until expiry; enrollment removal or unpublish stops new issuance, not an already issued URL. This is access control, not DRM.

### CDN as a separate delivery phase

The attached v2 architecture uses direct Blob playback. No CDN configuration was verified in this audit. Add CDN delivery only after the same private-playback tests pass without it.

```text
Student → ThinkOva authorization → protected CDN URL
        → CDN edge → private Blob origin on cache miss → MP4 bytes
```

Microsoft's [Front Door Blob guidance](https://learn.microsoft.com/en-us/azure/frontdoor/scenario-storage-blobs) describes SAS query handling and private-origin options. Keep the full SAS query in the cache key; do not strip authorization parameters or add a permanent origin SAS to an otherwise public route. Private Link protects the origin connection, not student entitlement.

Start private CDN routes with caching disabled until cache-hit authorization/expiry is proven. Enabling shared caching requires a supported viewer-authorization design, bounded cache lifetime, no stale serving after token expiry and explicit cache-hit tests for missing/expired credentials. Otherwise a valid earlier request could expose cached video. Do not assume an origin SAS is checked on every cache hit.

Disabling public network access on the same account would break the current direct browser upload. A private-origin CDN design needs a separate reachable upload/staging path or another validated upload transport. Do not turn on an origin firewall without resolving that dependency. Test range delivery, token expiry, unpublish, replacement and origin bypass before enabling CDN caching.

## 9. Implementation sequence and acceptance

The existing **8–12 working day** estimate covers the live-class feature for one engineer, assuming Azure access, an available reviewer and successful representative file testing. The broader Tutor and Admin dashboard builds need their own estimates. Validate staff API contracts in staging while those dashboards are in development, then schedule the end-to-end pilot after both are connected. Tutor recording and editing are external to this estimate. Protected CDN delivery has a separate estimate of 3–5 working days after the authorization design is selected. Resumable uploads, media scanning and recovery remain part of the extended storage release.

| Phase | Effort | Completion gate |
| --- | --- | --- |
| 1. MongoDB migration and tutor onboarding | 1 day | Correct database targets; indexes/validators present; approved linked tutor signs in; parent cannot gain tutor role; inactive tutor denied. |
| 2. Scheduling APIs | 1–2 days | Assigned class saved and edited through the API with revision checks. Invalid URLs and unauthorized course or batch combinations are rejected. |
| 3. Student schedule and Join | 1 day | Correct student/course sees real class; join window enforced; copied API request from another parent/batch denied. |
| 4. Azure upload and recording revisions | 1–2 days | Real private upload verified; exact class/revision mapping; failed/retried upload handled; pending video invisible to students. |
| 5. Admin review and publication APIs | 2–3 days | Role-protected preview and review, stale revision rejection, atomic publish/replacement/unpublish, and closure of the old tutor bypass. |
| 6. Student replay and API acceptance | 2–3 days | Real MP4 plays and seeks on target devices. Token expiry recovery and revoked access checks pass. |
| Dashboard integration and pilot | Depends on dashboard readiness | Tutor schedules and submits an edited recording in the Tutor dashboard. SUPER_ADMIN approves and publishes in the Admin dashboard. An eligible student joins the class and plays the published replay. |

Release fixtures belong in tests/development only: two tutors, two batches, two courses, two parents with different children, multiple enrollments, cancelled/upcoming/ongoing/completed classes, pending/rejected/published/replaced recordings and expired sessions. Test forged IDs, reassignment, disabled tutor, stale review, concurrent publish, wrong blob scope, missing Azure, Mongo outage, disallowed origins and legacy route attempts.

Before pilot, verify production secrets/configuration, a restore procedure for Mongo metadata and Blob references, storage retention/backup settings, orphan-upload cleanup and monitoring for authorization denials, upload failures, review backlog and playback 403/5xx. Do not delete rejected/replaced objects until reference checks and the retention policy permit it. Pilot one batch before broader rollout.

## 10. Files to implement or refactor

| Work area | Current anchors and proposed additions |
| --- | --- |
| Tutor frame | Reference the current controls in `src/app/tutor/page.tsx:102`, `:293`, `:986`, `:1025`. Integrate class scheduling and recording submission in the upcoming dashboard. |
| Student frame | `src/components/learning/LiveClassesSection.tsx:20`; `src/components/layout/AppSidebar.tsx:43`; `src/app/learning/[studentId]/page.tsx:265`; `src/components/learning/RecordingModal.tsx:13`; `src/components/learning/LessonPlayerSection.tsx:127`. |
| Auth and scope | `src/lib/auth-session.ts:91`; `src/lib/tutor-access.ts:18`; `src/lib/student-access.ts`; auth login/signup; `src/proxy.ts` admin matchers and checks. |
| Existing API foundation | `src/app/api/learning/live-classes/route.ts`; tutor batch/video/upload/completion routes; learning video/blob/local-stream routes. |
| Persistence | `backend/database/types.ts`; schools/commerce repositories; `router/db-router.ts`; `drivers/interface.ts`; `drivers/mongo-driver.ts`; add class/recording repositories and a migration. |
| Helpers | Retain `video-uploads.ts`, `video-storage.ts`, `upload-video-client.ts`; add class input/scope helpers, recording review/publication service and shared DTO schemas. |
| New API routes | Tutor class sessions, student join/play and admin review/publication routes listed above. |
| Upcoming dashboard modules | Tutor Live Classes and Cloud Upload and Recordings, plus Admin Recording Review. Connect them using the APIs above. |

Start with the dry-run migration and explicit tutor user linkage. Create one assigned class through the tutor API in staging and verify the student's Join action. Use the same contracts when the dedicated dashboards are ready.
