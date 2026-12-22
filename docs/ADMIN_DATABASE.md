# ThinkOva admin database

## Ownership and cutover

The schools MongoDB client opens thinkova_admin on the same cluster. Its database user needs read and write access there. The tutor signup transaction uses the commerce client for the schools profile and workflow entry, so grant that client the same admin collection access. Keep credentials in backend/.env. Do not use the MongoDB admin system database.

Run from the repository root before switching application traffic. Pause older request writers during cutover. The first command reports missing indexes. The second adds indexes, verifies the resulting keys and imports existing requests and historical audit metadata by id without overwriting newer decisions. Repeat the dry run to verify. No source records are deleted.

```powershell
node scripts/provision-class-scheduling.mjs --admin-indexes-only
node scripts/provision-class-scheduling.mjs --admin-indexes-only --apply
node scripts/provision-class-scheduling.mjs --admin-indexes-only
```

The Atlas run on 16 December 2026 verified 35 index targets, including two existing indexes. One audit entry and no legacy tutor requests existed during migration. Run the import again at deployment if older instances have accepted writes since then. Before reverting application versions, reconcile any new decisions and requests into the legacy queue while writers are paused.

| Database | Authoritative records |
| --- | --- |
| thinkova_admin | admin_requests for course and leave proposals, workflow_events for indexed decision and activity history |
| thinkova_schools | School registry, tutor profiles, courses, assignments, batches, video uploads and original audit events |
| thinkova_commerce | Accounts, students, enrollments, assessments, progress, orders, payments, refunds, questions and notification ledger |
| thinkova_tutor_dashboard | Class sessions, attendance, recording events, activity and publication metadata |

The default dashboard database for `thinkova_schools` is `thinkova_tutor_dashboard`. Other schools database names use `<schools database>_tutor_dashboard` by default. Set `TUTOR_DASHBOARD_DATABASE_NAME` to the existing dashboard database before switching a deployment that already stores records under a different name. Use a unique name and grant the schools MongoDB user access to it for each environment. Integration tests derive their dashboard database from their schools fixture and ignore the override.

## API checks

All admin endpoints require a SUPER_ADMIN session. Use the existing tutor requests endpoint with a linked tutor login to submit or list that tutor's own requests. Never give students database credentials.

- GET /api/admin/requests?status=PENDING lists pending proposals. PATCH /api/admin/requests accepts the existing decision contract. A repeated decision returns 409. The decision, resulting course write and workflow log share a transaction.
- GET /api/admin/workflows?targetId=ID returns indexed activity. Filter by action or actorUserId. The original /api/admin/audit stays available.
- GET /api/admin/enrollment-overview?enrollmentId=ID resolves IDs server-side from the enrollment. Missing links return null or empty lists so an unpaid enrollment remains visible. Orders, refunds, assessments and published recordings are limited to 50 each, payments and attendance to 100, classes and workflow events to 25. This is a bounded operational view, not an accounting export. Related reads can reflect concurrent changes.
- GET /api/admin/finance uses commerce aggregates. GET /api/admin/recordings uses schools uploads and tutor publications. This migration does not change payment authorization, video approval rules or student playback permissions.

## Execution plans

The Atlas progress lookup selected studentId ascending and _id descending, with one result and one document examined. The school identity lookup used the four-field index with English strength-2 collation. The tutor verification queue used status and _id. Empty collections validated plan selection only. The class feed used an ordered merge for scheduled and ongoing classes. Recheck executionStats with representative cohorts after rollout.

## Enrollment overview performance check, 16 December 2026

GET /api/admin/enrollment-overview still requires a super-admin. Each caller supplies only the enrollment ID. Commerce resolves the enrollment and six related collections in one bounded aggregation. The schools batch aggregation resolves school and tutor. Independent reads fetch course, replay, session and attendance data concurrently. Admin workflow history waits for the batch relationships. This cuts the fully linked case from 15 data commands to 7, excluding authentication and cursor continuations. Reads across databases do not constitute a single point-in-time snapshot.

Overlapping reads share work only while a request is in flight. Account verification is shared only for overlapping admin GETs signed with the same token. Writes revalidate independently. Neither a failed nor a successful read is retained after settlement.

Three additional Atlas indexes cover class_sessions (batchId, courseId, startsAt descending), users (id) and sessions (id). The provisioning script now checks 38 targets. Atlas executionStats showed no collection scans across the eight lookup stages. The class history query no longer needed a blocking sort. The two missing-ID authorization probes switched from collection scans to index scans.

### Disposable MongoDB 7 test

Run the following in PowerShell with Docker available. The stress suite refuses external MongoDB targets. It measures route handlers on synthetic data, excluding network and browser latency.

```powershell
$env:THINKOVA_STRESS = '1'
.\scripts\test-recording-backend.ps1
```

| Workload | Requests | Baseline p95 / max, ms | Final p95 / max, ms |
| --- | ---: | ---: | ---: |
| Overview in 31-way mixed run | 20 of 620 | 143 / 177 | 549 / 718 |
| Fully linked, distinct enrollments | 120 | 2,263 / 2,283 | 960 / 1,165 |
| Fully linked, repeated enrollment | 120 | 1,977 / 2,053 | 445 / 455 |

The original historical 1,550 ms maximum was not consistently reproducible. The fresh mixed baseline was faster than the final mixed run. An intermediate run peaked at 2,598 ms in the mixed workload before the authentication changes. The final mixed workload used the new indexes, and the fixture now installs the join indexes before the mixed test. The final 620 reads across all modules ran at 92 requests/s with overall p95 of 406 ms. The fully linked workloads use 12 concurrent requests, 10 rounds, 10,000 progress rows and checks for correct enrollment-specific relationships. The tests share a local Mongo client for schools and commerce. Treat these as local observations, not a production latency guarantee.
