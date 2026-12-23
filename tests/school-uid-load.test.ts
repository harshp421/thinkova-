import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { dbManager, dbRouter } from "../backend/database/client";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!uri || process.env.THINKOVA_STRESS !== "1")("benchmarks indexed UID hits and misses at 10k and 100k", async () => {
  if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/)) throw Error("Disposable Mongo required");
  const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "uid_" + randomUUID()));
  dbRouter.registerDriver("uid-test", driver);
  dbRouter.setDomainRoute("schools", "uid-test");
  try {
    await driver.withDatabase(async db => {
      const rows = db.collection("schools");
      const code = (i: number) => "TH-" + String(i).padStart(8, "0");
      let inserted = 0;
      for (const size of [10000, 100000]) {
        for (; inserted < size; inserted += 2000) {
          await rows.insertMany(Array.from({ length: 2000 }, (_, i) => ({
            id: "s-" + (inserted + i), schoolUid: code(inserted + i), officialName: "School " + (inserted + i),
            city: "Pune", state: "MH", board: "CBSE", labCapacity: 25, status: "ACTIVE", createdAt: new Date(),
          })));
        }
        const plan = async (schoolUid: string) => {
          const p = await rows.find({ schoolUid }).limit(2).explain("executionStats");
          const { totalDocsExamined, totalKeysExamined } = p.executionStats;
          return [totalDocsExamined, totalKeysExamined, JSON.stringify(p.queryPlanner.winningPlan).includes("COLLSCAN")];
        };
        if (size === 10000) {
          console.log("UID before index", await plan(code(size - 1)));
          await rows.createIndex({ schoolUid: 1 });
        }
        expect(await plan(code(size - 1))).toEqual([1, 1, false]);
        expect(await plan("MISSING")).toEqual([0, 0, false]);
        const lookup = dbManager.schools.findByUid.bind(dbManager.schools);
        await Promise.all(Array.from({ length: 100 }, (_, i) => lookup(code(i))));
        const burst = Array.from({ length: 50 }, (_, i) => code(i * 13));
        const grouped = await rows.find({ schoolUid: { $in: burst } }).limit(100).explain("executionStats");
        expect(grouped.executionStats.totalDocsExamined).toBe(50);
        expect(JSON.stringify(grouped.queryPlanner.winningPlan)).not.toContain("COLLSCAN");
        const reads = vi.spyOn(driver, "find");
        const times: number[] = [];
        const start = performance.now();
        for (let round = 0; round < 10; round++) {
          await Promise.all(Array.from({ length: 100 }, async (_, i) => {
            const n = ((round * 100 + i) * 7919) % size;
            const before = performance.now();
            const result = await lookup(i % 10 ? " " + code(n).toLowerCase() + " " : "MISSING");
            times.push(performance.now() - before);
            if (i % 10) expect(result?.id).toBe("s-" + n);
            else expect(result).toBeNull();
          }));
        }
        const elapsed = performance.now() - start;
        expect(reads).toHaveBeenCalledTimes(20);
        reads.mockRestore();
        times.sort((a,b) => a-b);
        console.log("UID_RESULT", JSON.stringify({ size, hits: 900, misses: 100, concurrency: 100,
          rps: Math.round(1000000 / elapsed), p50: times[499], p95: times[949], p99: times[989], max: times[999] }));
      }
      await rows.insertOne({ id: "extra", schoolUid: "TH-00000000" });
      const lookup = dbManager.schools.findByUid.bind(dbManager.schools);
      expect(await lookup("TH-00000000")).toBeNull();
      await driver.transaction(async () => {
        await driver.update("schools", "s-1", { status: "PENDING" });
        expect((await lookup("TH-00000001"))?.status).toBe("PENDING");
      });
      expect((await lookup("TH-00000001"))?.status).toBe("PENDING");
    });
  } finally {
    dbRouter.setDomainRoute("schools", "memory");
    await driver.disconnect();
  }
}, 240000);
