# ThinkOva admin backend audit | 15 December 2026

**Release decision — fix school creation retries before onboarding.** Twelve copies of the same submission created twelve schools. The next priorities are the cron log startup cost and database work per dashboard refresh.

## Test scope

Three Vitest tests passed in two suites. The load suite accepts repeated school successes, so its pass does not guarantee data integrity. This run added a database count and execution plans to the local load harness. No application code or persistent indexes changed.

- Authenticated Next.js handler calls against a disposable MongoDB 7 replica set with one CPU and 512 MiB. Schools and commerce shared a test database. The fixture inserted 1,000 rows each in 16 collections, 100 each in four dashboard collections and one ready video.
- 20 rounds of 27 simultaneous GETs. All 540 returned 200. The measured rate was 30 reads/s, including startup and round barriers. Median 115 ms, p95 1,233 ms, p99 1,522 ms. Several routes slowed together. Pool saturation and host contention remain unproven.
- Direct handlers exclude HTTP transport, frontend, middleware, Atlas latency, external payment providers and actual media delivery. Production index coverage and the deployed VM need separate verification.
- Access assertions covered anonymous dashboard 401, parent finance 403, cross-origin school mutation 403, unknown module 404 and invalid order limit 400. The integration suite covered tutor onboarding, request review and payment reconciliation.

## GET inventory

All paths start with `/api/admin`. Each row shows one first call and 19 subsequent calls in milliseconds. The last column is the slowest subsequent call.

| Path | First | Subsequent median | Subsequent max |
|---|---:|---:|---:|
| (root) | 223 | 119 | 1551 |
| dashboard | 200 | 115 | 1348 |
| overview | 276 | 117 | 1618 |
| schools | 178 | 109 | 1212 |
| tutors | 246 | 104 | 893 |
| batches | 278 | 113 | 1336 |
| assignments | 249 | 90 | 980 |
| courses | 220 | 96 | 1406 |
| tracks | 241 | 107 | 1384 |
| requests | 273 | 90 | 1110 |
| audit | 254 | 94 | 1521 |
| students | 256 | 92 | 1198 |
| enrollments | 229 | 99 | 843 |
| progress | 222 | 105 | 1492 |
| assessments | 225 | 103 | 1009 |
| orders | 234 | 105 | 1462 |
| payments | 231 | 112 | 1450 |
| refunds | 248 | 117 | 1464 |
| installments | 250 | 107 | 1520 |
| notifications | 289 | 103 | 1387 |
| classes | 281 | 123 | 1381 |
| attendance | 275 | 124 | 1311 |
| recording-events | 260 | 124 | 1107 |
| tutor-activity | 261 | 125 | 1525 |
| finance | 266 | 174 | 1736 |
| cron-logs | 9101 | 125 | 1265 |
| recordings | 290 | 125 | 1201 |

## Concurrent writes

Each group ran 12 identical requests concurrently. Times cover the whole group. All 132 responses were either success (66) or conflict (66).

| Method | Module | 200 | 409 | Group ms | Observation |
|---|---|---:|---:|---:|---|
| PATCH | requests | 1 | 11 | 193 | One review won |
| PATCH | courses | 1 | 11 | 116 | Expected price protected the change |
| PATCH | batches | 1 | 11 | 75 | Expected tutor protected the change |
| PATCH | schools | 12 | 0 | 43 | Repeated same status accepted |
| PATCH | tutors | 12 | 0 | 36 | Repeated same verification accepted |
| POST | recordings | 12 | 0 | 59 | Repeated unpublish accepted |
| PATCH | assignments | 12 | 0 | 114 | One assignment remained |
| POST | schools | 12 | 0 | 67 | **12 matching school documents persisted** |
| POST | courses | 1 | 11 | 89 | One creation succeeded |
| POST | tutors | 1 | 11 | 72 | One creation succeeded |
| POST | batches | 1 | 11 | 100 | One creation succeeded |

## Database plans and next changes

Admin access requires MongoDB transactions in `backend/admin/access.ts`. The queries in `backend/admin/queries.ts` use MongoDB filters and aggregation. No SQL execution path is involved. Local plans used default indexes unless specified.

| Probe | Keys examined | Documents examined | Result |
|---|---:|---:|---|
| Progress first page | 26 | 26 | 25 plus pagination lookahead |
| Progress offset 900 | 926 | 26 | Same page size |
| Progress by student | 1,000 | 1,000 | One match |
| Same filter with temporary {studentId:1, _id:-1} | 1 | 1 | Same match |
| Gross payment sum, all successful | 0 | 1,000 | Full input read |

1. **School creation.** In `backend/admin/actions.ts`, store an idempotency key scoped to the actor and operation with a unique constraint. Return the original result on retry. Assert one persisted school and one creation audit event.
2. **Cron logs.** The first read initialized the scheduler and registered eight jobs. Separate metrics reads from scheduler initialization. Measure fresh production-build workers before setting a latency target.
3. **Overview and finance.** Root, dashboard and overview each issue nine counts. Calling all three triggers 27 counts. Use one dashboard request and share concurrent reads. Finance issues five aggregations. Consider daily totals with reconciliation if volume warrants it. Check pool wait times before changing the default 20 connections per client.
4. **Lists.** Check Atlas indexes against actual filters before adding the candidate index. Replace skip with a cursor. Use a timestamp and unique tie-breaker when chronological order matters. The installments filter overwrites caller status with ENROLLED. Reject incompatible filters explicitly.
5. **Recordings.** The page polls every ten seconds. The API loads up to 100 full upload records before selecting five fields and reads up to 100 publications separately. Project fields in MongoDB, support pagination and pause polling in hidden tabs. Align unpublish with shared body limits, cookie origin checks and audit logging. The fixture had one video, so this cost is a code-review finding.
6. **Authentication.** Backend middleware and handlers each verify sessions, potentially repeating session and user lookups. Trace requests through the deployed proxy before optimizing. Preserve role enforcement and revocation checks.
7. **Dashboard coverage.** The only dedicated admin page found was `frontend/src/app/admin/recordings/page.tsx`. Verify the remaining modules through their own pages once connected. Include a batch reassignment test for already scheduled classes because the batch update only writes the new tutor to the batch.

