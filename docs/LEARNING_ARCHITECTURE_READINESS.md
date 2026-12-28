# ThinkOva learning architecture and readiness review

Baseline: commit `719e66b` plus the current local learning and reliability changes. The dedicated PostgreSQL configuration is local development infrastructure. Production provider checks require separate deployment verification.

## Implemented learning domain

MongoDB Commerce owns identities and enrolments. MongoDB Schools owns courses, cohort assignments and tutors. PostgreSQL owns the game state, verified learning results and rewards. Azure remains the media store. The learning runtime has a separate connection pool and permission-limited database role.

```mermaid
flowchart LR
    L[Learner] --> API[Learning API]
    T[Tutor] --> API
    A[Admin] --> API
    API --> M[(MongoDB identity and enrolment)]
    API --> PG[(PostgreSQL learning)]
    PG --> V[Versioned definitions and checkpoints]
    PG --> R[XP and badge ledgers]
    PG --> O[Transactional outbox]
    O --> W[Optional projection worker]
    W --> MP[(MongoDB learning read model)]
    PG --> BK[Local scheduled backup]
```

| Domain | Implemented | Remaining |
|---|---|---|
| Course configuration | Versioned course, module JSONB and activity-definition view, badge definitions | Authoring/publishing UI, immutable release workflow for subsequent versions, answer-key separation |
| Execution | Enrolment-linked identity, unique attempts, revision checks, intermediate checkpoints, five game-specific validators, audit history | Detailed interaction/hint telemetry, multiple graded attempts per module, additional simulation/coding runtimes |
| Rewards | Transactional base XP and separate completion badge, one award per attempt | First-answer bonuses, credit spending/adjustment rules, badge revocation workflow |
| Integration | Admin, Tutor and Learner progress reads, outbox plus idempotent MongoDB learning projection, health API | Course/batch aggregates, compatibility mapping for certification, production projection rollout |
| Artifacts | Task-submission schema with artifact key and digest | Actual task artifact upload/review integration through Azure |
| Recovery | Password-protected local PostgreSQL, restricted role, scheduled logical backups and restore checks for scope, history, rewards and outbox | Encrypted remote backups, WAL archive/PITR, retention, measured end-to-end recovery and MongoDB reconciliation |

The shared default manages `w1-m1`. The dedicated local backend configuration enables all published AI for Young Creators modules. Browser-local historical XP remains labelled local. The optional MongoDB projection writes to the dedicated `learning_progress_projections` collection.

## Deployment topology

Keep one HTTPS entry point for the three dashboards. It routes to the frontend, which forwards `/api/*` to the backend at `BACKEND_ORIGIN`. The backend serves every role and hosts the optional projection worker. This flow can run with one frontend process and one backend process on the existing host. Add backend replicas behind the entry point only if load and availability measurements justify them.

| Store | Application data | Deployment boundary |
| --- | --- | --- |
| MongoDB | Commerce accounts and enrolments, Schools courses and batches, tutor dashboard namespace | The configured Commerce and Schools connections resolve to the same MongoDB host set with different database names. The tutor dashboard reuses the Schools client. Confirm the production runtime points at the intended namespaces. |
| Neon PostgreSQL | Module definitions, attempts, checkpoint history, XP, badges and the outbox | One learning database. These tables share the same transaction and connection pool. The worker projects progress into a collection in MongoDB Commerce. |
| Redis, when configured | Admin verification and short-lived coordination | The Learn & Play checkpoint path uses MongoDB for eligibility and PostgreSQL for durable writes. |

Budget database connections by backend process. The default PostgreSQL pool is five connections per process. MongoDB has a pool per configured driver and server. Measure connection use and checkpoint latency before adding processes or increasing pool sizes.

| Backend boundary | Owner and verification gate |
|---|---|
| Identity and enrolment | The [database router](../backend/database/router/db-router.ts) keeps Commerce and Schools separate. The [learning API](../backend/app/api/learning/games/route.ts) resolves role and enrolment before the PostgreSQL transaction. Cross-database recovery must validate those references against restored MongoDB. |
| Commerce and settlement | The [Cashfree webhook](../backend/app/api/cashfree/webhook/route.ts) and [payment reconciliation job](../backend/jobs/payment-reconciliation.ts) handle application payment state. Cashfree’s merchant report and the receiving bank establish settlement. |
| Classes and recordings | [Class completion](../backend/lib/class-completion.ts) and the [video storage service](../backend/lib/video-storage.ts) own class state and recording storage. The [playback service](../backend/lib/video-cdn.ts) builds authorized URLs. Verify the external meeting lifecycle and deployed media edge independently. |
| Notifications | The [class reminder job](../backend/jobs/class-reminder-job.ts) dispatches eligible notices. Verify actual provider delivery and retry behavior with controlled recipients before relying on scheduled notices. |

