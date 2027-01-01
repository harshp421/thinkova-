import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { dbManager, dbRouter } from "@backend/database/client";
import { learningPoolConfig } from "@backend/learning/repository";
import { roster } from "@backend/lib/portfolios";
import { jobCatalog } from "@backend/cron/catalog";
import { preAggregators } from "@backend/aggregators";
import { classReminderJob } from "@backend/jobs/class-reminder-job";
import { GET as getTutorBatches } from "@backend/app/api/tutor/batches/route";
import { GET as getPortfolios } from "@backend/app/api/tutor/portfolios/route";
import { SESSION_COOKIE_NAME, createSessionToken } from "@backend/lib/auth-session";
import { Preview } from "../frontend/src/components/tutor/CourseEditor";
import { level } from "@shared/lib/course-builder";

describe("Capacity bottleneck fixes", () => {
  beforeEach(() => {
    dbManager.memory.clearAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("1. Parameterizes PG learning pool with raised default (20) and validates bounds", () => {
    vi.stubEnv("LEARNING_POOL_MAX", "");
    delete process.env.LEARNING_POOL_MAX;
    delete process.env.LEARNING_POOL_CONNECTION_TIMEOUT_MS;

    expect(learningPoolConfig()).toEqual({
      max: 20,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30_000,
    });

    vi.stubEnv("LEARNING_POOL_MAX", "32");
    vi.stubEnv("LEARNING_POOL_CONNECTION_TIMEOUT_MS", "8000");
    expect(learningPoolConfig()).toEqual({
      max: 32,
      connectionTimeoutMillis: 8000,
      idleTimeoutMillis: 30_000,
    });

    vi.stubEnv("LEARNING_POOL_MAX", "0");
    expect(() => learningPoolConfig()).toThrow("Invalid LEARNING_POOL_MAX");

    vi.stubEnv("LEARNING_POOL_MAX", "150");
    expect(() => learningPoolConfig()).toThrow("Invalid LEARNING_POOL_MAX");

    vi.stubEnv("LEARNING_POOL_MAX", "20");
    vi.stubEnv("LEARNING_POOL_CONNECTION_TIMEOUT_MS", "500");
    expect(() => learningPoolConfig()).toThrow("Invalid LEARNING_POOL_CONNECTION_TIMEOUT_MS");
  });

  it("2. Excludes inline base64 tutor photos on overview and listAllTutors hot reads", async () => {
    const now = new Date();
    const bigPhoto = "data:image/jpeg;base64," + "A".repeat(1024);

    await dbManager.commerce.upsertUser({
      id: "admin_1",
      fullName: "Admin User",
      username: "admin",
      email: "admin@example.test",
      phone: "9990001111",
      passwordHash: "hash",
      role: "SUPER_ADMIN",
      isPhoneVerified: true,
      isEmailVerified: true,
      consentTimestamp: now,
      createdAt: now,
    });
    await dbRouter.upsert("schools", {
      id: "sch_1",
      schoolUid: "SCH-1",
      officialName: "Beacon Academy",
      city: "Pune",
      status: "ACTIVE",
      createdAt: now,
    }, "schools");
    await dbRouter.upsert("tutors", {
      id: "tut_1",
      userId: "usr_tut_1",
      fullName: "Asha Tutor",
      email: "asha@example.test",
      backgroundVerified: true,
      status: "ACTIVE",
      photo: bigPhoto,
      createdAt: now,
    }, "schools");
    await dbRouter.upsert("courses", {
      id: "ai-study-helper",
      title: "AI for Young Creators",
      trackId: "ai",
      status: "ACTIVE",
      createdAt: now,
    }, "schools");
    await dbRouter.upsert("batches", {
      id: "batch_1",
      batchCode: "BEACON-01",
      schoolId: "sch_1",
      tutorId: "tut_1",
      status: "ACTIVE",
      createdAt: now,
    }, "schools");
    await dbRouter.upsert("batch_course_assignments", {
      id: "bca_1",
      batchId: "batch_1",
      courseId: "ai-study-helper",
      status: "ACTIVE",
    }, "schools");

    const tutors = await dbManager.schools.listAllTutors();
    expect(tutors).toHaveLength(1);
    expect((tutors[0] as unknown as Record<string, unknown>).photo).toBeUndefined();

    const findSpy = vi.spyOn(dbRouter, "find");
    const token = await createSessionToken({
      userId: "admin_1",
      role: "SUPER_ADMIN",
      fullName: "Admin User",
      email: "admin@example.test",
      username: "admin",
    });
    const req = new NextRequest("http://localhost:4000/api/tutor/batches?view=overview", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });
    const res = await getTutorBatches(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.offerings).toHaveLength(1);
    expect(body.offerings[0].tutorName).toBe("Asha Tutor");

    const tutorFindCall = findSpy.mock.calls.find(
      ([collection, , , domain]) => collection === "tutors" && domain === "schools",
    );
    expect(tutorFindCall?.[2]).toEqual({ exclude: ["photo"] });
  });

  it("3. Projects only the requested portfolio attachment with $elemMatch on GET ?file=...", async () => {
    const now = new Date();
    await dbManager.commerce.upsertUser({
      id: "admin_p",
      fullName: "Admin Portfolio",
      username: "adminp",
      email: "adminp@example.test",
      phone: "9990002222",
      passwordHash: "hash",
      role: "SUPER_ADMIN",
      isPhoneVerified: true,
      isEmailVerified: true,
      consentTimestamp: now,
      createdAt: now,
    });
    const token = await createSessionToken({
      userId: "admin_p",
      role: "SUPER_ADMIN",
      fullName: "Admin Portfolio",
      email: "adminp@example.test",
      username: "adminp",
    });

    const findOneSpy = vi.fn().mockResolvedValue({
      files: [
        {
          id: "file_target",
          name: "project.pdf",
          type: "application/pdf",
          data: Buffer.from("%PDF-1.4").toString("base64"),
        },
      ],
    });

    const fakeSchoolsDb = {
      collection(name: string) {
        if (name === "schools") return { distinct: async () => [] };
        if (name === "batches") {
          return { find: () => ({ toArray: async () => [{ id: "b1", batchCode: "B-1" }] }) };
        }
        if (name === "batch_course_assignments") {
          return { find: () => ({ toArray: async () => [{ batchId: "b1", courseId: "c1", status: "ACTIVE" }] }) };
        }
        if (name === "courses") {
          return { find: () => ({ toArray: async () => [{ id: "c1", title: "AI", status: "ACTIVE" }] }) };
        }
        return { find: () => ({ toArray: async () => [] }), findOne: async () => null };
      },
    };
    const fakeCommerceDb = {
      collection(name: string) {
        if (name === "enrollments") {
          return {
            distinct: async () => ["b1"],
            find: () => ({
              sort: () => ({
                toArray: async () => [
                  { id: "t1", studentId: "s1", courseId: "c1", cohortBatchId: "b1", enrolledAt: now },
                ],
              }),
            }),
          };
        }
        if (name === "students") {
          return { find: () => ({ toArray: async () => [{ id: "s1", fullName: "Learner 1" }] }) };
        }
        if (name === "build_submissions") {
          return { createIndexes: async () => [], findOne: findOneSpy };
        }
        return { find: () => ({ toArray: async () => [] }) };
      },
    };

    const realGetDriver = dbRouter.getDriverForDomain.bind(dbRouter);
    let authDone = false;
    vi.spyOn(dbRouter, "getDriverForDomain").mockImplementation((domain) => {
      if (!authDone) return realGetDriver(domain);
      const db = domain === "schools" ? fakeSchoolsDb : fakeCommerceDb;
      return {
        dialect: "mongodb",
        withDatabase: async <T>(fn: (d: typeof db) => Promise<T>) => fn(db),
        transaction: async <T>(fn: () => Promise<T>) => fn(),
      } as never;
    });

    // Warm up session verification using real memory driver first, then switch to fake mongo
    const origGet = dbRouter.get.bind(dbRouter);
    vi.spyOn(dbRouter, "get").mockImplementation(async (col, id, dom) => {
      const res = await origGet(col, id, dom);
      if (col === "users") authDone = true;
      return res;
    });

    const req = new NextRequest(
      "http://localhost:4000/api/tutor/portfolios?batchId=b1&studentId=s1&termId=t1&taskId=task1&version=1&file=file_target",
      { headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` } },
    );
    const res = await getPortfolios(req);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("%PDF-1.4");
    expect(findOneSpy).toHaveBeenCalledWith(
      expect.objectContaining({ "files.id": "file_target" }),
      { projection: { _id: 0, files: { $elemMatch: { id: "file_target" } } } },
    );
  });

  it("4. Schedules every cron catalog job explicitly with jobId in vercel.json", () => {
    const raw = fs.readFileSync(path.join(process.cwd(), "vercel.json"), "utf-8");
    const parsed = JSON.parse(raw) as { crons: Array<{ path: string; schedule: string }> };
    expect(Array.isArray(parsed.crons)).toBe(true);

    const catalogIds = new Set(jobCatalog.map((job) => job.id));
    const scheduledIds = new Set<string>();

    for (const entry of parsed.crons) {
      const url = new URL(entry.path, "https://thinkova.ai");
      expect(url.pathname).toBe("/api/cron");
      expect(url.searchParams.get("run")).toBe("true");
      const jobId = url.searchParams.get("jobId");
      expect(jobId, `Missing jobId in vercel.json path: ${entry.path}`).toBeTruthy();
      expect(catalogIds.has(jobId!), `Unknown jobId in vercel.json: ${jobId}`).toBe(true);
      scheduledIds.add(jobId!);
    }

    expect(scheduledIds).toEqual(catalogIds);
  });

  it("5. Batches classReminders aggregator lookups without per-learner DB calls and configures extended timeout", async () => {
    const now = new Date();
    await dbRouter.upsert("schools", {
      id: "sch_1",
      schoolUid: "SCH-1",
      officialName: "Test School",
      city: "Pune",
      status: "ACTIVE",
      createdAt: now,
    }, "schools");
    await dbRouter.upsert("courses", {
      id: "ai-study-helper",
      title: "AI for Young Creators",
      trackId: "ai",
      status: "ACTIVE",
      weeklyPlan: [{ week: 1, title: "Intro to AI", subtitle: "Bring laptop" }],
      createdAt: now,
    }, "schools");

    for (const b of [1, 2]) {
      await dbRouter.upsert("tutors", {
        id: `tut_${b}`,
        fullName: `Tutor ${b}`,
        email: `tut${b}@example.test`,
        status: "ACTIVE",
        photo: "data:image/png;base64,HUGE",
        createdAt: now,
      }, "schools");
      await dbRouter.upsert("batches", {
        id: `batch_${b}`,
        batchCode: `BATCH-${b}`,
        schoolId: "sch_1",
        tutorId: `tut_${b}`,
        dayOfWeek: "Saturday",
        startTime: "10:00",
        endTime: "11:30",
        status: "ACTIVE",
        createdAt: now,
      }, "schools");
    }

    for (const i of [1, 2, 3, 4]) {
      await dbManager.commerce.upsertUser({
        id: `parent_${i}`,
        fullName: `Parent ${i}`,
        username: `p${i}`,
        email: `p${i}@example.test`,
        phone: `987654321${i}`,
        passwordHash: "hash",
        role: "PARENT",
        isPhoneVerified: true,
        isEmailVerified: true,
        consentTimestamp: now,
        createdAt: now,
      });
      await dbRouter.upsert("students", {
        id: `std_${i}`,
        parentUserId: `parent_${i}`,
        fullName: `Student ${i}`,
        grade: 6,
        createdAt: now,
      }, "commerce");
      await dbRouter.upsert("enrollments", {
        id: `enr_${i}`,
        studentId: `std_${i}`,
        courseId: "ai-study-helper",
        cohortBatchId: i % 2 === 0 ? "batch_2" : "batch_1",
        status: i === 4 ? "DROPPED" : "ENROLLED",
        enrolledAt: now,
      }, "commerce");
    }

    const getBatchSpy = vi.spyOn(dbManager.schools, "getBatch");
    const getCourseSpy = vi.spyOn(dbManager.schools, "getCourseById");
    const getTutorSpy = vi.spyOn(dbManager.schools, "getTutor");

    const res = await preAggregators.classReminders("all");
    expect(res.count).toBe(3);
    expect(res.data.map((r) => r.studentId).sort()).toEqual(["std_1", "std_2", "std_3"]);
    expect(getBatchSpy).not.toHaveBeenCalled();
    expect(getCourseSpy).not.toHaveBeenCalled();
    expect(getTutorSpy).not.toHaveBeenCalled();
    expect(classReminderJob.timeoutMs).toBeGreaterThanOrEqual(180_000);
  });
});

describe("Production audit fixes (M1, M2, m6)", () => {
  beforeEach(() => {
    dbManager.memory.clearAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("M1: excludes generated partner-school batches from admin/tutor portfolio pickers while keeping historical student access", async () => {
    const schoolsDocs = [
      { id: "sch_partner school", schoolUid: "PARTNER SCHOOL", officialName: "Partner School (PARTNER SCHOOL)" },
      { id: "sch_partner_school", schoolUid: "PARTNER SCHOOL", officialName: "Partner School (PARTNER SCHOOL)" },
      { id: "sch_real", schoolUid: "REAL-01", officialName: "Greenwood Academy" },
    ];
    const batchDocs = [
      { id: "batch_partner school_01", batchCode: "BATCH-PARTNER SCHOOL-01", schoolId: "sch_partner school", tutorId: "tut_1" },
      { id: "batch_partner_school_01", batchCode: "BATCH-PARTNER SCHOOL-01", schoolId: "sch_partner_school", tutorId: "tut_1" },
      { id: "batch_real_01", batchCode: "REAL-AI-01", schoolId: "sch_real", tutorId: "tut_1" },
    ];

    const fakeSchoolsDb = {
      collection(name: string) {
        if (name === "schools") {
          return {
            distinct: async () =>
              schoolsDocs
                .filter((s) => s.officialName === `Partner School (${s.schoolUid})`)
                .map((s) => s.id),
          };
        }
        if (name === "batches") {
          return {
            find(query: Record<string, unknown>) {
              const excluded = new Set<string>(
                ((query.schoolId as { $nin?: string[] } | undefined)?.$nin ?? []),
              );
              const allowedIds = (query.id as { $in?: string[] } | string | undefined);
              const rows = batchDocs.filter((b) => {
                if (excluded.has(b.schoolId)) return false;
                if (typeof allowedIds === "string" && b.id !== allowedIds) return false;
                if (allowedIds && typeof allowedIds === "object" && Array.isArray(allowedIds.$in)) {
                  if (!allowedIds.$in.includes(b.id)) return false;
                }
                return true;
              });
              return { toArray: async () => rows };
            },
          };
        }
        if (name === "batch_course_assignments") {
          return {
            find: () => ({
              toArray: async () => [{ batchId: "batch_partner_school_01", courseId: "ai-1", status: "ACTIVE" }],
            }),
          };
        }
        if (name === "courses") {
          return {
            find: () => ({
              toArray: async () => [{ id: "ai-1", title: "AI for Young Creators", status: "ACTIVE" }],
            }),
          };
        }
        return { find: () => ({ toArray: async () => [] }), findOne: async () => null };
      },
    };

    const fakeCommerceDb = {
      collection(name: string) {
        if (name === "enrollments") {
          return {
            distinct: async () => ["batch_partner_school_01"],
            find: () => ({
              sort: () => ({
                toArray: async () => [
                  {
                    id: "enr_hist_1",
                    studentId: "std_hist_1",
                    courseId: "ai-1",
                    cohortBatchId: "batch_partner_school_01",
                    enrolledAt: new Date("2026-01-01T00:00:00Z"),
                  },
                ],
              }),
            }),
          };
        }
        if (name === "students") {
          return {
            find: () => ({
              toArray: async () => [{ id: "std_hist_1", fullName: "Historical Student" }],
            }),
          };
        }
        return { find: () => ({ toArray: async () => [] }) };
      },
    };

    const fakeSchoolsDriver = {
      dialect: "mongodb",
      withDatabase: async <T>(fn: (db: typeof fakeSchoolsDb) => Promise<T>) => fn(fakeSchoolsDb),
      transaction: async <T>(fn: () => Promise<T>) => fn(),
    };
    const fakeCommerceDriver = {
      dialect: "mongodb",
      withDatabase: async <T>(fn: (db: typeof fakeCommerceDb) => Promise<T>) => fn(fakeCommerceDb),
      transaction: async <T>(fn: () => Promise<T>) => fn(),
    };

    vi.spyOn(dbRouter, "getDriverForDomain").mockImplementation((domain) =>
      (domain === "schools" ? fakeSchoolsDriver : fakeCommerceDriver) as never,
    );

    const picker = await roster({});
    expect(picker.batches).toEqual([{ id: "batch_real_01", batchCode: "REAL-AI-01" }]);

    const studentView = await roster({ studentId: "std_hist_1" });
    expect(studentView.batches).toEqual([
      { id: "batch_partner_school_01", batchCode: "BATCH-PARTNER SCHOOL-01" },
    ]);
    expect(studentView.terms).toHaveLength(1);
    expect(studentView.terms[0]?.studentName).toBe("Historical Student");
  });

  it("M2: loads multi-student batch roster via batched queries without per-student N+1 lookups", async () => {
    const now = new Date();
    await dbRouter.upsert("schools", {
      id: "sch_1",
      schoolUid: "SCH-1",
      officialName: "Orion Public School",
      city: "Pune",
      status: "ACTIVE",
      createdAt: now,
    }, "schools");
    await dbRouter.upsert("tutors", {
      id: "tut_1",
      userId: "usr_tutor_1",
      fullName: "Priya Tutor",
      email: "tutor@example.test",
      backgroundVerified: true,
      status: "ACTIVE",
      createdAt: now,
    }, "schools");
    await dbRouter.upsert("courses", {
      id: "course_ai",
      title: "AI for Young Creators",
      trackId: "ai",
      status: "ACTIVE",
      createdAt: now,
    }, "schools");
    await dbRouter.upsert("batches", {
      id: "batch_1",
      batchCode: "ORION-AI-01",
      schoolId: "sch_1",
      tutorId: "tut_1",
      status: "ACTIVE",
      createdAt: now,
    }, "schools");
    await dbRouter.upsert("batch_course_assignments", {
      id: "bca_1",
      batchId: "batch_1",
      courseId: "course_ai",
      status: "ACTIVE",
    }, "schools");

    for (const idx of [1, 2, 3]) {
      await dbManager.commerce.upsertUser({
        id: `parent_${idx}`,
        fullName: `Parent ${idx}`,
        username: `parent${idx}`,
        email: `parent${idx}@example.test`,
        phone: `999000000${idx}`,
        passwordHash: "hash",
        role: "PARENT",
        isPhoneVerified: true,
        isEmailVerified: true,
        consentTimestamp: now,
        createdAt: now,
      });
      await dbRouter.upsert("students", {
        id: `student_${idx}`,
        parentUserId: `parent_${idx}`,
        fullName: `Learner ${idx}`,
        grade: 6,
        createdAt: now,
      }, "commerce");
      await dbRouter.upsert("enrollments", {
        id: `enr_${idx}`,
        studentId: `student_${idx}`,
        courseId: "course_ai",
        cohortBatchId: "batch_1",
        status: "ENROLLED",
        enrolledAt: now,
      }, "commerce");
      await dbRouter.upsert("course_progress", {
        id: `prog_${idx}`,
        enrollmentId: `enr_${idx}`,
        studentId: `student_${idx}`,
        courseId: "course_ai",
        courseTitle: "AI for Young Creators",
        completionPercentage: idx * 25,
        milestones: [{ weekNumber: 1, title: "Intro", completed: true }],
      }, "commerce");
    }

    const getStudentSpy = vi.spyOn(dbManager.commerce, "getStudentById");
    const getUserSpy = vi.spyOn(dbManager.commerce, "getUserById");

    await dbManager.commerce.upsertUser({
      id: "usr_tutor_1",
      fullName: "Priya Tutor",
      username: "priya",
      email: "tutor@example.test",
      phone: "9990000000",
      passwordHash: "hash",
      role: "TUTOR",
      isPhoneVerified: true,
      isEmailVerified: true,
      consentTimestamp: now,
      createdAt: now,
    });

    const token = await createSessionToken({
      userId: "usr_tutor_1",
      role: "TUTOR",
      tutorProfileId: "tut_1",
      fullName: "Priya Tutor",
      email: "tutor@example.test",
      username: "priya",
    });

    const req = new NextRequest("http://localhost:4000/api/tutor/batches?batchId=batch_1", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });
    const res = await getTutorBatches(req);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.success).toBe(true);
    expect(body.roster).toHaveLength(3);
    expect(body.roster.map((r: { parentEmail?: string }) => r.parentEmail)).toEqual([
      "parent1@example.test",
      "parent2@example.test",
      "parent3@example.test",
    ]);
    expect(body.roster.map((r: { progress?: { percent: number } }) => r.progress?.percent)).toEqual([
      25, 50, 75,
    ]);
    expect(getStudentSpy).not.toHaveBeenCalled();
    expect(getUserSpy).not.toHaveBeenCalled();
  });

  it("m6: renders singular lesson and retry copy in course preview", () => {
    const singleLevel = level();
    singleLevel.title = "Foundations";
    singleLevel.opens = 1;
    singleLevel.retries = 1;

    const html = renderToStaticMarkup(
      createElement(Preview, {
        row: {
          id: "draft_1",
          status: "Draft",
          revision: 1,
          updatedAt: new Date().toISOString(),
          data: {
            title: "Single Level Course",
            trackId: "ai",
            grades: [5],
            summary: "Intro",
            price: 1999,
            split: false,
            first: 0,
            second: 0,
            levels: [singleLevel],
          },
        },
      }),
    );

    expect(html).toContain("Test after 1 lesson");
    expect(html).toContain("1 retry");
    expect(html).not.toContain("1 lessons");
    expect(html).not.toContain("1 retries");
  });
});
