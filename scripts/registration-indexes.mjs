// Provision once per database. MongoDB enforces these on every insert/update,
// including concurrent writes from different API processes.
const ci = { locale: "en", strength: 2 };
const identities = ["users", "students", "sessions", "payments"].map(name =>
  ["commerce", name, "id", "unique_" + name.slice(0, -1) + "_id"]);
const required = [
  ...identities,
  ["schools", "batches", "id", "unique_batch_id"],
  ["schools", "batches", "batchCode", "unique_batch_code_ci", ci],
  ["commerce", "enrollments", "id", "unique_enrollment_id"],
];

export async function commerceIdentityIndexes(commerce, apply = false) {
  const sessions = commerce.collection("sessions");
  const key = { userId: 1, expiresAt: -1 };
  const valid = i => JSON.stringify(i.key) === JSON.stringify(key) && !i.hidden &&
    !i.sparse && !i.partialFilterExpression && !i.collation;
  const indexes = await list(sessions);
  const name = "sessions_by_user_expiry";
  if (indexes.some(i => i.name === name && !valid(i))) throw Error("Incompatible session lookup index");
  const missing = await provisionUnique({ commerce }, identities, apply);
  if (indexes.some(valid)) return missing;
  console.log("Missing", name);
  if (apply) {
    await sessions.createIndex(key, { name });
    if (!(await list(sessions)).some(valid)) throw Error("Session lookup index verification failed");
  }
  return missing + 1;
}

async function list(collection) {
  return collection.indexes().catch(error => {
    if (error.code === 26) return [];
    throw error;
  });
}

function matches(index, field, collation) {
  const actual = index.collation;
  return index.unique && !index.hidden && !index.sparse && !index.partialFilterExpression &&
    Object.keys(index.key).length === 1 && index.key[field] === 1 &&
    (collation ? actual?.locale === collation.locale && actual.strength === collation.strength &&
      !actual.caseLevel && !actual.numericOrdering && actual.alternate === "non-ignorable"
      : !actual || actual.locale === "simple");
}

export async function registrationIndexes(databases, apply = false) {
  return provisionUnique(databases, required, apply);
}

async function provisionUnique(databases, definitions, apply) {
  const pending = [];
  for (const [domain, name, field, indexName, collation] of definitions) {
    const collection = databases[domain].collection(name);
    const indexes = await list(collection);
    const valid = index => matches(index, field, collation);
    if (indexes.some(valid)) {
      console.log("Verified", name, field, indexes.find(valid).name);
      continue;
    }
    if (indexes.some(i => i.name === indexName)) throw Error("Incompatible index: " + indexName);
    // Reject malformed keys and legacy whitespace collisions before any DDL.
    const value = "$" + field;
    const bad = await collection.aggregate([
      { $project: { raw: value, key: { $cond: [
        { $eq: [{ $type: value }, "string"] }, { $trim: { input: value } }, "",
      ] } } },
      { $group: { _id: "$key", n: { $sum: 1 }, malformed: { $max: { $ne: ["$raw", "$key"] } } } },
      { $match: { $or: [{ _id: "" }, { malformed: true }, { n: { $gt: 1 } }] } },
      { $limit: 1 }, { $project: { _id: 0, n: 1 } },
    ], { collation: collation ?? { locale: "simple" } }).hasNext();
    if (bad) throw Error("Duplicate or invalid key; review " + name + "." + field);
    console.log("Missing", indexName);
    pending.push(async () => {
      await collection.createIndex({ [field]: 1 }, {
        name: indexName, unique: true, collation: collation ?? { locale: "simple" },
      });
      if (!(await list(collection)).some(valid)) throw Error("Unverified index: " + indexName);
      console.log("Created and verified", indexName);
    });
  }
  if (apply) for (const create of pending) await create();
  return pending.length;
}

// Keep the simple email lookup index for existing normalized equality queries.
// Never enable expiry as a side effect of provisioning class schedules.
export async function authIndexes(commerce, apply = false) {
  const sessions = commerce.collection("sessions");
  const indexes = await list(sessions);
  const ttlName = "expiresAt_1";
  const expiryKey = i => i.key.expiresAt === 1 && Object.keys(i.key).length === 1;
  const candidates = indexes.filter(expiryKey);
  const existing = candidates[0];
  if (candidates.length > 1 || indexes.some(i => i.name === ttlName && !expiryKey(i)) ||
      existing && (existing.unique || existing.sparse || existing.hidden || existing.partialFilterExpression)) {
    throw Error("Incompatible sessions expiry index; review before migration.");
  }
  const needsTTL = existing?.expireAfterSeconds !== 0;
  if (needsTTL) {
    const [impact] = await sessions.aggregate([
      { $group: { _id: null, total: { $sum: 1 },
        invalid: { $sum: { $cond: [{ $ne: [{ $type: "$expiresAt" }, "date"] }, 1, 0] } },
        expired: { $sum: { $cond: [{ $lte: ["$expiresAt", "$$NOW"] }, 1, 0] } },
      } },
    ]).toArray();
    console.log("Session TTL preflight", impact ?? { total: 0, invalid: 0, expired: 0 });
    if (impact?.invalid) throw Error("Invalid sessions.expiresAt; expected BSON dates.");
  }
  const missing = await provisionUnique({ commerce }, [
    ["commerce", "users", "email", "unique_user_email_ci", ci],
  ], apply);
  if (!needsTTL) {
    console.log("Verified sessions TTL", existing.name);
    return missing;
  }
  console.log("Pending sessions.expiresAt TTL, expireAfterSeconds=0");
  if (apply) {
    if (existing) {
      await commerce.command({ collMod: "sessions", index: { name: existing.name, expireAfterSeconds: 0 } });
    } else {
      await sessions.createIndex({ expiresAt: 1 }, { name: ttlName, expireAfterSeconds: 0 });
    }
    if (!(await list(sessions)).some(i => expiryKey(i) && i.expireAfterSeconds === 0))
      throw Error("Session TTL verification failed.");
    console.log("Verified sessions TTL");
  }
  return missing + 1;
}
