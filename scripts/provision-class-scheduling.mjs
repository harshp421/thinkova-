import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import { MongoClient } from "mongodb";
import { authIndexes, registrationIndexes, commerceIdentityIndexes } from "./registration-indexes.mjs";

const { values } = parseArgs({
  options: {
    apply: { type: "boolean" },
    "registration-indexes-only": { type: "boolean" },
    "auth-indexes-only": { type: "boolean" },
    "admin-indexes-only": { type: "boolean" },
    "commerce-indexes-only": { type: "boolean" },
    "dashboard-only": { type: "boolean" },
    "feedback-indexes-only": { type: "boolean" },
    "recording-indexes-only": { type: "boolean" },
    "migrate-dashboard-records": { type: "boolean" },
    "tutor-id": { type: "string" },
    "batch-id": { type: "string" },
    "course-id": { type: "string" },
  },
});
nextEnv.loadEnvConfig(fileURLToPath(new URL("../backend", import.meta.url)));

const schoolsUri = process.env.SCHOOLS_DATABASE_URL?.trim();
const commerceUri = process.env.STUDENTS_COMMERCE_DATABASE_URL?.trim();
const schemas = {
  class_sessions: {
    required: ["id", "batchId", "courseId", "tutorId", "title", "startsAt", "endsAt", "timezone", "meetingUrl", "status", "revision"],
    properties: {
      startsAt: { bsonType: "date" },
      endsAt: { bsonType: "date" },
      status: { enum: ["SCHEDULED", "ONGOING", "COMPLETED", "CANCELLED"] },
      revision: { bsonType: "int", minimum: 1 },
    },
  },
  batch_course_assignments: {
    required: ["id", "batchId", "courseId", "status"],
    properties: { status: { enum: ["ACTIVE", "INACTIVE", "DRAFT"] } },
  },
  audit_events: {
    required: ["id", "action", "actorUserId", "targetId", "occurredAt"],
    properties: { occurredAt: { bsonType: "date" } },
  },
  class_recording_events: {
    required: ["eventId", "classId", "actorUserId", "kind", "mimeType", "sizeBytes", "durationSeconds", "createdAt"],
    properties: {
      kind: { enum: ["recording.completed"] },
      mimeType: { enum: ["video/mp4", "video/webm"] },
      createdAt: { bsonType: "date" },
    },
  },
};
const indexes = [
  ["tutors", { userId: 1 }, { name: "tutor_linked_user", unique: true, partialFilterExpression: { userId: { $type: "string" } } }],
  ["batch_course_assignments", { batchId: 1, courseId: 1 }, { name: "class_assignment_scope", unique: true }],
  ["class_sessions", { batchId: 1, courseId: 1, tutorId: 1, startsAt: -1, _id: -1 }, { name: "classes_by_assignment" }],
  ["class_sessions", { tutorId: 1, startsAt: -1 }, { name: "classes_by_tutor" }],
  ["class_sessions", { status: 1, endsAt: 1 }, { name: "classes_by_status_and_end" }],
  ["audit_events", { targetId: 1, occurredAt: -1 }, { name: "audit_by_target" }],
  ["class_recording_events", { nextAttemptAt: 1 }, { name: "recording_delivery_due", sparse: true }],
  ["class_recording_events", { classId: 1, createdAt: -1 }, { name: "captures_by_class" }],
];

const dashboardClassCollections = new Set(["class_sessions", "class_recording_events"]);
const feedbackIndexes = [
  ["class_attendance", { studentId: 1, classId: 1 }, { name: "attendance_by_learner" }],
  ["class_feedback", { createdAt: -1, _id: -1 }, { name: "feedback_by_date" }],
  ["class_feedback", { tutorId: 1, createdAt: -1 }, { name: "feedback_by_tutor" }],
  ["class_feedback", { courseId: 1, createdAt: -1 }, { name: "feedback_by_course" }],
  ["class_feedback", { studentId: 1, classId: 1 }, { name: "feedback_by_learner_class", unique: true }],
];

