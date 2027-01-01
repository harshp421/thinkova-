import { randomUUID } from "node:crypto";
import type { Db, Document } from "mongodb";
import { indiaDay } from "@shared/lib/admin-learners";
import { paidPayment, failedPayment, pendingPayment, type PaymentDirectory } from "@shared/lib/admin-payments";

type Chunk = Pick<PaymentDirectory, "rows" | "refunds" | "collected" | "refunded" | "pending" |
  "pendingLearners" | "failed" | "awaiting"> & { linked: number };
type Builder = (db: Db, schools: Db, students: Document[], duplicates: Set<string>) => Promise<Chunk>;
const cache = (db: Db) => db.collection("admin_payment_pages");
// One non-expiring publication pointer. A refund invalidates even a refresh
// already running in another process. The page documents retain their TTL.
const pointer = (db: Db) => db.collection<Document & { _id: string }>("admin_payment_pages");
const current = { _id: "payment-directory" };
const builds = new WeakMap<Db, Promise<Document>>();
const ready = new WeakSet<Db>();

// Only complete generations have a header. Failed or superseded builds age out
// automatically. Keep older generations available while a reader finishes a page.
async function build(db: Db, schools: Db, chunk: Builder) {
  const store = cache(db);
  if (!ready.has(db)) {
    await store.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 });
    await store.createIndex({ generation: 1, kind: 1, stamp: -1, key: 1 });
    await store.createIndex({ generation: 1, kind: 1, tab: 1, stamp: -1, key: 1 });
    await store.createIndex({ kind: 1, published: -1 });
    ready.add(db);
  }
  const control = await pointer(db).findOneAndUpdate(current, {
    $setOnInsert: { epoch: randomUUID(), kind: "stale" },
  }, { upsert: true, returnDocument: "after", projection: { epoch: 1 } });
  if (!control) throw Error("Payment directory unavailable");
  const started = new Date(), generation = randomUUID();
  const purgeAt = new Date(+started + 5 * 60_000);
  const duplicates = new Set<string>();
  for await (const d of db.collection("payments").aggregate([
    { $match: { status: { $in: ["SUCCESS", "REFUNDED"] }, gatewayPaymentId: { $exists: true, $nin: [null, ""] } } },
    { $group: { _id: { gateway: "$gateway", ref: "$gatewayPaymentId" }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
  ], { allowDiskUse: true })) duplicates.add(d._id.gateway + ":" + d._id.ref);

  const totals = { collected: 0, refunded: 0, pending: 0, pendingLearners: 0, failed: 0, awaiting: 0,
    unlinked: await db.collection("orders").countDocuments() + await db.collection("payments").countDocuments() };
  const courses = new Set<string>(), months = new Set<string>();
  const learners: Document[] = [];
  async function flush() {
    const part = await chunk(db, schools, learners, duplicates);
    for (const key of ["collected", "refunded", "pending", "pendingLearners", "failed", "awaiting"] as const)
      totals[key] += part[key];
    totals.unlinked -= part.linked;
    const docs: Document[] = part.rows.map(row => {
      const stamp = row.date ? +new Date(row.date) || 0 : 0;
      const day = stamp ? indiaDay(new Date(stamp)) : "";
      if (day) months.add(day.slice(0, 7));
      courses.add(row.course);
      const tab = paidPayment(row) ? "Paid" : pendingPayment(row) ? "Pending" :
        failedPayment(row) ? "Failed" : "Check payment";
      return { generation, purgeAt, kind: "payment", tab, day, stamp, key: row.key, row };
    });
    for (const row of part.refunds) docs.push({ generation, purgeAt, kind: "refund",
      tab: row.decision, stamp: +new Date(row.requested || "") || 0, key: row.id, row });
    if (docs.length) await store.insertMany(docs);
    learners.length = 0;
  }
  // No ledger entries exist without a term. Group before joining so a
  // multi-term student is calculated once, including all their refunds.
  const cursor = db.collection("enrollments").aggregate([
    { $match: { studentId: { $type: "string" } } },
    { $group: { _id: "$studentId" } },
    { $lookup: { from: "students", localField: "_id", foreignField: "id", as: "student",
      pipeline: [{ $project: { id: 1, fullName: 1, parentUserId: 1, currentGrade: 1 } }] } },
    { $unwind: "$student" },
    { $replaceWith: "$student" },
  ], { allowDiskUse: true, batchSize: 100 });
  for await (const student of cursor) {
    learners.push(student);
    if (learners.length === 100) await flush();
  }
  if (learners.length) await flush();
  const groups = await store.aggregate([
    { $match: { generation } },
    { $group: { _id: { kind: "$kind", tab: "$tab" }, n: { $sum: 1 } } },
  ]).toArray();
  const published = new Date();
  if (+purgeAt - +published < 60_000) throw Error("Payment snapshot exceeded its build window");
  const header = { kind: "header", generation, started, published, totals, groups,
    courses: [...courses].sort(), months: [...months].sort().reverse() };
  const publishedPage = await pointer(db).updateOne(
    { ...current, epoch: control.epoch }, { $set: { ...header, epoch: randomUUID() } },
  );
  return publishedPage.matchedCount ? header : null;
}

export async function invalidatePaymentPages(db: Db) {
  await pointer(db).updateOne(current, { $set: { epoch: randomUUID(), kind: "stale" } }, { upsert: true });
  builds.delete(db);
}

async function snapshot(db: Db, schools: Db, builder: Builder, retry = true): Promise<Document> {
  const existing = await pointer(db).findOne({ ...current, kind: "header", published: { $gt: new Date(Date.now() - 30_000) } });
  if (existing) return existing;
  let work = builds.get(db);
  if (!work) {
    work = build(db, schools, builder).then(result => {
      if (result) return result;
      if (!retry) throw Error("Payment directory changed during refresh");
      if (builds.get(db) === work) builds.delete(db);
      return snapshot(db, schools, builder, false);
    });
    builds.set(db, work);
  }
  try { return await work; }
  finally { if (builds.get(db) === work) builds.delete(db); }
}

export async function directoryPage(db: Db, schools: Db, builder: Builder, params: URLSearchParams,
  canReview: boolean, gatewayConfigured: boolean, summaryOnly: boolean): Promise<PaymentDirectory> {
  const header = await snapshot(db, schools, builder);
  const result = { ...header.totals, checkedAt: header.started.toISOString(), gatewayConfigured,
    rows: [], refunds: [], courses: header.courses, months: header.months };
  if (summaryOnly) return result;
  const refunds = params.get("view") === "refunds", pending = params.get("view") === "pending";
  const size = pending ? 5 : 7;
  const page = Math.max(0, Math.min(1_000_000, Math.trunc(Number(params.get("page"))) || 0));
  const query: Document = { generation: header.generation, kind: refunds ? "refund" : "payment" };
  const tab = params.get("tab") || (refunds ? "Requests" : pending ? "All pending" : "All");
  const key = params.get("key");
  if (key) query.key = key;
  if (pending) query.tab = "Pending";
  if (!pending && !refunds && !key) {
    if (params.get("course")) query["row.course"] = params.get("course");
    const month = params.get("period");
    if (month && /^\d{4}-\d{2}$/.test(month)) query.day = { $gte: month + "-01", $lte: month + "-31" };
    const q = params.get("q")?.trim().slice(0, 200);
    if (q) {
      const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      query.$or = ["name", "parent", "studentId", "id", "reference", "orderId"].map(k => ({ ["row." + k]: pattern }));
    }
  }
  const today = indiaDay(), end = indiaDay(new Date(Date.now() + 7 * 86400000));
  const bucket = pending ? { $switch: { branches: [
    { case: { $and: [{ $ne: ["$day", ""] }, { $lt: ["$day", today] }] }, then: "Overdue" },
    { case: { $and: [{ $gte: ["$day", today] }, { $lte: ["$day", end] }] }, then: "Due this week" },
  ], default: "Later" } } : "$tab";
  const all = pending ? "All pending" : "All";
  const where = tab === all || key ? {} : { $expr: { $eq: [bucket, { $literal: tab }] } };
  // Ordinary page turns use the published counts and an indexed, bounded
  // cursor. Only time-sensitive pending buckets and custom searches need facets.
  let groups: Document[], documents: Document[];
  if (!pending && !query.$or && !query.day && !query["row.course"]) {
    if (tab !== all && !key) query.tab = tab;
    groups = header.groups.filter((g: Document) => g._id.kind === query.kind)
      .map((g: Document) => ({ _id: g._id.tab, n: g.n }));
    documents = await cache(db).find(query, { projection: { row: 1 } })
      .sort({ stamp: -1, key: 1 }).skip(page * size).limit(size).toArray();
  } else {
    const [facet] = await cache(db).aggregate([
      { $match: query }, { $sort: { stamp: -1, key: 1 } },
      { $facet: {
        counts: [{ $group: { _id: bucket, n: { $sum: 1 } } }],
        items: [{ $match: where }, { $skip: page * size }, { $limit: size }, { $project: { _id: 0, row: 1 } }],
      } },
    ]).toArray();
    groups = facet!.counts;
    documents = facet!.items;
  }
  const counts: Record<string, number> = { [all]: 0 };
  for (const c of groups) {
    counts[c._id] = c.n;
    counts[all] = (counts[all] || 0) + c.n;
  }
  const items = documents.map(item => item.row);
  return { ...result, counts, total: counts[tab] ?? 0, page,
    rows: refunds ? [] : items,
    refunds: refunds ? items.map((r: Document) => ({ ...r, canReview: canReview && r.decision === "Requests" })) : [] };
}
