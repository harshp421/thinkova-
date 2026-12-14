# ThinkOva admin backend

Use the existing signed-in SUPER_ADMIN session through the frontend /api proxy. For cookie writes, set DASHBOARD_ORIGIN to the exact browser origin on the backend. Send JSON. The new endpoints require the Schools and Commerce MongoDB drivers and a replica set for transactions. The tutor dashboard database shares the Schools cluster. No separate admin copy of enrollment or payment data is needed.

## Dashboard reads

GET /api/admin, /api/admin/dashboard and /api/admin/overview return totals. GET /api/admin/finance returns INR amounts in paise, counted payments including refunded payments, completed refunds, net collections, pending refunds, active installment balances and unexpired unpaid orders. Missing amounts are counted separately.

GET /api/admin/{module} lists items with nextOffset. Pass limit (1–100, default 25), offset, or exact ID and status filters where available. For example, GET /api/admin/progress?studentId=stu_01 and GET /api/admin/requests?kind=LEAVE&status=PENDING.

| Modules | Purpose |
| --- | --- |
| schools, tutors, batches, assignments, courses, tracks | Partner schools, instructor profiles, timetable, course allocation and pricing |
| students, enrollments, progress, assessments | Match studentId, courseId and enrollmentId across records |
| classes, attendance, recording-events, tutor-activity | Meeting schedules, link opens, marked attendance, capture delivery and daily activity |
| orders, payments, refunds, installments | Order, gateway and refund reconciliation, unpaid second installments |
| requests, audit, notifications | Decision queue, admin and class actions, email and WhatsApp delivery status |
| cron-logs | Scheduler health and recent runs on this process, plus persistent delivery records |

## Changes

POST creates records. PATCH updates them. New school-domain mutations and their audit events commit together. Use the id returned by a successful creation. Invalid input returns 400, stale decisions or prices return 409, and unavailable MongoDB returns 503.

| Route below /api/admin | Body fields |
| --- | --- |
| POST schools | officialName, city, state, board (CBSE, ICSE, STATE or IB), labCapacity. Optional partnerCommissionPct and coordinatorName, coordinatorPhone, coordinatorEmail. Returns schoolUid. |
| PATCH schools | id, status (ACTIVE, PENDING or ARCHIVED) |
| POST tutors | userId of an existing TUTOR login, fullName, phone. Links a matching unlinked email or creates an inactive profile. |
| PATCH tutors | id, backgroundVerified (boolean), status (ACTIVE or INACTIVE) |
| POST batches | schoolId, tutorId, batchCode, gradeLevels, dayOfWeek, startTime, endTime, maxCapacity, startDate, level5Date, demoDayDate. Use HH:mm and YYYY-MM-DD. |
| PATCH batches | id, expectedTutorId, tutorId. Review and reschedule existing sessions when changing instructors. |
| PATCH assignments | batchId, courseId, status (ACTIVE or INACTIVE) |
| POST courses | id (lowercase slug), title, trackId, summary, whatTheyBuild, minGrade, maxGrade, weeks, price in whole rupees |
| PATCH courses | id, expectedPrice, price. Uses the checkout installment formula. |
| PATCH requests | id, status (APPROVED or REJECTED), decisionNote. Course approval creates the catalog entry atomically. Leave approval records the decision. Coordinate class coverage separately. |

Active tutors use GET /api/tutor/requests for their own requests and POST to submit either {"kind":"LEAVE","startDate":"2027-01-02","endDate":"2027-01-03","reason":"Travel"} or a COURSE kind with a course object matching POST courses. The backend resolves the tutor identity.

## Existing action routes

Use POST /api/cashfree/refund for an authorized refund decision with orderId, reason and policy-specific fields. This invokes the configured gateway. Review existing refunds before retrying an uncertain gateway result. GET /api/admin/recordings returns publication notifications and recordings. POST with action unpublish and id removes a replay. Use /api/tutor/class-sessions and its class-specific routes for scheduling, attendance and capture under the existing SUPER_ADMIN permissions.

Run scripts/test-recording-backend.ps1 with Docker to exercise the workflows against a disposable local replica set.