async function provisionFeedbackIndexes(dashboard, apply) {
  for (const [collection, key, spec] of feedbackIndexes) {
    const rows = dashboard.collection(collection);
    const matching = indexes => indexes.find(index =>
      JSON.stringify(index.key) === JSON.stringify(key) && Boolean(index.unique) === Boolean(spec.unique)
      && !index.hidden && !index.sparse && !index.partialFilterExpression && !index.collation);
    const existing = await rows.indexes().catch(error => {
      if (error.code === 26) return [];
      throw error;
    });
    if (matching(existing)) {
      console.log("Verified", dashboard.databaseName + "." + collection, matching(existing).name);
      continue;
    }
    console.log(apply ? "Creating" : "Missing", dashboard.databaseName + "." + collection, spec.name);
    if (!apply) continue;
    await rows.createIndex(key, spec);
    if (!matching(await rows.indexes())) throw new Error("Unverified feedback index: " + spec.name);
    console.log("Verified", dashboard.databaseName + "." + collection, spec.name);
  }
}

async function provisionRecordingIndexes(schools, dashboard, apply) {
  const targets = [
    [schools, "video_uploads", { id: 1 }, { name: "video_upload_id" }],
    [schools, "video_uploads", { storage: 1, status: 1, createdAt: -1, id: -1 }, { name: "recording_admin_list" }],
    [schools, "video_uploads", { status: 1, "job.state": 1, "job.retryAt": 1, createdAt: 1 }, { name: "recording_worker_retry" }],
    [schools, "video_uploads", { status: 1, "job.state": 1, "job.leaseUntil": 1, createdAt: 1 }, { name: "recording_worker_lease" }],
    [dashboard, "tutor_recording_publications", { tutorId: 1, publishedAt: -1 }, { name: "recordings_by_tutor" }],
    [dashboard, "tutor_recording_publications", { courseId: 1, weekNumber: 1, batchId: 1, publishedAt: -1 }, { name: "recordings_by_lesson_audience" }],
    [dashboard, "tutor_recording_publications", { publishedAt: -1 }, { name: "recent_recording_notifications" }],
  ];
  for (const [db, name, key, spec] of targets) {
    const collection = db.collection(name);
    const matching = indexes => indexes.find(index => JSON.stringify(index.key) === JSON.stringify(key)
      && !index.hidden && !index.partialFilterExpression && !index.sparse);
    const existing = await collection.indexes().catch(error => { if (error.code === 26) return []; throw error; });
    if (matching(existing)) { console.log("Verified", name, matching(existing).name); continue; }
    console.log(apply ? "Creating" : "Missing", db.databaseName + "." + name, spec.name);
    if (apply) {
      await collection.createIndex(key, spec);
      if (!matching(await collection.indexes())) throw Error("Recording index not verified: " + spec.name);
      console.log("Verified", name, spec.name);
    }
  }
}

