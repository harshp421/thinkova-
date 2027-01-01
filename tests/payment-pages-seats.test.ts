import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import { dbRouter } from "@backend/database/client";
import { paymentDirectory } from "@backend/admin/payments";
import { invalidatePaymentPages } from "@backend/admin/payment-pages";
import { seatReconciliation } from "@backend/jobs/seat-reconciliation";
import { reconcileSeats } from "@backend/lib/seat-reconciliation";
import { indiaDay } from "@shared/lib/admin-learners";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!uri)("paginates a cross-batch ledger and repairs seat drift across separate databases", async () => {
  if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/))
    throw Error("Disposable replica set required");
  const drivers = (["schools", "commerce"] as const).map(domain => {
    const name = domain + "_" + randomUUID();
    const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", name));
    dbRouter.registerDriver(name, driver);
    dbRouter.setDomainRoute(domain, name);
    return driver;
  });
  vi.stubEnv("THINKOVA_OWNER_USER_ID", "owner");
  try {
    await drivers[0]!.withDatabase(schools => drivers[1]!.withDatabase(async db => {
      const now = new Date(), future = new Date(+now + 3600000);
      const ids = Array.from({length: 120}, (_, i) => i);
      const students = ids.map(i => ({id: "s"+i, parentUserId: "parent", fullName: "Learner ["+i+"]"}));
      const batches = schools.collection("batches");
      await batches.insertMany(ids.map(i => ({ id: "b"+i, confirmedStudentsCount: 9, schoolId: "unknown"+i, batchCode: "B"+i })));
      await schools.collection("courses").insertOne({id: "course", title: "Robotics"});
      await db.collection("users").insertOne({id: "parent", role: "PARENT", fullName: "Parent"});
      await db.collection("students").insertMany(students);
      await db.collection("enrollments").insertMany(ids.map(i => ({
        id: "e"+i, studentId: "s"+i, cohortBatchId: "b"+i, courseId: "course",
        status: i < 10 ? "PENDING_PAYMENT" : "ENROLLED",
      })));
      await db.collection("orders").insertMany(ids.map(i => ({
        id: "o"+i, enrollmentId: "e"+i, amountInPaise: 5000, userId: "parent",
        orderType: "FULL_PAYMENT", createdAt: now, expiresAt: future, checkoutUrl: "https://example.test",
        status: i < 10 ? "AWAITING_PAYMENT" : i < 20 ? "FAILED" : "PAID",
      })));
      await db.collection("payments").insertMany(ids.slice(20).map(i => ({
        id: "p"+i, orderId: "o"+i, amountInPaise: 5000, paidAt: now, status: "SUCCESS",
        gateway: "CASHFREE", gatewayPaymentId: i === 20 || i === 119 ? "duplicate" : "ref"+i,
      })));
      await db.collection("learner_refund_requests").insertMany(ids.slice(21,30).map(i => ({
        id: "r"+i, paymentId: "p"+i, status: "PENDING_APPROVAL", requestedAt: now, amount: 5000,
      })));
      const read = (q = "", actor = "admin") => paymentDirectory(actor, false, new URLSearchParams(q));
      const [first, next] = await Promise.all([read(),read("page=1")]);
      expect(first).toMatchObject({total:120, collected:490000, pending:50000, pendingLearners:10,
        failed:10, awaiting:9, unlinked:0, counts: {Paid:98, Failed:10, Pending:10, "Check payment":2}});
      expect(first.rows).toHaveLength(7);
      expect(new Set([...first.rows,...next.rows].map(r=>r.key)).size).toBe(14);
      expect(await db.collection("admin_payment_pages").countDocuments({kind:"header"})).toBe(1);
      const cache = db.collection("admin_payment_pages");
      const header = await cache.findOne({kind:"header"});
      const plan = await cache.find({generation:header!.generation,kind:"payment"})
        .sort({stamp:-1,key:1}).limit(7).explain("executionStats");
      expect(plan.executionStats.totalDocsExamined).toBe(7);
      expect(plan.executionStats.nReturned).toBe(7);
      expect((await read("view=pending&page=1")).rows).toHaveLength(5);
      expect((await read("view=pending&tab=Overdue")).total).toBe(0);
      expect((await read("tab=Failed&page=1")).rows).toHaveLength(3);
      const search = await read("q=%5B119%5D&course=Robotics&period="+indiaDay(now).slice(0,7));
      expect(search.rows.map(r=>r.studentId)).toEqual(["s119"]);
      expect((await read("key="+encodeURIComponent(search.rows[0]!.key))).rows).toEqual(search.rows);
      const refunds = await read("view=refunds&page=1", "owner");
      expect(refunds.refunds).toHaveLength(2);
      expect(refunds.refunds.every(r=>r.canReview)).toBe(true);
      expect((await read("view=refunds")).refunds.some(r=>r.canReview)).toBe(false);
      await invalidatePaymentPages(db);
      await db.collection("orders").insertOne({id:"orphan",enrollmentId:"missing"});
      expect((await read()).unlinked).toBe(1);
      const terms = db.collection("enrollments");
      await terms.updateOne({id:"e2"}, {$set:{status:"DROPPED"}});
      await terms.updateOne({id:"e3"}, {$set:{"pause.from":"2020-01-01"}});
      await terms.updateOne({id:"e4"}, {$set:{"pause.from":"2099-01-01"}});
      const original = await terms.find().toArray();
      const fail = vi.spyOn(Object.getPrototypeOf(batches), "bulkWrite").mockRejectedValueOnce(Error("offline"));
      await expect(reconcileSeats(schools, db)).rejects.toThrow("offline");
      fail.mockRestore();
      expect(await seatReconciliation.handler([], {jobId: seatReconciliation.id,
        scheduledTime: now, attempt: 1, runId: randomUUID()})).toMatchObject({recordsProcessed:120});
      expect(await batches.countDocuments({confirmedStudentsCount:1})).toBe(118);
      expect(await batches.countDocuments({confirmedStudentsCount:0})).toBe(2);
      expect(await batches.countDocuments({$expr:{$eq:["$schoolId",{$concat:["unknown",{$substrBytes:["$id",1,-1]}]}]}})).toBe(120);
      expect(await terms.find().toArray()).toEqual(original);
      expect((await reconcileSeats(schools, db)).repaired).toBe(0);
    }));
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await Promise.all(drivers.map(d => d.disconnect()));
  }
}, 90000);
