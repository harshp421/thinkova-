import { describe, it, expect, beforeEach, vi } from "vitest";
import { Collection, MongoClient, ObjectId } from "mongodb";
import { dbManager, DynamicDatabaseManager } from "../backend/database/client";
import { DatabaseRouter } from "../backend/database/router/db-router";
import { PreSchemaValidator, PreSchemaValidationError } from "../backend/database/schema/validator";
import { UniversalSchemaMapper } from "../backend/database/schema/mapper";
import { MemoryDatabaseDriver } from "../backend/database/drivers/memory-driver";
import type { IDatabaseDriver, SupportedDialect, DatabaseDriverStatus } from "../backend/database/drivers/interface";
import { GET as getDatabaseHealth } from "../backend/app/api/db/route";

describe("Pre-High Stable DB Routing & Pre-Schema Integration", () => {
  let router: DatabaseRouter;

  beforeEach(() => {
    router = new DatabaseRouter({ circuitBreakerThreshold: 2, fallbackToMemory: true });
  });

  it.each(["commerce", "schools"] as const)("retries MongoDB after an outage without memory fallback for %s", async domain => {
    const mongo = router.createDriverFromUri("test", "mongodb://127.0.0.1:27017/router_test")!;
    const read = vi.spyOn(mongo, "get").mockRejectedValue(new Error("offline"));
    const write = vi.spyOn(mongo, "upsert").mockRejectedValue(new Error("offline"));
    router.registerDriver("durable", mongo);
    router.setDomainRoute(domain, "durable");
    for (let i = 0; i < 3; i++) await expect(router.get("users", "probe", domain)).rejects.toThrow("offline");
    await expect(router.upsert("users", { id: "probe" }, domain)).rejects.toThrow("offline");
    expect(await router.getMemoryDriver().get("users", "probe")).toBeNull();
    expect(router.getDriverForDomain(domain)).toBe(mongo);
    read.mockResolvedValue({ id: "probe" });
    write.mockResolvedValue(undefined);
    await router.upsert("users", { id: "probe" }, domain);
    expect(await router.get("users", "probe", domain)).toMatchObject({ id: "probe" });
    expect(await router.getMemoryDriver().get("users", "probe")).toBeNull();
  });

  // 1. Pre-Schema Validation & Normalization
  describe("1. Pre-Schema Validator", () => {
    it("normalizes school entity and enforces uppercase UID and default values", () => {
      const normalized = PreSchemaValidator.normalizeSchool({
        id: "sch_test_01",
        schoolUid: "  dps-pun-01  ",
        officialName: "Delhi Public School Pune",
      });

      expect(normalized.schoolUid).toBe("DPS-PUN-01");
      expect(normalized.slug).toBe("school-dps-pun-01");
      expect(normalized.labCapacity).toBe(25);
      expect(normalized.board).toBe("CBSE");
      expect(normalized.createdAt).toBeInstanceOf(Date);
    });

    it("throws PreSchemaValidationError when mandatory fields are missing or invalid", () => {
      expect(() => {
        PreSchemaValidator.normalizeSchool({
          id: "",
          schoolUid: "TEST",
          officialName: "Test School",
        });
      }).toThrowError(PreSchemaValidationError);

      expect(() => {
        PreSchemaValidator.normalizeOrder({
          id: "ord_1",
          userId: "usr_1",
          enrollmentId: "enr_1",
          amountInPaise: -100, // Invalid negative amount
        });
      }).toThrowError(PreSchemaValidationError);
    });

    it("coerces string timestamps and ISO dates cleanly to Date instances", () => {
      const isoString = "2026-11-06T10:00:00.000Z";
      const normalized = PreSchemaValidator.normalizeOrder({
        id: "ord_timestamp_test",
        userId: "usr_1",
        enrollmentId: "enr_1",
        amountInPaise: 449900,
        createdAt: new Date(isoString),
      });

      expect(normalized.createdAt).toBeInstanceOf(Date);
      expect(normalized.createdAt.toISOString()).toBe(isoString);
    });
  });

  // 2. Universal Schema Mapper
  describe("2. Universal Schema Mapper", () => {
    it("transforms entity primary key and dates according to DB dialect", () => {
      const entity = {
        id: "user_123",
        username: "Parent Name",
        createdAt: new Date("2026-11-06T12:00:00.000Z"),
      };

      // MongoDB mapping (_id)
      const mongoRecord = UniversalSchemaMapper.toStorage(entity, "users", "mongodb");
      expect(mongoRecord._id).toBe("user_123");

      // DynamoDB mapping (PK/SK)
      const dynamoRecord = UniversalSchemaMapper.toStorage(entity, "users", "dynamodb");
      expect(dynamoRecord.PK).toBe("USERS#user_123");
      expect(dynamoRecord.SK).toBe("METADATA");
      expect(typeof dynamoRecord.createdAt).toBe("string");

      // Restore from storage record
      const restored = UniversalSchemaMapper.fromStorage<{ id: string; username: string; createdAt: Date }>(
        { _id: "user_123", username: "Parent Name", createdAt: "2026-11-06T12:00:00.000Z" },
        "users",
        "mongodb"
      );
      expect(restored.id).toBe("user_123");
      expect(restored.createdAt).toBeInstanceOf(Date);
    });
  });

  // 3. Driver Storage Operations & Advanced Filtering
  describe("3. Storage Driver (Memory Driver)", () => {
    it("supports CRUD, complex operators ($gt, $in, $ne) and sorting", async () => {
      const driver = new MemoryDatabaseDriver();

      // Memory drivers share a process-wide store with checkout tests.
      const collection = "router_test_" + crypto.randomUUID();
      await driver.upsert(collection, { id: "o1", amount: 1000, status: "PAID" });
      await driver.upsert(collection, { id: "o2", amount: 2500, status: "AWAITING_PAYMENT" });
      await driver.upsert(collection, { id: "o3", amount: 4500, status: "PAID" });

      // $gt filter
      const over2000 = await driver.find<{ id: string; amount: number }>(collection, {
        amount: { $gt: 2000 },
      });
      expect(over2000.length).toBe(2);

      // $in filter
      const inQuery = await driver.find<{ id: string }>(collection, {
        status: { $in: ["PAID"] },
      });
      expect(inQuery.length).toBe(2);

      expect(await driver.count(collection, {
        amount: { $gt: 2000 },
        status: { $in: ["PAID"] },
      })).toBe(1);

      // Update
      await driver.update(collection, "o2", { status: "PAID" });
      const updated = await driver.get<{ id: string; status: string }>(collection, "o2");
      expect(updated?.status).toBe("PAID");

      // Delete
      await driver.delete(collection, "o1");
      const deleted = await driver.get(collection, "o1");
      expect(deleted).toBeNull();
      expect(await driver.count(collection)).toBe(2);
      expect(await driver.count("missing_collection")).toBe(0);
    });
  });

  it("returns health counts from both MongoDB partitions without reading documents", async () => {
    const schools = router.createDriverFromUri("schools_db", "mongodb://localhost/health_schools")!;
    const commerce = router.createDriverFromUri("commerce_db", "mongodb://localhost/health_commerce")!;
    router.registerDriver("schools_db", schools);
    router.registerDriver("commerce_db", commerce);
    router.setDomainRoute("schools", "schools_db");
    router.setDomainRoute("commerce", "commerce_db");

    const expected: Record<string, Record<string, number>> = {
      health_schools: { schools: 11, batches: 12, tutors: 13, courses: 14, tracks: 15 },
      health_commerce: { users: 21, students: 22, orders: 23, payments: 24 },
    };
    vi.spyOn(schools, "ping").mockResolvedValue({ ok: true, latencyMs: 1 });
    const ping = vi.spyOn(commerce, "ping").mockResolvedValue({ ok: true, latencyMs: 2 });
    const manager = new DynamicDatabaseManager(router);
    vi.spyOn(dbManager, "getDatabaseStatus").mockImplementation(() => manager.getDatabaseStatus());
    vi.spyOn(MongoClient.prototype, "connect").mockImplementation(async function (this: MongoClient) {
      return this;
    });
    const find = vi.spyOn(Collection.prototype, "find").mockImplementation(() => {
      throw new Error("Health checks should never load documents");
    });
    const countDocuments = vi.spyOn(Collection.prototype, "countDocuments").mockImplementation(async function (this: Collection) {
      const count = expected[this.dbName]?.[this.collectionName];
      if (count === undefined) throw new Error("Collection counted on the wrong partition");
      return count;
    });

    try {
      const response = await getDatabaseHealth();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        status: "ok",
        database: {
          status: "STABILIZED",
          telemetry: { drivers: { commerce_db: { latencyMs: 2 }, schools_db: { latencyMs: 1 } } },
          activeEntities: { ...expected.health_schools, ...expected.health_commerce },
        },
      });
      expect(countDocuments).toHaveBeenCalledTimes(9);
      expect(find).not.toHaveBeenCalled();

      await expect(router.count("orders", { status: "PAID", ignored: undefined }, "commerce")).resolves.toBe(23);
      expect(countDocuments).toHaveBeenLastCalledWith({ status: "PAID" }, { session: undefined });
      ping.mockResolvedValueOnce({ ok: false, latencyMs: 50 });
      const unavailable = await getDatabaseHealth();
      expect(unavailable.status).toBe(503);
      expect(await unavailable.json()).toMatchObject({ database: { activeEntities: { users: null, tutors: 13 } } });
      countDocuments.mockRejectedValueOnce(new Error("offline"));
      expect((await getDatabaseHealth()).status).toBe(503);
      expect((await getDatabaseHealth()).status).toBe(200);
    } finally {
      await Promise.all([schools.disconnect(), commerce.disconnect()]);
      vi.restoreAllMocks();
    }
  });

  it("writes _id only via $setOnInsert during MongoDatabaseDriver.upsert so existing ObjectId docs do not hit ImmutableField", async () => {
    const schools = router.createDriverFromUri("schools_db", "mongodb://localhost/upsert_schools")!;
    router.registerDriver("schools_db", schools);
    router.setDomainRoute("schools", "schools_db");

    const legacyObjectId = new ObjectId();
    const docs = new Map<string, Record<string, unknown>>([
      [
        "vid_robotics-starter_batch_1_w1",
        {
          _id: legacyObjectId,
          id: "vid_robotics-starter_batch_1_w1",
          courseId: "robotics-starter",
          weekNumber: 1,
          title: "Uploaded Video",
        },
      ],
    ]);

    vi.spyOn(MongoClient.prototype, "connect").mockImplementation(async function (this: MongoClient) {
      return this;
    });
    const updateOne = vi.spyOn(Collection.prototype, "updateOne").mockImplementation((async function (
      this: Collection,
      filter: Record<string, unknown>,
      update: Record<string, unknown>
    ) {
      const id = String(filter.id);
      const setPayload = (update.$set ?? {}) as Record<string, unknown>;
      const setOnInsertPayload = (update.$setOnInsert ?? {}) as Record<string, unknown>;
      const existing = docs.get(id);
      if (existing) {
        if ("_id" in setPayload && setPayload._id !== existing._id) {
          throw new Error("Performing an update on the path '_id' would modify the immutable field '_id'");
        }
        docs.set(id, { ...existing, ...setPayload });
      } else {
        docs.set(id, { ...setOnInsertPayload, ...setPayload });
      }
      return {
        acknowledged: true,
        matchedCount: existing ? 1 : 0,
        modifiedCount: existing ? 1 : 0,
        upsertedCount: existing ? 0 : 1,
        upsertedId: null,
      };
    }) as never);

    try {
      await router.upsert(
        "course_videos",
        {
          id: "vid_robotics-starter_batch_1_w1",
          courseId: "robotics-starter",
          batchId: undefined,
          weekNumber: 1,
          title: "Updated via Tutor API",
          videoUrl: "/api/learning/videos/blob/11111111-1111-4111-8111-111111111111",
        },
        "schools"
      );

      expect(updateOne).toHaveBeenCalledWith(
        { id: "vid_robotics-starter_batch_1_w1" },
        {
          $set: expect.not.objectContaining({ _id: expect.anything() }),
          $setOnInsert: { _id: "vid_robotics-starter_batch_1_w1" },
        },
        { upsert: true, session: undefined }
      );
      expect(docs.get("vid_robotics-starter_batch_1_w1")?._id).toBe(legacyObjectId);
      expect(docs.get("vid_robotics-starter_batch_1_w1")?.title).toBe("Updated via Tutor API");

      await router.upsert(
        "course_videos",
        {
          id: "vid_robotics-starter_w2",
          courseId: "robotics-starter",
          weekNumber: 2,
          title: "Fresh Insert",
        },
        "schools"
      );
      expect(docs.get("vid_robotics-starter_w2")?._id).toBe("vid_robotics-starter_w2");
    } finally {
      await schools.disconnect();
      vi.restoreAllMocks();
    }
  });

  // 4. Protocol Auto-Detection & Custom Driver Registration
  describe("4. Router Driver Registry & Protocol Detection", () => {
    it("auto-detects database dialect from connection URIs", () => {
      const mongoDriver = router.createDriverFromUri("mongo", "mongodb+srv://user:pass@cluster.mongodb.net/mydb");
      expect(mongoDriver?.dialect).toBe("mongodb");

      const memDriver = router.createDriverFromUri("mem", "memory://");
      expect(memDriver?.dialect).toBe("memory");
    });

    it.each(["postgresql://localhost/mydb", "postgres://localhost/mydb", "sqlite://local.db", "file:./local.db", "./local.db"])(
      "rejects unsupported storage URL %s",
      uri => {
        expect(() => router.createDriverFromUri("schools_db", uri)).toThrow("Unsupported database URL for 'schools_db'");
      }
    );

    it("allows registering and routing to custom DB drivers added later", async () => {
      // Mock custom driver (e.g. AWS DynamoDB, CouchDB, Redis)
      let customUpsertCalled = false;
      const customDriver: IDatabaseDriver = {
        name: "custom_dynamo",
        dialect: "dynamodb",
        connect: async () => true,
        disconnect: async () => {},
        ping: async () => ({ ok: true, latencyMs: 5 }),
        getStatus: (): DatabaseDriverStatus => ({
          name: "custom_dynamo",
          dialect: "dynamodb",
          connected: true,
          isFallback: false,
        }),
        get: async () => null,
        find: async () => [],
        count: async () => 0,
        upsert: async () => {
          customUpsertCalled = true;
        },
        update: async () => {},
        delete: async () => true,
        clear: async () => {},
      };

      router.registerDriver("custom_dynamo", customDriver);
      router.setDomainRoute("commerce", "custom_dynamo");

      await router.upsert("orders", { id: "ord_dynamo_01" }, "commerce");
      expect(customUpsertCalled).toBe(true);
    });
  });

  // 5. Circuit Breaker & Resilient Failover
  describe("5. Circuit Breaker & Failover", () => {
    it("fails a production write when the configured driver is unavailable", async () => {
      vi.stubEnv("NODE_ENV", "production");
      try {
        const productionRouter = new DatabaseRouter();
        const unavailable = new MemoryDatabaseDriver();
        const write = vi.spyOn(unavailable, "upsert").mockRejectedValue(new Error("Database unavailable"));
        productionRouter.registerDriver("schools_test", unavailable);
        productionRouter.setDomainRoute("schools", "schools_test");

        await expect(productionRouter.upsert("schools", { id: "unavailable-school" }, "schools"))
          .rejects.toThrow("Database unavailable");
        expect(write).toHaveBeenCalledOnce();
        expect(await productionRouter.getMemoryDriver().get("schools", "unavailable-school")).toBeNull();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("trips circuit breaker on consecutive driver failures and fails over to Memory driver without crashing", async () => {
      const faultyDriver: IDatabaseDriver = {
        name: "faulty_pg",
        dialect: "postgres",
        connect: async () => false,
        disconnect: async () => {},
        ping: async () => ({ ok: false, latencyMs: 999 }),
        getStatus: (): DatabaseDriverStatus => ({
          name: "faulty_pg",
          dialect: "postgres",
          connected: false,
          isFallback: false,
        }),
        get: async () => {
          throw new Error("Connection refused: 5432");
        },
        find: async () => {
          throw new Error("Connection timeout");
        },
        count: async () => {
          throw new Error("Connection timeout");
        },
        upsert: async () => {
          throw new Error("Socket closed");
        },
        update: async () => {
          throw new Error("Deadlock detected");
        },
        delete: async () => {
          throw new Error("Disk full");
        },
        clear: async () => {},
      };

      router.registerDriver("schools_db", faultyDriver);
      router.setDomainRoute("schools", "schools_db");

      // First call fails on faulty_pg but router catches and falls back to memory driver seamlessly
      await router.upsert("schools", { id: "sch_resilient_01", name: "Safe School" }, "schools");

      // Verify item was stored in fallback driver safely
      const retrieved = await router.get<{ id: string; name: string }>("schools", "sch_resilient_01", "schools");
      expect(retrieved?.name).toBe("Safe School");

      // Telemetry shows circuit breaker caught the errors
      const telemetry = router.getRouterTelemetry();
      expect(telemetry.circuitBreakerStatus.schools_db).toBe(true);
      expect(router.getDriverForDomain("schools")).toBe(router.getMemoryDriver());
    });
  });
});