function stableId(prefix, ...parts) {
  return prefix + createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

async function main() {
  if (!schoolsUri || !commerceUri) throw new Error("Configure both domain-specific MongoDB URLs.");
  const options = { serverSelectionTimeoutMS: 7000, connectTimeoutMS: 7000 };
  const schoolsClient = new MongoClient(schoolsUri, options);
  const commerceClient = new MongoClient(commerceUri, options);
  try {
    const schools = schoolsClient.db();
    const dashboard = schoolsClient.db(process.env.TUTOR_DASHBOARD_DATABASE_NAME?.trim() || "thinkova_tutor_dashboard");
    const commerce = commerceClient.db();
    if (schools.databaseName !== "thinkova_schools" || commerce.databaseName !== "thinkova_commerce") {
      throw new Error("Expected thinkova_schools and thinkova_commerce. Verify your target URI database names.");
    }
    if (values["auth-indexes-only"]) {
      const missing = await authIndexes(commerce, values.apply);
      if (missing && !values.apply) process.exitCode = 1;
      return;
    }
    if (values["registration-indexes-only"]) {
      const missing = await registrationIndexes({ schools, commerce }, values.apply);
      if (missing && !values.apply) process.exitCode = 1;
      return;
    }
    if (values["commerce-indexes-only"]) {
      await commerceIdentityIndexes(commerce, values.apply);
      await authIndexes(commerce, values.apply);
      const targets = [
        ["users", { id: 1 }], ["users", { email: 1 }], ["users", { phone: 1 }],
        ["students", { parentUserId: 1 }], ["students", { id: 1 }],
        ["enrollments", { studentId: 1 }], ["enrollments", { cohortBatchId: 1, status: 1, studentId: 1 }],
        ["orders", { enrollmentId: 1, createdAt: -1 }],
        ["payment_attempts", { orderId: 1, date: -1 }],
        ["refunds", { paymentId: 1 }],
        ["learner_refund_requests", { paymentId: 1, requestedAt: -1 }],
        ["learner_messages", { student: 1, kind: 1, status: 1, sentAt: -1 }],
        ["payments", { orderId: 1 }], ["sessions", { id: 1 }],
      ];
      for (const [name, key] of targets) {
        const collection = commerce.collection(name);
        const indexes = await collection.indexes().catch(error => {
          if (error.code === 26) return [];
          throw error;
        });
        // Equality lookups for a supplied phone/email can use the existing sparse indexes.
        const contact = name === "users" && ("email" in key || "phone" in key);
        const existing = indexes.find(index => JSON.stringify(index.key) === JSON.stringify(key)
          && !index.hidden && !index.partialFilterExpression && (!index.sparse || contact)
          && (!index.collation || index.collation.locale === "simple"));
        if (existing) {
          console.log("Verified", name, existing.name, existing.unique ? "unique" : "lookup only");
          continue;
        }
        console.log("Missing", name, Object.keys(key).join(","));
        if (values.apply) await collection.createIndex(key);
      }
      return;
    }
    if (values["feedback-indexes-only"]) {
      await schools.command({ ping: 1 });
      await provisionFeedbackIndexes(dashboard, Boolean(values.apply));
      return;
    }
    if (values["recording-indexes-only"]) {
      await schools.command({ ping: 1 });
      await provisionRecordingIndexes(schools, dashboard, Boolean(values.apply));
      return;
    }
    await Promise.all([schools.command({ ping: 1 }), commerce.command({ ping: 1 })]);
    if (values["admin-indexes-only"]) {
      const admin = schoolsClient.db("thinkova_admin");
      const targets = [
        [commerce, "class_reminder_deliveries", { status: 1, retryAt: 1, attempts: 1 }],
        [commerce, "notifications", { sentAt: -1 }],
        [commerce, "class_reminder_deliveries", { id: 1 }],
        [commerce, "course_progress", { enrollmentId: 1, studentId: 1, updatedAt: -1 }],
        [commerce, "tutor_questions", { batchId: 1, courseId: 1, createdAt: -1 }],
        [commerce, "tutor_questions", { batchId: 1, courseId: 1, updatedAt: -1, _id: -1 }],
        [dashboard, "class_sessions", { startsAt: 1, batchId: 1 }],
        [commerce, "tutor_questions", { id: 1 }, { unique: true }],
        [commerce, "course_progress", { studentId: 1, _id: -1 }],
        [commerce, "course_progress", { studentId: 1, courseId: 1, enrollmentId: 1 }],
        [commerce, "learning_progress_projections", { studentId: 1, courseId: 1, enrollmentId: 1, moduleId: 1 }],
        [dashboard, "class_sessions", { batchId: 1, tutorId: 1, status: 1, startsAt: 1 }],
        [schools, "schools", { schoolUid: 1 }, { unique: true }],
        [schools, "schools", { id: 1 }],
        [schools, "school_leads", { status: 1, _id: -1 }],
        [schools, "school_code_reviews", { status: 1, _id: -1 }],
        [schools, "batches", { schoolId: 1, gradeLevels: 1, status: 1 }],
        [schools, "video_uploads", { status: 1, storage: 1, completedAt: -1 }],
        [schools, "schools", { officialName: 1, city: 1, state: 1, board: 1 }, { collation: { locale: "en", strength: 2 } }],

        [admin, "admin_requests", { id: 1 }, { unique: true }],
        [admin, "admin_requests", { status: 1, _id: -1 }],
        [admin, "admin_requests", { tutorId: 1, _id: -1 }],
        [admin, "workflow_events", { id: 1 }, { unique: true }],
        [admin, "workflow_events", { targetId: 1, _id: -1 }],
        [admin, "workflow_events", { action: 1, _id: -1 }],
        [admin, "workflow_events", { actorUserId: 1, _id: -1 }],
        [schools, "tutors", { status: 1, _id: -1 }],
        [schools, "tutors", { id: 1 }],
        [schools, "batches", { id: 1 }],
        [schools, "courses", { id: 1 }],
        [dashboard, "class_sessions", { batchId: 1, courseId: 1, status: 1, startsAt: 1 }],
        [dashboard, "class_sessions", { batchId: 1, courseId: 1, startsAt: -1 }],
        [dashboard, "class_recording_events", { classId: 1, createdAt: -1, _id: -1 }],
        [dashboard, "class_attendance", { studentId: 1, batchId: 1, courseId: 1, classId: 1 }],
        [dashboard, "tutor_recording_publications", { courseId: 1, batchId: 1, publishedAt: -1 }],
        [commerce, "users", { id: 1 }],
        [commerce, "sessions", { id: 1 }],
        [commerce, "students", { id: 1 }],
        [commerce, "enrollments", { id: 1 }],
        [commerce, "enrollments", { status: 1, paymentPlan: 1, _id: -1, installment2Paid: 1 }],
        [commerce, "orders", { enrollmentId: 1, _id: -1 }],
        [commerce, "orders", { status: 1, expiresAt: 1 }],
        [commerce, "payments", { status: 1, amountInPaise: 1 }],
        [commerce, "refunds", { enrollmentId: 1, _id: -1 }],
        [commerce, "refunds", { status: 1, amountInPaise: 1 }],
        [commerce, "assessments", { studentId: 1, courseId: 1, cohortBatchId: 1 }],
      ];
      // The existing schools client owns the admin transaction session.
      const existing = new Map();
      for (const [db, collection, key, spec] of targets) {
        const name = db.databaseName + "." + collection;
        if (!existing.has(name)) existing.set(name, await db.collection(collection).indexes()
          .catch(err => { if (err.code === 26) return []; throw err; }));
        const matching = indexes => indexes.some(i => !i.hidden && !i.partialFilterExpression && !i.sparse &&
          JSON.stringify(i.key) === JSON.stringify(key) && (!spec?.unique || i.unique)
          && (spec?.collation ? i.collation?.locale === "en" && i.collation.strength === 2 : !i.collation));
        if (matching(existing.get(name))) continue;
        console.log(values.apply ? "Creating" : "Missing", name, JSON.stringify(key));
        if (values.apply) {
          await db.collection(collection).createIndex(key, spec);
          const current = await db.collection(collection).indexes();
          if (!matching(current)) throw new Error("Unverified index on " + name);
          existing.set(name, current);
        }
      }
      if (values.apply) {
        for (const [from, to] of [["admin_requests", "admin_requests"], ["audit_events", "workflow_events"]]) {
          const source = schools.collection(from);
          const dest = admin.collection(to);
          const projection = from === "audit_events"
            ? { id: 1, actorUserId: 1, action: 1, targetId: 1, occurredAt: 1, revision: 1 } : undefined;
          for await (const row of source.find({}, { projection })) {
            if (!row.id) throw new Error("Missing source id in " + from);
            await dest.updateOne({ id: row.id }, { $setOnInsert: row }, { upsert: true });
          }
          console.log("Admin records", to, await dest.countDocuments());
        }
      }
      console.log("Index targets checked", targets.length);
      return;
    }
    if (values["dashboard-only"]) {
      const legacyRows = Object.fromEntries(await Promise.all([...dashboardClassCollections].map(async name =>
        [name, await schools.collection(name).countDocuments()],
      )));
      console.log(JSON.stringify({
        mode: values.apply ? "apply" : "dry-run",
        database: dashboard.databaseName,
        collections: [...dashboardClassCollections, "class_attendance", "class_feedback", "tutor_activity"],
        legacyRows,
      }, null, 2));
      if (values.apply) {
        await provisionDashboard(dashboard, commerce);
        if (values["migrate-dashboard-records"]) await copyLegacyDashboardRecords(schools, dashboard);
      }
      return;
    }
    const list = new Set((await schools.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name));
    const provisionAssignment = [values["tutor-id"], values["batch-id"], values["course-id"]];
    if (provisionAssignment.some(Boolean) && !provisionAssignment.every((id) => /^[a-zA-Z0-9_-]{1,100}$/.test(id || ""))) {
      throw new Error("Supply all three valid IDs for tutor, batch and course.");
    }
    let assignment;
    if (provisionAssignment.every(Boolean)) {
      const [tutorId, batchId, courseId] = provisionAssignment;
      const [tutor, batch, course] = await Promise.all([
        schools.collection("tutors").findOne({ id: tutorId, status: "ACTIVE" }),
        schools.collection("batches").findOne({ id: batchId, tutorId }),
        schools.collection("courses").findOne({ id: courseId, status: "ACTIVE" }),
      ]);
      if (!tutor || !batch || !course) throw new Error("The tutor, their assigned batch or the active course was not found.");
      const email = typeof tutor.email === "string" ? tutor.email.trim().toLowerCase() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("The tutor profile requires a valid email.");
      const users = await commerce.collection("users").find({ email }).collation({ locale: "en", strength: 2 }).limit(2).toArray();
      if (users.length > 1 || (users[0] && users[0].role !== "TUTOR")) {
        throw new Error("The tutor's email belongs to another or ambiguous account. Review that account before assigning access.");
      }
      const userId = users[0]?.id || stableId("usr_tutor_", email);
      if (tutor.userId && tutor.userId !== userId) throw new Error("This tutor profile is already linked to another account.");
      const existing = list.has("batch_course_assignments")
        ? await schools.collection("batch_course_assignments").findOne({ batchId, courseId }) : null;
      if (existing && existing.status !== "ACTIVE") throw new Error("Reactivate the existing assignment through the administrative process.");
      if (await schools.collection("tutors").findOne({ userId, id: { $ne: tutorId } })) {
        throw new Error("A different tutor profile already uses this account.");
      }
      assignment = { tutor, batchId, courseId, email, userId, existingUser: Boolean(users[0]) };
    }
    console.log(JSON.stringify({
      mode: values.apply ? "apply" : "dry-run",
      databases: [schools.databaseName, commerce.databaseName],
      dashboardDatabase: dashboard.databaseName,
      dashboardCollections: ["class_attendance", "class_feedback", "tutor_activity"],
      existingCollections: Object.keys(schemas).filter((name) => list.has(name)),
      collectionsToCreate: Object.keys(schemas).filter((name) => !list.has(name)),
      indexes: indexes.map(([, , spec]) => spec.name),
      assignment: assignment ? { tutorId: assignment.tutor.id, batchId: assignment.batchId, courseId: assignment.courseId, createUser: !assignment.existingUser } : null,
    }, null, 2));
    await registrationIndexes({ schools, commerce }, values.apply);
    if (!values.apply) return;
    await provisionDashboard(dashboard, commerce);
    for (const [name, schema] of Object.entries(schemas).filter(([name]) => !dashboardClassCollections.has(name))) {
      const validator = { $jsonSchema: { bsonType: "object", ...schema } };
      if (!list.has(name)) {
        try {
          await schools.createCollection(name, { validator });
        } catch (error) {
          if (error.code !== 48) throw error;
          await schools.command({ collMod: name, validator });
        }
      } else {
        await schools.command({ collMod: name, validator });
      }
    }
    for (const [collection, key, spec] of indexes.filter(([name]) => !dashboardClassCollections.has(name))) {
      await schools.collection(collection).createIndex(key, spec);
    }
    if (assignment) {
      const { tutor, email, userId, batchId, courseId } = assignment;
      if (!assignment.existingUser) {
        const now = new Date();
        await commerce.collection("users").updateOne(
          { _id: userId },
          { $setOnInsert: {
            id: userId, email, fullName: tutor.fullName, username: userId,
            role: "TUTOR", isEmailVerified: false, isPhoneVerified: false, consentTimestamp: now, createdAt: now,
          } },
          { upsert: true },
        );
      }
      const user = await commerce.collection("users").findOne(
        { id: userId, role: "TUTOR", email },
        { collation: { locale: "en", strength: 2 } },
      );
      if (!user) throw new Error("The tutor login account could not be verified.");
      const linked = await schools.collection("tutors").updateOne(
        { id: tutor.id, status: "ACTIVE", $or: [{ userId: { $exists: false } }, { userId: null }, { userId }] },
        { $set: { userId } },
      );
      if (!linked.matchedCount) throw new Error("Tutor profile changed. Rerun dry-run.");
      const now = new Date();
      const id = stableId("class_scope_", batchId, courseId);
      await schools.collection("batch_course_assignments").updateOne(
        { batchId, courseId },
        { $setOnInsert: { _id: id, id, batchId, courseId, status: "ACTIVE", createdAt: now, updatedAt: now } },
        { upsert: true },
      );
      console.log("Tutor account and assignment verified. The tutor can use the existing verified password setup flow.");
    }
    console.log("Class scheduling schema and indexes verified.");
  } finally {
    await Promise.all([schoolsClient.close(), commerceClient.close()]);
  }
}

async function copyLegacyDashboardRecords(schools, dashboard) {
  // Run with legacy writers stopped. Keep source documents and preserve newer destination state.
  for (const name of dashboardClassCollections) {
    let copied = 0;
    for await (const { _id, ...fields } of schools.collection(name).find()) {
      const result = await dashboard.collection(name).updateOne({ _id }, { $setOnInsert: fields }, { upsert: true });
      copied += result.upsertedCount;
    }
    console.log(name + ": copied " + copied);
  }
  await dashboard.collection("class_recording_events").updateMany(
    { reportedAt: { $exists: false }, nextAttemptAt: { $exists: false } },
    { $set: { nextAttemptAt: new Date() } },
  );
}

async function provisionDashboard(dashboard, commerce) {
  for (const name of dashboardClassCollections) {
    try {
      await dashboard.createCollection(name, { validator: { $jsonSchema: { bsonType: "object", ...schemas[name] } } });
    } catch (error) {
      if (error.code !== 48) throw error;
    }
  }
  const verified = await Promise.all([
    ...indexes.filter(([name]) => dashboardClassCollections.has(name)).map(([name, key, spec]) =>
      dashboard.collection(name).createIndex(key, spec)),
    dashboard.collection("class_attendance").createIndex(
      { tutorId: 1, batchId: 1, courseId: 1, classId: 1, studentId: 1 },
      { name: "attendance_by_class", unique: true },
    ),
    provisionFeedbackIndexes(dashboard, true),
    dashboard.collection("tutor_activity").createIndex({ day: 1, tutorId: 1 }, { name: "activity_by_day" }),
    dashboard.collection("tutor_recording_publications").createIndex({ tutorId: 1, publishedAt: -1 }, { name: "recordings_by_tutor" }),
    dashboard.collection("tutor_recording_publications").createIndex(
      { courseId: 1, weekNumber: 1, batchId: 1, publishedAt: -1 }, { name: "recordings_by_lesson_audience" },
    ),
    dashboard.collection("tutor_recording_publications").createIndex({ publishedAt: -1 }, { name: "recent_recording_notifications" }),
    commerce.collection("enrollments").createIndex(
      { cohortBatchId: 1, courseId: 1, status: 1, studentId: 1 },
      { name: "enrollment_by_class_scope" },
    ),
  ]);
  console.log("Verified indexes:", verified.join(", "));
}

main().catch((error) => {
  if (error.name.startsWith("Mongo")) {
    console.error("MongoDB setup failed:", error.name, error.codeName || error.code || "");
  } else {
    console.error(error.message);
  }
  process.exitCode = 1;
});