## Relational integrity and recovery

An enrolment ID identifies the MongoDB enrolment and is linked to the student and course in PostgreSQL. Each attempt belongs to one enrolment and one published module version. Each attempt has many checkpoint revisions, at most one XP award and one completion badge for this rollout. An outbox event references its exact checkpoint revision, and a badge award references its definition. The normal progress query joins the published definition and reads optional reward rows so learners can see in-progress modules.

The write transaction locks the attempt, checks the expected revision, validates the checkpoint and writes its history. Completion adds XP, the badge and the outbox record before commit. The MongoDB projection is asynchronous. Its receipt records prior delivery and needs independent reconciliation after a MongoDB restore.

| Recovery state | Action |
|---|---|
| Valid in-progress attempt | Resume at the saved checkpoint. |
| Complete, projection pending | Verify enrolment against MongoDB and retry the outbox. |
| Complete, projection acknowledged | Check the restored MongoDB copy and rebuild the projection if needed. |
| Missing or conflicting scope, history, reward or completion event | Quarantine the attempt and recover from verified backup or audited repair. |

The local drill measures the logical restore only. Production recovery needs a second-site restore with an agreed recovery point and recovery time, and validation of both databases before reopening writes.

## Verification evidence

- Dedicated learning database on loopback port 55440, empty at provisioning, schema versions 1 through 3, separate restricted runtime role. An isolated `thinkova_learning_browser` database and disposable MongoDB replica set supplied synthetic identities only.
- Chrome verified learner checkpoint persistence after a reload, all steps of the Rule or AI module, 50 XP and one completion badge, and Tutor and Admin views showing the same completion. Another parent received 404. PostgreSQL contained exactly one completion, one XP award, one badge and five checkpoint events for the browser learner.
- The follow-up isolated Chrome check completed Rule or AI through the UI and submitted the remaining 39 modules through the browser's authenticated learning API. Learner, Tutor and Admin each rendered all 40 completions, 2,000 XP and 40 badges for the same synthetic learner. The cross-parent request returned 404.
- PostgreSQL API tests verified invalid step and quiz rejection, duplicate concurrent completion safety, role scope, independent attempts and rewards across every published roadmap module, and zero integrity violations for the completed fixture. An earlier isolated MongoDB projection test verified replay-safe acknowledgement and matching progress.
- The local drill verified the dump checksum and restored eight synthetic completed attempts in 8.04 seconds. It found zero violations across scope, history, rewards and completion-event checks. All eight completion events had prior MongoDB projection receipts. A rolled-back test on the restored copy removed one XP award and confirmed that the reward check detected it independently.
- The paired isolated drill restored 99 PostgreSQL attempts and separate MongoDB Commerce and Schools namespaces. PostgreSQL reported zero integrity violations. The recovery test matched the browser learner’s enrolment and batch and all 40 completed projections, then replayed a deliberately removed projection without duplicating XP or badge entries. The paired backup and restore stage took 37.35 seconds. Restore and verification took 52.84 seconds from the PostgreSQL restore start.
- The local recording stress suite passed 11 tests. Eight synthetic 1080p clips completed encoding after three queue-full requests were retried. The simulated edge returned the expected content for 500 concurrent-batch seeks in 718 ms of aggregate local test time. This measures the in-process simulation. The configured Azure storage credentials were present, and the separate CDN edge endpoint was blank.
- The production Cashfree settlement report returned one successful payment with a settlement ID, a date, positive net settlement and a UTR for the 24 Nov–24 Dec 2026 window. The read-only order and payment API responses matched both IDs and confirmed `PAID` and `SUCCESS`. The receiving bank credit still needs a matching statement entry.

