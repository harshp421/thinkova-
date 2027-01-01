import { expect, it } from "vitest";
import { dbManager, dbRouter } from "@backend/database/client";
import { seedDynamicTestData } from "./fixtures";

it("keeps registration tied to a real school, a unique code and the existing roster", async () => {
  await seedDynamicTestData();
  const batch = (await dbManager.schools.getBatch("batch_dps_01"))!;
  expect(batch.confirmedStudentsCount).toBe(0);
  await expect(dbManager.schools.upsertBatch({ ...batch, schoolId: "missing" })).rejects.toThrow(/registered school/);
  await expect(dbManager.schools.upsertBatch({ ...batch, id: "other", batchCode: " dps-pun-b1 " }))
    .rejects.toThrow(/already exists/);
  await expect(dbManager.schools.upsertBatch({ ...batch, batchCode: "changed" })).rejects.toThrow(/already belongs/);
  await dbRouter.update("batches", batch.id, { confirmedStudentsCount: 1 }, "schools");
  await dbManager.schools.upsertBatch({ ...batch, confirmedStudentsCount: 21 });
  expect(await dbManager.schools.getBatch(batch.id)).toMatchObject({
    schoolId: batch.schoolId, batchCode: batch.batchCode, confirmedStudentsCount: 1,
  });
  expect(await dbManager.schools.getBatch("other")).toBeNull();
});
