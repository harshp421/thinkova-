# Portfolio integration

## Tutor navigation and verification

The tutor workspace uses `/tutor#review-portfolio` and `/tutor#review-portfolio/reviewed` for the queues. The `details`, `viewer`, `evaluate`, `sent` and `history` paths use the submission ID in the hash query. The viewer also requires a file ID. Reloading restores the screen and any saved draft. Unsaved edits stay in memory while switching between submissions in the module.

Student submissions can include an optional walkthroughTitle and a multiline changes field. The history panel uses the student note when changes are absent and compares attachment names between versions. PDF.js reads the authenticated file response locally for page counts, thumbnails and zoom.

The portfolio test renders all eight reference states from API responses using React server rendering. Browser interactions and PDF rendering require a separate browser check.

## Read-only MongoDB audit

Both configured databases responded to ping. The commerce database had one build submission, two student records and four enrollments. The schools database had eight batches, two batch-course assignments and twelve courses. These counts describe the audit snapshot.

The existing submission matched a student by string ID. The task definition referenced ai-study-helper, while that student's only enrolled course used another ID. Its batch, active course assignment and tutor existed. The submission lacked batchId, courseId, termId and version. It remains accessible to its owner in the build task when there is no scoped work. Confirm the intended enrollment and reattach the original file when resubmitting. The original document only stored file metadata. No live documents or indexes were changed during this check.

## Join keys and access

- The student build task uses GET and POST /api/learning/build-task with studentId, taskId and termId. Student access follows the parent account. The server resolves termId from enrollments.id and checks studentId and ENROLLED status.
- Each term represents one course enrollment. The server derives batchId from cohortBatchId and courseId from the enrollment. It checks batches.id, the active batch_course_assignments pair and courses.id. The course selector allows the student to choose among eligible enrollments.
- GET /api/tutor/portfolios checks the active tutor profile by userId and batches.tutorId. For a super admin the initial response lists batches. Supply batchId for the roster and all submitted versions, then studentId and termId for one registered student's term. File requests add taskId, version and file ID. The admin view is read-only.
- POST /api/tutor/portfolios saves a private tutor draft or publishes three scores and feedback on one submitted version. The student API omits draft reviews. Version zero holds a student draft. Positive versions preserve each submission and its review.

## MongoDB indexes

The original build_submissions collection had only _id. The first portfolio collection access ensures these indexes using the application database account. That account needs createIndex privileges for initial setup.

| Index | Ordered fields |
| --- | --- |
| portfolio_versions | batchId +1, studentId +1, termId +1, taskId +1, version -1, unique for string termId |
| portfolio_batch_queue | batchId +1, status +1, submittedAt -1 |
| portfolio_student_task | studentId +1, taskId +1, termId +1, version -1 |

Existing indexes include students.id, enrollments.studentId, enrollments.id, the enrollment compound key (cohortBatchId, courseId, status, studentId), batches.id, courses.id and the assignment pair (batchId, courseId).

Run `./scripts/test-recording-backend.ps1 -PortfolioOnly` with Docker to check the API handlers and the indexed version query against disposable MongoDB databases. The test uses explain on the version lookup. It does not benchmark live traffic.
