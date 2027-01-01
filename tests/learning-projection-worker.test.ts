import { expect, it, vi } from "vitest";

const { connect, query, release, write } = vi.hoisted(() => ({
  connect: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
  write: vi.fn(),
}));

vi.mock("@backend/learning/repository", () => ({ learningPool: () => ({ connect }) }));
vi.mock("@backend/admin/access", () => ({
  database: () => ({
    withDatabase: (run: (db: unknown) => Promise<unknown>) =>
      run({ collection: () => ({ bulkWrite: write }) }),
  }),
}));

import { requestLearningProjection, startLearningProjectionWorker } from "@backend/learning/projection";

it("shares in-flight drains and follows a full batch without the idle wait", async () => {
  vi.useFakeTimers();
  try {
    connect.mockResolvedValue({ query, release });
    const events = Array.from({ length: 20 }, (_, index) => ({
      id: String(index), attempt_id: String(index), revision: 1, payload: {},
    }));
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
      if (sql.includes("FROM learning_outbox_events")) return { rows: events.splice(0, 20) };
      return { rows: [] };
    });
    const first = requestLearningProjection();
    expect(requestLearningProjection()).toBe(first);
    expect(await first).toBe(20);
    expect(connect).toHaveBeenCalledTimes(1);

    events.push(...Array.from({ length: 20 }, (_, index) => ({
      id: "next-" + index, attempt_id: "next-" + index, revision: 1, payload: {},
    })));
    startLearningProjectionWorker();
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls.map(call => call[0].length)).toEqual([20, 20]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(connect).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(connect).toHaveBeenCalledTimes(3);

    // Mid-drain request wakes an idle worker in backlogDelayMs instead of waiting idleDelayMs.
    let releaseFirstWrite!: () => void;
    let firstWriteStarted!: () => void;
    const writeStarted = new Promise<void>(resolve => { firstWriteStarted = resolve; });
    const writeGate = new Promise<void>(resolve => { releaseFirstWrite = resolve; });
    write.mockImplementationOnce(() => {
      firstWriteStarted();
      return writeGate;
    });
    events.push({ id: "burst-1", attempt_id: "burst-1", revision: 1, payload: {} });
    const active = requestLearningProjection();
    await writeStarted;
    events.push({ id: "burst-2", attempt_id: "burst-2", revision: 1, payload: {} });
    expect(requestLearningProjection()).toBe(active);
    releaseFirstWrite();
    expect(await active).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).toHaveBeenCalledTimes(4);

    // A write failure stops the batch immediately so inFlight is not prolonged across all rows.
    write.mockRejectedValueOnce(new Error("mongo timeout"));
    events.push(
      { id: "fail-1", attempt_id: "fail-1", revision: 1, payload: {} },
      { id: "fail-2", attempt_id: "fail-2", revision: 1, payload: {} },
    );
    expect(await requestLearningProjection()).toBe(0);
    expect(write).toHaveBeenCalledTimes(5);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});