Cashfree order and payment lookups establish provider payment state. Compare the order and payment IDs with Cashfree's settlement reconciliation report, then match the settlement UTR to the receiving bank credit. The [Cashfree settlement guide](https://www.cashfree.com/docs/help/payments/settlements/settlements) documents those records.

## Estimated production readiness

These scores use the same ten equally weighted subsystems as the preceding 71% audit. They reflect repository evidence, isolated tests and the previously checked production settlement record.

| Subsystem | Prior | Revised | Evidence and remaining gates |
|---|---:|---:|---|
| Authentication and role-based access | 78% | 78% | POST fallback for Admin login and browser role isolation; native pre-hydration regression test and full production sign-in/OTP remain |
| MongoDB data architecture | 80% | 80% | Paired restore and verified revision-aware projection; certification mapping and production recovery reconciliation remain |
| Payments and subscriptions | 72% | 82% | Both refund paths require the configured owner. Completed full refunds recompute paid access transactionally. Existing historical refunds still need an operational review, and production refund and bank-credit verification remain |
| Learner, Tutor and Admin dashboards | 80% | 80% | Browser verified learning progress in all three portals; full analytics and reporting remain |
| Live classes | 60% | 71% | Managed Google Meet requests public-entry restriction and conference termination before completing the class. Isolated tests cover closure failure, join denial and retry. Real participant ejection and copied URL behavior still require a live organizer test |
| Recording and video delivery | 70% | 70% | Isolated upload, format and fast-start checks plus local concurrency testing. Actual CDN edge throughput and learner playback remain |
| Gaming and interactive learning | 76% | 76% | PostgreSQL checkpoint resume, atomic rewards, all published roadmap modules exercised via API and verified across three portals in isolated Chrome. Shared rollout, answer-key separation and advanced learning rules remain |
| Notifications and automations | 55% | 75% | Durable per-channel delivery claims, provider-aware backoff and isolated duplicate prevention across scheduled jobs. Live Graph and OpenWA delivery and review of ambiguous historical sends remain |
| Testing and deployment | 69% | 72% | Isolated refund rollback and class regression coverage alongside prior browser and database verification. Repeatable browser CI, deployment and load targets remain |
| Monitoring, backup and recovery | 70% | 70% | Health endpoint, local backup task and paired restore. External monitoring, WAL/PITR and off-machine backup remain |

The equal-weight estimate is **75.4%**, up from 73.4%. The notification follow-up accounts for this increase. Live Azure CDN testing is deferred. Google Meet provider verification stays open pending a Workspace test organizer.

The refund and class follow-up passed 36 tests across seven targeted suites, using the disposable MongoDB replica set and mocked providers. A completed full subscription refund removes the refunded period from the calculation, preserves remaining paid periods and updates subscription course access in the same transaction. Partial refunds preserve subscription coverage. An explicit course removal still applies to that enrolment. The End class check tested fresh ThinkOva requests. Provider termination and previously copied meeting URLs remain separate release checks.

The managed Google Meet follow-up passed 37 tests across seven targeted suites, and TypeScript checking passed. In the isolated MongoDB test, the simulated provider kept public entry closed through a termination failure and accepted termination on retry. The organizer OAuth credentials were unavailable for a live test. [Managed Meet runbook](MEET_CLASSES_IMPLEMENTATION_PLAN.md)

Graph and OpenWA provider rejection retries honor `Retry-After`. Enrollment, refund, weekly evaluation, installment, payment and cart alerts record each delivery independently. The class-reminder scheduler and manual route share a durable delivery key, and a five-minute job retries due reminders for today's eligible classes. Simulated messages leave the delivery outstanding. Lost acknowledgements and older claims without a safe retry marker require review. All 52 targeted tests passed with mocked providers and loopback MongoDB. Graph API acceptance and OpenWA message IDs establish provider acknowledgement. Receipt by the intended inbox or device still requires a controlled live check.

The OpenWA follow-up sends a stable provider idempotency key for each scheduled WhatsApp delivery, reports unknown or unauthorized session responses as disconnected, and keeps diagnostics GET requests read-only. The configured public gateway health route returned HTTP 200 without credentials. Its remote HTTP URL was used for the public probe only. Authenticated session health and device receipt remain unverified. OpenWA's documented idempotency support depends on the installed gateway version. [OpenWA sending guide](https://docs.open-wa.org/guides/sending-messages)
