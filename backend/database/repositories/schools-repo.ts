import { generatedSchool } from "../../lib/school-identity";
import type { IDatabaseDriver } from "../drivers/interface";
type Lookup = { code: string; resolve: (row: SchoolEntity | null) => void; reject: (error: unknown) => void };

import type {
  SchoolEntity,
  CohortBatchEntity,
  TutorEntity,
  CourseEntity,
  TrackEntity,
  CourseVideoEntity,
  VideoUploadEntity,
} from "../types";
import { PreSchemaValidator } from "../schema/validator";
import { dbRouter, type DatabaseRouter } from "../router/db-router";

export interface ISchoolsRepository {
  findByUid(schoolUid: string): Promise<SchoolEntity | null>;
  searchByNameOrAlias(query: string): Promise<SchoolEntity[]>;
  listAll(limit?: number): Promise<SchoolEntity[]>;
  listActive(limit?: number): Promise<SchoolEntity[]>;
  getBatch(batchId: string): Promise<CohortBatchEntity | null>;
  getTutor(tutorId: string): Promise<TutorEntity | null>;
  listAllTutors(): Promise<TutorEntity[]>;
  upsertSchool(school: SchoolEntity): Promise<void>;
  upsertBatch(batch: CohortBatchEntity): Promise<void>;
  upsertTutor(tutor: TutorEntity): Promise<void>;
  listBatchesByTutorId(tutorId: string): Promise<CohortBatchEntity[]>;
  listAllBatches(): Promise<CohortBatchEntity[]>;

  // Courses & Tracks by Student Grades
  getCourseById(courseId: string): Promise<CourseEntity | null>;
  getCoursesByGrade(grade: number): Promise<CourseEntity[]>;
  listAllCourses(trackId?: string): Promise<CourseEntity[]>;
  upsertCourse(course: Partial<CourseEntity>): Promise<void>;
  listAllTracks(): Promise<TrackEntity[]>;
  getTrackById(trackId: string): Promise<TrackEntity | null>;
  upsertTrack(track: TrackEntity): Promise<void>;

  // Real-time Course Video Management (Tutor uploads & Student sync)
  upsertCourseVideo(video: CourseVideoEntity): Promise<void>;
  getCourseVideos(courseId: string, batchId?: string): Promise<CourseVideoEntity[]>;
  getCourseVideoByWeek(courseId: string, weekNumber: number, batchId?: string): Promise<CourseVideoEntity | null>;
  getVideoUpload(id: string): Promise<VideoUploadEntity | null>;
  upsertVideoUpload(upload: VideoUploadEntity): Promise<void>;
}

/**
 * Pre-Schema Routed Schools Repository
 * Validates, normalizes, and routes school domain data to any database engine through the universal router.
 */
export class PreSchemaSchoolsRepository implements ISchoolsRepository {
  private router: DatabaseRouter;

  constructor(router: DatabaseRouter = dbRouter) {
    this.router = router;
  }

  private readonly lookups = new WeakMap<IDatabaseDriver, Lookup[]>();

  // Share one indexed read across a burst. Never share a transaction or cache an approval.
  private async flush(driver: IDatabaseDriver, group: Lookup[]) {
    if (this.lookups.get(driver) === group) this.lookups.delete(driver);
    const codes = [...new Set(group.map(item => item.code))];
    try {
      const rows = await driver.find<SchoolEntity>("schools",
        { schoolUid: codes.length === 1 ? codes[0] : { $in: codes } }, { limit: codes.length * 2 });
      if (rows.length === codes.length * 2 && codes.length > 1) {
        // Duplicate legacy codes could truncate other matches. Resolve separately in that case.
        await Promise.all(group.map(async item => item.resolve(await this.singleLookup(driver, item.code))));
        return;
      }
      const byCode = new Map<string, SchoolEntity | null>();
      for (const row of rows) byCode.set(row.schoolUid, byCode.has(row.schoolUid) ? null : row);
      for (const item of group) {
        const match = byCode.get(item.code);
        item.resolve(match && !generatedSchool(match) ? { ...match } : null);
      }
    } catch (error) { for (const item of group) item.reject(error); }
  }

