# Admin backend rollout | 15 December 2026

## Before deployment

**Checkout prerequisite.** Verify at least one real ACTIVE school, a RUNNING or UPCOMING batch for the intended grade, and an ACTIVE batch–course assignment. Checkout rejects legacy generated Partner School placeholders. It no longer creates schools or batches. The school code must match the stored uppercase UID. Review legacy records and code casing before enabling this checkout. No automatic conversion of historical leads or placeholders is performed.

## School registration

All collections below belong to the schools database. Admin routes require SUPER_ADMIN.

| Request | Storage and result |
|---|---|
| POST /api/school-pack | Saves a PENDING callback in school_leads. The school_registrations ledger binds the normalized contact and school details and optional Idempotency-Key. |
| GET /api/admin/school-leads?status=PENDING | Lists the callback details for review. |
| POST /api/admin/schools | Include the optional leadId and matching official name and city to link the callback in the school creation transaction. An unmatched lead rolls back the creation. |
| PATCH /api/admin/schools | Activate a verified school by id. Supply its schoolUid to the family. |
| GET /api/admin/school-code-reviews | Lists unrecognized checkout codes from school_code_reviews. Each normalized code gets one review row. |

Callbacks do not create official school profiles. Identical callback submissions reuse the lead ID and skip successful deliveries. A failed save returns 503. Delivery happens after commit. A repeated submission retries only channels marked FAILED, with at most three attempts per channel. Timeouts and lost acknowledgements require manual reconciliation. Inspect delivery and attempts on the admin lead list before resending. The CRM webhook receives the lead ID as its Idempotency-Key. The callback fingerprint currently has no automatic expiration. A changed callback under the same explicit key returns 409.

## Index rollout

Run these commands from the repository root with the intended backend environment. The first command checks the database names and lists the planned indexes. The second creates missing indexes. Neither command migrates classes, changes accounts or deletes records.

```powershell
node scripts/provision-class-scheduling.mjs --admin-indexes-only
node scripts/provision-class-scheduling.mjs --admin-indexes-only --apply
```

Review any existing conflicting indexes before proceeding. The targets include student progress, batch transfers, Azure recording lists, school UID and internal ID, school identity, and both review queues. The queue indexes use status and descending _id to match the existing cursor sort. MongoDB transactions require a replica set. The schools connection also needs access to the tutor dashboard database and the new school_registrations collection. Its built-in unique _id index enforces registration bindings.

## Client contracts

- POST /api/admin/schools accepts Idempotency-Key or registrationKey. Send the same key for each retry. Use 1–100 letters, digits, underscores or hyphens. Both values must match if supplied together. A successful retry returns the original id and schoolUid. A changed submission under the same key returns 409.
- The fallback school identity combines normalized official name, city, state and board. Confirm that branches in the same city have distinct official names. Existing schools are checked before insertion. Existing duplicate records are left intact for manual review.
- POST /api/cron with the existing server credential and JSON `{"jobId":"job.recording_delivery"}` selects a single job. Only use this for intentional delivery. Explicit runAll and the legacy scheduled GET run mode without a job ID still select all jobs. Admin cron logs read process-local metrics without registering jobs.
- For paginated resource lists, send nextCursor as the URL-encoded cursor parameter with the original filters. Stop at null. Offset remains available to older clients. Do not combine a cursor with a nonzero offset.
- Overview and finance snapshots are process-local and expire after three seconds. Finance refreshes changed collections after local driver writes. Direct MongoDB writes and changes from other processes rely on expiry. The first cold finance read still aggregates four collections. Financial mutations must use authoritative records.
- Reassignment updates future scheduled sessions in the same transaction as the batch. It preserves meeting URLs and increments class revisions. Confirm that the replacement tutor can host the existing meeting. An ongoing class blocks the transfer, and historical records retain their tutor.

## Verification

### School UID benchmark, 15 December 2026

Run from PowerShell with Docker running.

```powershell
$env:THINKOVA_STRESS='1'
.\scripts\test-recording-backend.ps1 -RegistryOnly
```

Each measurement uses the schools repository against disposable MongoDB with 100 warmup calls followed by ten rounds of 100 concurrent calls. Each dataset has 900 timed hits and 100 timed misses. This is a burst benchmark. Separate HTTP requests arriving over time may form smaller groups. No production data or provider traffic was used.

