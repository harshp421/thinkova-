# Admin and tutor route checks

15 December 2026 · Local handler tests and disposable MongoDB replica set

| Flow | Routes | Result |
| --- | --- | --- |
| School registration and checkout | POST /api/school-pack, POST /api/cashfree/order | Concurrent retries deduplicated. Checkout cannot create a school. Checkout reads the selected active course and fee from storage. |
| Assignment | /api/admin/[module], GET /api/tutor/batches | Empty accounts have no sample roster. Admin-created assignments connect the tutor to the real roster. Generated schools are excluded. |
| Tutor requests | /api/tutor/requests, /api/admin/[module] | Tutor submissions reach admin review. Duplicate decisions are guarded. |
| Assessment | POST /api/tutor/assessments, /api/admin/[module] | Missing assessment inputs are rejected. A recorded assessment is visible to the admin. |
| Questions | GET and POST /api/learning/tutor-question | The assigned tutor can answer a student's question. An unrelated tutor is denied. The student can retrieve the saved reply. |
| Assignment removal | /api/tutor/batches, /api/learning/tutor-question | Removed course access no longer exposes its roster, assessments or questions. |
| Videos | /api/tutor/videos, /api/learning/videos | Local storage mocks exercised upload verification and authorized playback. No live Azure transfer was performed. |

## Evidence

- 108 regression tests passed across 10 suites. TypeScript passed with incremental compilation disabled.
- 9 backend tests passed, including the admin and recording load tests. The live Azure review test was skipped.
- Admin load reached 73 requests per second with p95 of 630 ms. Finance was slowest at 4.63 seconds. These figures describe a local run.
- Recording intake handled 240 requests with 12 concurrent clients and retained 120 distinct events. Intake p95 was 1,572 ms.

## Deployment checks

1. Review the index plan with `node scripts/provision-class-scheduling.mjs --admin-indexes-only`. Apply the reviewed plan using `--apply` during deployment. Include the tutor question indexes.
2. Reconcile the generated school with its real school identity before migrating its batch and three enrollments. The read-only registry check found no batch linked to a verified active school. Preserve historical records.
3. Confirm an active school, batch, tutor login and course assignment in the target database. Repeat the student, tutor and admin flows in separate browser sessions. Verify a live Azure upload and playback before release.