  private async singleLookup(driver: IDatabaseDriver, code: string) {
    const rows = await driver.find<SchoolEntity>("schools", { schoolUid: code }, { limit: 2 });
    return rows.length === 1 && !generatedSchool(rows[0]!) ? rows[0]! : null;
  }

  async findByUid(schoolUid: string): Promise<SchoolEntity | null> {
    const normalizedUid = schoolUid.trim().toUpperCase();
    const driver = this.router.getDriverForDomain("schools");
    if (!("inTransaction" in driver) || driver.inTransaction) return this.singleLookup(driver, normalizedUid);
    return new Promise((resolve, reject) => {
      let group = this.lookups.get(driver);
      if (!group || group.length >= 50) {
        const pending: Lookup[] = [];
        this.lookups.set(driver, pending);
        setImmediate(() => void this.flush(driver, pending));
        group = pending;
      }
      group.push({ code: normalizedUid, resolve, reject });
    });
  }

  async searchByNameOrAlias(query: string): Promise<SchoolEntity[]> {
    const q = query.trim().toLowerCase();
    const all = await this.router.find<SchoolEntity>("schools", undefined, undefined, "schools");
    return all.filter(
      (s) => s.officialName.toLowerCase().includes(q) || s.city.toLowerCase().includes(q)
    );
  }

  async listAll(limit = 50): Promise<SchoolEntity[]> {
    return await this.router.find<SchoolEntity>("schools", undefined, { limit, sort: { createdAt: "desc" } }, "schools");
  }

  async listActive(limit = 50): Promise<SchoolEntity[]> {
    return await this.router.find<SchoolEntity>("schools", { status: "ACTIVE" }, { limit, sort: { createdAt: "desc" } }, "schools");
  }

  async getBatch(batchId: string): Promise<CohortBatchEntity | null> {
    return await this.router.get<CohortBatchEntity>("batches", batchId, "schools");
  }

  async getTutor(tutorId: string): Promise<TutorEntity | null> {
    return await this.router.get<TutorEntity>("tutors", tutorId, "schools");
  }

  async listAllTutors(): Promise<TutorEntity[]> {
    return await this.router.find<TutorEntity>("tutors", undefined, { exclude: ["photo"] }, "schools");
  }

  async upsertSchool(school: SchoolEntity): Promise<void> {
    // 1. Pre-Schema Validation & Normalization
    const valid = PreSchemaValidator.normalizeSchool(school);
    // 2. Routed Storage
    await this.router.upsert("schools", valid, "schools");
  }

  async upsertBatch(batch: CohortBatchEntity): Promise<void> {
    const valid = PreSchemaValidator.normalizeCohortBatch(batch);
    const school = await this.router.get<SchoolEntity>("schools", valid.schoolId, "schools");
    if (!school || school.id !== valid.schoolId || school.status !== "ACTIVE" || generatedSchool(school))
      throw new Error("An active registered school is required for batch provisioning.");
    const existing = await this.getBatch(valid.id);
    if (existing && (existing.schoolId !== valid.schoolId || existing.batchCode.trim().toUpperCase() !== valid.batchCode))
      throw new Error("Batch ID already belongs to another school or code.");
    const owners = await this.router.find<CohortBatchEntity>("batches", { batchCode: valid.batchCode }, { limit: 2 }, "schools");
    if (owners.some(row => row.id !== valid.id)) throw new Error("Batch code already exists.");
    valid.confirmedStudentsCount = existing?.confirmedStudentsCount ?? 0;
    await this.router.upsert("batches", valid, "schools");
  }

  async upsertTutor(tutor: TutorEntity): Promise<void> {
    const valid = PreSchemaValidator.normalizeTutor(tutor);
    await this.router.upsert("tutors", valid, "schools");
  }

  async listBatchesByTutorId(tutorId: string): Promise<CohortBatchEntity[]> {
    return this.router.find<CohortBatchEntity>("batches", { tutorId }, undefined, "schools");
  }

  async listAllBatches(): Promise<CohortBatchEntity[]> {
    return await this.router.find<CohortBatchEntity>("batches", undefined, { sort: { createdAt: "desc" } }, "schools");
  }