| Schools | Indexed lookup mode | Calls/s | Median ms | P95 ms | P99 ms |
|---:|---|---:|---:|---:|---:|
| 10,000 | Individual 1 | 1,703 | 33.9 | 75.4 | 105.0 |
| 10,000 | Individual 2 | 149 | 97.7 | 994.5 | 2,574.2 |
| 10,000 | Grouped 1 | 5,201 | 14.6 | 21.8 | 23.7 |
| 10,000 | Grouped 2 | 4,841 | 13.0 | 31.1 | 44.6 |
| 100,000 | Individual 1 | 1,648 | 34.2 | 69.8 | 79.2 |
| 100,000 | Individual 2 | 987 | 50.3 | 184.4 | 217.7 |
| 100,000 | Grouped 1 | 6,055 | 12.7 | 21.5 | 23.5 |
| 100,000 | Grouped 2 | 5,477 | 13.5 | 22.2 | 26.6 |

Both grouped runs met the 30/100/200 ms median/P95/P99 targets. Each measured burst set used 20 MongoDB reads for 1,000 calls. The driver groups at most 50 simultaneous lookups and bypasses grouping inside transactions. It retains no school status after a read. Single-code execution plans examined one key and one document per hit and zero per miss. A separate 50-code plan examined 50 documents without a collection scan. The unindexed 10,000-school control examined all 10,000 documents.

Admin clients can search by `GET /api/admin/schools?schoolUid=TH-1234ABCD`. Tutor batches use the internal school ID. Verify both indexes on the deployment database. Run the VM test through the proxy before setting a production latency expectation.

### Earlier dashboard benchmark

Local disposable MongoDB 7, one CPU and 512 MiB. Each run issued 540 handler reads at concurrency 27 plus 132 write attempts. The final run also checked rollback of a blocked reassignment. These numbers include cold calls and exclude HTTP transport and Atlas.

| Metric | Baseline | First rerun | Final rerun |
|---|---:|---:|---:|
| Reads/s | 30 | 147 | 153 |
| Median ms | 115 | 132 | 134 |
| P95 ms | 1233 | 302 | 235 |
| P99 ms | 1522 | 353 | 278 |
| First cron log read ms | 9101 | 340 | 272 |
| Schools after 12 identical submissions | 12 | 1 | 1 |

The single-student query examined one document in the indexed fixture. The two reruns passed eight backend tests each, with the live Azure suite skipped. A separate run passed 17 middleware, authentication and job selection tests. TypeScript passed across the workspace. Job execution was mocked for the selection test. No external delivery was requested.

After deployment, check index usage, median and tail latency through the actual VM proxy, verify the active browser refresh behavior, and confirm scheduler visibility if the worker runs in a separate process.
## Registration and checkout verification, 16 December 2026

Deploy the backend before the frontend. Clients now expect a confirmed result on POST /api/school-pack and POST /api/cashfree/order. POST /api/admin/schools uses the same response fields. Existing identifiers and payment fields remain at the top level.

| Outcome | Contract |
|---|---|
| Saved | HTTP 200 with ok and success true, status success, code OK and the route's identifier. A callback can include emailNotice if delivery is uncertain. |
| Rejected | ok and success false, status error, code, error, message and issues. Invalid keys use 400, conflicts 409 and invalid form fields 422. |
| Storage interrupted | Callback returns 503. Retry with the same input and key after recovery. |
| Grade required | Send a numeric integer from 1 to 12. The course and the active batch assignment must admit it. Omitted grades and numeric strings are rejected. |

The local disposable replica test closed the application's TCP connections, blocked new ones, then restored connectivity. The same driver recovered. No notification was attempted during the outage. Two submissions after recovery persisted one lead and triggered one mocked email. A separate location conflict rolled back the school, audit entry and school registration binding.

Seven tests passed in the registry run. The 100,000-school benchmark measured p95 of 10.34 ms across 1,000 lookups at concurrency 100. Eleven isolated regression suites passed 132 tests. TypeScript passed. The tests cover shared client parsing and route handlers. Physical devices, production Atlas failover, live payments and external message delivery were outside this run.
