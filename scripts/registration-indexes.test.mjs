import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { MongoClient } from "mongodb";
import { authIndexes, registrationIndexes, commerceIdentityIndexes } from "./registration-indexes.mjs";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
test("auth preflight, case-insensitive races, TTL and repeat apply", { skip: !uri }, async () => {
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/);
  const client = new MongoClient(uri);
  const db = client.db("thinkova_auth_test_" + randomUUID().replaceAll("-", ""));
  const users = db.collection("users");
  const sessions = db.collection("sessions");
  try {
    await users.createIndex({ email: 1 }, { sparse: true });
    await users.insertMany([{ email: "Test@example.test" }, { email: "test@example.test" }]);
    await sessions.insertOne({ expiresAt: "invalid" });
    await assert.rejects(authIndexes(db, true), /BSON dates/);
    await sessions.updateOne({}, { $set: { expiresAt: new Date(Date.now() + 3600000) } });
    await assert.rejects(authIndexes(db, true), /Duplicate or invalid/);
    await users.deleteOne({ email: "Test@example.test" });
    assert.equal(await authIndexes(db), 2);
    assert.equal((await users.indexes()).length, 2);
    assert.equal((await sessions.indexes()).length, 1);
    assert.equal(await authIndexes(db, true), 2);
    assert.equal(await authIndexes(db, true), 0);
    const raced = await Promise.allSettled(["New", "new"].map(name =>
      users.insertOne({ email: name + "@example.test" })));
    assert.equal(raced.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(raced.find(r => r.status === "rejected").reason.code, 11000);
    assert.equal(await sessions.countDocuments(), 1);
    assert.equal((await sessions.indexes()).find(i => i.key.expiresAt).expireAfterSeconds, 0);
    await sessions.dropIndex("expiresAt_1");
    await sessions.createIndex({ expiresAt: 1 }, { name: "legacy_expiry" });
    assert.equal(await authIndexes(db, true), 1);
    assert.equal((await sessions.indexes()).find(i => i.name === "legacy_expiry").expireAfterSeconds, 0);
  } finally {
    await db.dropDatabase();
    await client.close();
  }
});
test("registration preflight, replay and concurrent uniqueness", { skip: !uri }, async () => {
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/);
  const client = new MongoClient(uri);
  const db = client.db("thinkova_guard_test_" + randomUUID().replaceAll("-", ""));
  const databases = { schools: db, commerce: db };
  const batches = db.collection("batches");
  const terms = db.collection("enrollments");
  try {
    await batches.createIndex({ id: 1 });
    await batches.createIndex({ batchCode: 1 });
    await batches.insertMany([{ id: "a", batchCode: "OLD" }, { id: "b", batchCode: "old" }]);
    await assert.rejects(registrationIndexes(databases, true), /invalid key/);
    assert.equal((await batches.indexes()).length, 3);
    await batches.updateOne({ id: "b" }, { $set: { batchCode: "NEW" } });
    assert.equal(await registrationIndexes(databases), 7);
    assert.equal((await batches.indexes()).length, 3);
    assert.equal(await registrationIndexes(databases, true), 7);
    assert.equal(await commerceIdentityIndexes(db, true), 1);
    assert.equal(await commerceIdentityIndexes(db), 0);
    for (const name of ["users", "students", "sessions", "payments"]) {
      await db.collection(name).insertOne({ id: "same" });
      await assert.rejects(db.collection(name).insertOne({ id: "same" }), { code: 11000 });
    }
    assert.equal(await registrationIndexes(databases, true), 0);
    for (const [collection, rows] of [
      [batches, [{ id: "c", batchCode: "ABC" }, { id: "d", batchCode: "abc" }]],
      [batches, [{ id: "e", batchCode: "ONE" }, { id: "e", batchCode: "TWO" }]],
      [terms, [{ id: "term" }, { id: "term" }]],
    ]) {
      const results = await Promise.allSettled(rows.map(row => collection.insertOne(row)));
      assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
      assert.equal(results.find(r => r.status === "rejected").reason.code, 11000);
    }
    assert.equal(await batches.countDocuments(), 4);
    assert.equal(await terms.countDocuments(), 1);
  } finally {
    await db.dropDatabase();
    await client.close();
  }
});