  async getCourseById(courseId: string): Promise<CourseEntity | null> {
    const normalized = courseId.trim().toLowerCase();
    const course = await this.router.get<CourseEntity>("courses", normalized, "schools");
    if (course) return course;
    const all = await this.listAllCourses();
    return all.find((c) => c.id.toLowerCase() === normalized) || null;
  }

  async getCoursesByGrade(grade: number): Promise<CourseEntity[]> {
    const numGrade = Number(grade);
    const all = await this.listAllCourses();
    return all.filter((c) => {
      if (c.targetGrades?.length) return c.targetGrades.includes(numGrade);
      return numGrade >= c.minGrade && numGrade <= c.maxGrade;
    });
  }

  async listAllCourses(trackId?: string): Promise<CourseEntity[]> {
    const filter: Record<string, unknown> = { status: "ACTIVE" };
    if (trackId) {
      filter.trackId = trackId.trim().toLowerCase();
    }
    return await this.router.find<CourseEntity>("courses", filter, { sort: { minGrade: "asc" } }, "schools");
  }

  async upsertCourse(course: CourseEntity): Promise<void> {
    const valid = PreSchemaValidator.normalizeCourse(course);
    await this.router.upsert("courses", valid, "schools");
  }

  async listAllTracks(): Promise<TrackEntity[]> {
    return await this.router.find<TrackEntity>("tracks", { status: "ACTIVE" }, undefined, "schools");
  }

  async getTrackById(trackId: string): Promise<TrackEntity | null> {
    const normalized = trackId.trim().toLowerCase();
    const track = await this.router.get<TrackEntity>("tracks", normalized, "schools");
    if (track) return track;
    const all = await this.listAllTracks();
    return all.find((t) => t.id === normalized || t.slug === normalized) || null;
  }

  async upsertTrack(track: TrackEntity): Promise<void> {
    const valid = PreSchemaValidator.normalizeTrack(track);
    await this.router.upsert("tracks", valid, "schools");
  }

  async upsertCourseVideo(video: CourseVideoEntity): Promise<void> {
    const videoId = video.id || `vid_${video.courseId}_w${video.weekNumber}`;
    const payload = {
      ...video,
      id: videoId,
      updatedAt: new Date(),
      createdAt: video.createdAt ? new Date(video.createdAt) : new Date(),
    };
    await this.router.upsert("course_videos", payload, "schools");

    // Synchronize videoUrl into thinkova_schools.courses weeklyPlan
    const course = await this.getCourseById(video.courseId);
    if (course && course.weeklyPlan && !video.batchId) {
      const updatedPlan = course.weeklyPlan.map((wp) =>
        wp.week === video.weekNumber
          ? {
              ...wp,
              videoUrl: video.videoUrl,
              recordingDuration: video.duration || wp.recordingDuration,
              uploadedAt: new Date(),
            }
          : wp
      );
      course.weeklyPlan = updatedPlan;
      await this.upsertCourse(course);
    }
  }

  async getCourseVideos(courseId: string, batchId?: string): Promise<CourseVideoEntity[]> {
    const all = await this.router.find<CourseVideoEntity>(
      "course_videos",
      { courseId },
      { sort: { weekNumber: "asc" } },
      "schools"
    );
    if (!batchId) return all;
    return all.filter((v) => !v.batchId || v.batchId === batchId);
  }

  async getCourseVideoByWeek(
    courseId: string,
    weekNumber: number,
    batchId?: string
  ): Promise<CourseVideoEntity | null> {
    const videos = await this.router.find<CourseVideoEntity>(
      "course_videos",
      { courseId, weekNumber: Number(weekNumber) },
      undefined,
      "schools"
    );
    if (videos.length === 0) return null;
    if (batchId) {
      const batchMatch = videos.find((v) => v.batchId === batchId);
      if (batchMatch) return batchMatch;
    }
    const courseWideMatch = videos.find((v) => !v.batchId);
    return courseWideMatch || null;
  }

  async getVideoUpload(id: string): Promise<VideoUploadEntity | null> {
    return this.router.get<VideoUploadEntity>("video_uploads", id, "schools");
  }

  async upsertVideoUpload(upload: VideoUploadEntity): Promise<void> {
    await this.router.upsert("video_uploads", upload, "schools");
  }
}
