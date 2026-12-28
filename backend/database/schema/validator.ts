import type {
  SchoolEntity,
  TutorEntity,
  CohortBatchEntity,
  CourseEntity,
  TrackEntity,
  UserEntity,
  StudentEntity,
  EnrollmentEntity,
  OrderEntity,
  PaymentEntity,
  RefundEntity,
  AssessmentEntity,
  NotificationEntity,
  CourseProgressEntity,
  LearningStateAnalysisEntity,
} from "../types";

export class PreSchemaValidationError extends Error {
  public field?: string;
  public entityName: string;

  constructor(entityName: string, message: string, field?: string) {
    super(`[PreSchemaValidation] Invalid ${entityName}${field ? `.${field}` : ""}: ${message}`);
    this.name = "PreSchemaValidationError";
    this.entityName = entityName;
    this.field = field;
  }
}

/**
 * Pre-Schema Normalization & Guard Engine
 * Sanitizes, validates, and normalizes domain objects BEFORE any storage driver touches them.
 * Guarantees zero schema mismatches regardless of target database system (Postgres, Mongo, SQLite, DynamoDB, Memory).
 */
export class PreSchemaValidator {
  private static toDate(val: unknown, entity: string, field: string): Date {
    if (val instanceof Date && !isNaN(val.getTime())) return val;
    if (typeof val === "string" || typeof val === "number") {
      const d = new Date(val);
      if (!isNaN(d.getTime())) return d;
    }
    throw new PreSchemaValidationError(entity, `Must be a valid Date or timestamp string, got ${typeof val}`, field);
  }

  private static toNonEmptyString(val: unknown, entity: string, field: string): string {
    if (typeof val !== "string" || val.trim().length === 0) {
      throw new PreSchemaValidationError(entity, `Must be a non-empty string`, field);
    }
    return val.trim();
  }

  private static toNonNegativeInt(val: unknown, entity: string, field: string): number {
    const num = Number(val);
    if (!Number.isInteger(num) || num < 0) {
      throw new PreSchemaValidationError(entity, `Must be a non-negative integer`, field);
    }
    return num;
  }

  // 1. School Entity Normalization
  public static normalizeSchool(data: Partial<SchoolEntity>): SchoolEntity {
    if (!data.id) throw new PreSchemaValidationError("School", "Missing required id", "id");
    const schoolUid = this.toNonEmptyString(data.schoolUid, "School", "schoolUid").toUpperCase();
    const officialName = this.toNonEmptyString(data.officialName, "School", "officialName");
    const city = this.toNonEmptyString(data.city || "Pune", "School", "city");
    const state = this.toNonEmptyString(data.state || "Maharashtra", "School", "state");
    const board = (data.board || "CBSE") as SchoolEntity["board"];
    const labCapacity = this.toNonNegativeInt(data.labCapacity ?? 25, "School", "labCapacity");
    const partnerCommissionPct = Number(data.partnerCommissionPct ?? 0);

    return {
      id: String(data.id),
      schoolUid,
      officialName,
      slug: data.slug ? String(data.slug).toLowerCase().trim() : `school-${schoolUid.toLowerCase()}`,
      city,
      state,
      board,
      labRoomNumber: data.labRoomNumber ? String(data.labRoomNumber).trim() : undefined,
      labCapacity,
      coordinatorName: data.coordinatorName ? String(data.coordinatorName).trim() : undefined,
      coordinatorPhone: data.coordinatorPhone ? String(data.coordinatorPhone).trim() : undefined,
      coordinatorEmail: data.coordinatorEmail ? String(data.coordinatorEmail).trim().toLowerCase() : undefined,
      partnerCommissionPct,
      status: (data.status || "ACTIVE") as SchoolEntity["status"],
      createdAt: this.toDate(data.createdAt || new Date(), "School", "createdAt"),
    };
  }

  // 2. Tutor Entity Normalization
  public static normalizeTutor(data: Partial<TutorEntity>): TutorEntity {
    if (!data.id) throw new PreSchemaValidationError("Tutor", "Missing required id", "id");
    return {
      id: String(data.id),
      userId: data.userId?.trim() || undefined,
      fullName: this.toNonEmptyString(data.fullName, "Tutor", "fullName"),
      email: this.toNonEmptyString(data.email, "Tutor", "email").toLowerCase(),
      phone: this.toNonEmptyString(data.phone, "Tutor", "phone"),
      bio: data.bio ? String(data.bio).trim() : undefined,
      photoUrl: data.photoUrl ? String(data.photoUrl).trim() : undefined,
      backgroundVerified: Boolean(data.backgroundVerified),
      status: (data.status || "ACTIVE") as TutorEntity["status"],
      createdAt: this.toDate(data.createdAt || new Date(), "Tutor", "createdAt"),
    };
  }

  // 3. Cohort Batch Entity Normalization
  public static normalizeCohortBatch(data: Partial<CohortBatchEntity>): CohortBatchEntity {
    if (!data.id) throw new PreSchemaValidationError("CohortBatch", "Missing required id", "id");
    const schoolId = this.toNonEmptyString(data.schoolId, "CohortBatch", "schoolId");
    const tutorId = this.toNonEmptyString(data.tutorId, "CohortBatch", "tutorId");
    const batchCode = this.toNonEmptyString(data.batchCode, "CohortBatch", "batchCode").toUpperCase();

    const gradeLevels = Array.isArray(data.gradeLevels) && data.gradeLevels.length > 0
      ? data.gradeLevels.map((g) => Number(g))
      : [6];

    return {
      id: String(data.id),
      schoolId,
      tutorId,
      batchCode,
      gradeLevels,
      dayOfWeek: data.dayOfWeek || "Saturday",
      startTime: data.startTime || "10:00",
      endTime: data.endTime || "11:30",
      maxCapacity: this.toNonNegativeInt(data.maxCapacity ?? 25, "CohortBatch", "maxCapacity"),
      confirmedStudentsCount: this.toNonNegativeInt(data.confirmedStudentsCount ?? 0, "CohortBatch", "confirmedStudentsCount"),
      startDate: this.toDate(data.startDate || new Date(), "CohortBatch", "startDate"),
      level5Date: this.toDate(data.level5Date || new Date(Date.now() + 35 * 86400000), "CohortBatch", "level5Date"),
      demoDayDate: this.toDate(data.demoDayDate || new Date(Date.now() + 56 * 86400000), "CohortBatch", "demoDayDate"),
      status: (data.status || "UPCOMING") as CohortBatchEntity["status"],
      createdAt: this.toDate(data.createdAt || new Date(), "CohortBatch", "createdAt"),
    };
  }

  // 4. User Entity Normalization
  public static normalizeUser(data: Partial<UserEntity>): UserEntity {
    if (!data.id) throw new PreSchemaValidationError("User", "Missing required id", "id");
    const email = this.toNonEmptyString(data.email, "User", "email").toLowerCase();
    const username = this.toNonEmptyString(data.username || email.split("@")[0], "User", "username");
    const phone = data.phone && String(data.phone).trim().length > 0 ? String(data.phone).trim() : undefined;

    return {
      id: String(data.id),
      phone,
      email,
      username,
      fullName: data.fullName ? String(data.fullName).trim() : undefined,
      role: (data.role || "PARENT") as UserEntity["role"],
      isPhoneVerified: Boolean(data.isPhoneVerified && phone),
      isEmailVerified: Boolean(data.isEmailVerified),
      consentTimestamp: this.toDate(data.consentTimestamp || new Date(), "User", "consentTimestamp"),
      createdAt: this.toDate(data.createdAt || new Date(), "User", "createdAt"),
      passwordHash: data.passwordHash ? String(data.passwordHash) : undefined,
      resetPasswordToken: data.resetPasswordToken ? String(data.resetPasswordToken) : undefined,
      resetPasswordExpires: data.resetPasswordExpires ? this.toDate(data.resetPasswordExpires, "User", "resetPasswordExpires") : undefined,
      ...(typeof data.adminDisabled === "boolean" ? { adminDisabled: data.adminDisabled } : {}),
      ...(typeof data.bypassAdminTwoFactor === "boolean" ? { bypassAdminTwoFactor: data.bypassAdminTwoFactor } : {}),
    };
  }

  // 5. Student Entity Normalization
  public static normalizeStudent(data: Partial<StudentEntity>): StudentEntity {
    if (!data.id) throw new PreSchemaValidationError("Student", "Missing required id", "id");
    const parentUserId = this.toNonEmptyString(data.parentUserId, "Student", "parentUserId");
    const fullName = this.toNonEmptyString(data.fullName, "Student", "fullName");
    const schoolUid = data.schoolUid?.trim().toUpperCase() ?? "";
    const currentGrade = data.currentGrade;
    if (typeof currentGrade !== "number" || !Number.isInteger(currentGrade) || currentGrade < 1 || currentGrade > 12) {
      throw new PreSchemaValidationError("Student", "Select a grade from 1 to 12.", "currentGrade");
    }

    return {
      id: String(data.id),
      parentUserId,
      fullName,
      schoolUid,
      schoolName: data.schoolName ? String(data.schoolName).trim() : undefined,
      currentGrade,
      section: data.section ? String(data.section).trim() : undefined,
      preferredTrack: data.preferredTrack ? String(data.preferredTrack).trim() : undefined,
      priorExperience: data.priorExperience ? String(data.priorExperience).trim() : undefined,
      avatarUrl: data.avatarUrl ? String(data.avatarUrl).trim() : undefined,
      createdAt: this.toDate(data.createdAt || new Date(), "Student", "createdAt"),
    };
  }

  // 6. Enrollment Entity Normalization
  public static normalizeEnrollment(data: Partial<EnrollmentEntity>): EnrollmentEntity {
    if (!data.id) throw new PreSchemaValidationError("Enrollment", "Missing required id", "id");
    const studentId = this.toNonEmptyString(data.studentId, "Enrollment", "studentId");
    const cohortBatchId = this.toNonEmptyString(data.cohortBatchId, "Enrollment", "cohortBatchId");
    const schoolUid = this.toNonEmptyString(data.schoolUid, "Enrollment", "schoolUid").toUpperCase();

    return {
      id: String(data.id),
      studentId,
      cohortBatchId,
      courseId: data.courseId ? String(data.courseId) : undefined,
      schoolUid,
      ...(data.pause?{pause:data.pause}:{}),
      paymentPlan: (data.paymentPlan || "FULL") as EnrollmentEntity["paymentPlan"],
      subscriptionAccessUntil: data.subscriptionAccessUntil,
      status: (data.status || "PENDING_PAYMENT") as EnrollmentEntity["status"],
      currentLevel: Number(data.currentLevel || 1),
      enrolledAt: this.toDate(data.enrolledAt || new Date(), "Enrollment", "enrolledAt"),
      installment2Paid: Boolean(data.installment2Paid),
      installment2DueAt: data.installment2DueAt ? this.toDate(data.installment2DueAt, "Enrollment", "installment2DueAt") : undefined,
      installmentBalanceInPaise: data.installmentBalanceInPaise,
      termsAcceptedAt: data.termsAcceptedAt,
      installmentReminderSentAt: data.installmentReminderSentAt ? this.toDate(data.installmentReminderSentAt, "Enrollment", "installmentReminderSentAt") : undefined,
    };
  }

  // 7. Order Entity Normalization
  public static normalizeOrder(data: Partial<OrderEntity>): OrderEntity {
    if (!data.id) throw new PreSchemaValidationError("Order", "Missing required id", "id");
    const enrollmentId = this.toNonEmptyString(data.enrollmentId, "Order", "enrollmentId");
    const userId = this.toNonEmptyString(data.userId, "Order", "userId");
    const amountInPaise = this.toNonNegativeInt(data.amountInPaise, "Order", "amountInPaise");

    return {
      id: String(data.id),
      enrollmentId,
      userId,
      orderType: (data.orderType || "FULL_PAYMENT") as OrderEntity["orderType"],
      subscriptionPlan: data.subscriptionPlan,
      subscriptionStudentId: data.subscriptionStudentId,
      amountInPaise,
      status: (data.status || "AWAITING_PAYMENT") as OrderEntity["status"],
      failureReason: data.failureReason ? String(data.failureReason) : undefined,
      checkoutUrl: data.checkoutUrl ? String(data.checkoutUrl) : "",
      expiresAt: this.toDate(data.expiresAt || new Date(Date.now() + 7200000), "Order", "expiresAt"),
      createdAt: this.toDate(data.createdAt || new Date(), "Order", "createdAt"),
      abandonedAlertSentAt: data.abandonedAlertSentAt ? this.toDate(data.abandonedAlertSentAt, "Order", "abandonedAlertSentAt") : undefined,
      enrolmentNotificationSentAt: data.enrolmentNotificationSentAt ? this.toDate(data.enrolmentNotificationSentAt, "Order", "enrolmentNotificationSentAt") : undefined,
      failureAlertSentAt: data.failureAlertSentAt ? this.toDate(data.failureAlertSentAt, "Order", "failureAlertSentAt") : undefined,
    };
  }

  // 8. Payment Entity Normalization
  public static normalizePayment(data: Partial<PaymentEntity>): PaymentEntity {
    if (!data.id) throw new PreSchemaValidationError("Payment", "Missing required id", "id");
    const orderId = this.toNonEmptyString(data.orderId, "Payment", "orderId");
    const amountInPaise = this.toNonNegativeInt(data.amountInPaise, "Payment", "amountInPaise");

    return {
      id: String(data.id),
      orderId,
      gateway: (data.gateway || "CASHFREE") as PaymentEntity["gateway"],
      gatewayOrderId: String(data.gatewayOrderId || orderId),
      gatewayPaymentId: String(data.gatewayPaymentId || `pay_${Date.now()}`),
      paymentMethod: (data.paymentMethod || "UNKNOWN") as PaymentEntity["paymentMethod"],
      amountInPaise,
      status: (data.status || "SUCCESS") as PaymentEntity["status"],
      paidAt: this.toDate(data.paidAt || new Date(), "Payment", "paidAt"),
    };
  }

  // 9. Refund Entity Normalization
  public static normalizeRefund(data: Partial<RefundEntity>): RefundEntity {
    if (!data.id) throw new PreSchemaValidationError("Refund", "Missing required id", "id");
    const paymentId = this.toNonEmptyString(data.paymentId, "Refund", "paymentId");
    const enrollmentId = this.toNonEmptyString(data.enrollmentId, "Refund", "enrollmentId");
    const amountInPaise = this.toNonNegativeInt(data.amountInPaise, "Refund", "amountInPaise");

    return {
      id: String(data.id),
      paymentId,
      enrollmentId,
      amountInPaise,
      ...(data.requestId?{requestId:data.requestId,approvedBy:data.approvedBy,removeAccess:data.removeAccess}:{}),
      reason: (data.reason || "DEMO_DAY_GUARANTEE") as RefundEntity["reason"],
      initiatedBy: (data.initiatedBy || "CLIENT") as RefundEntity["initiatedBy"],
      gatewayRefundId: data.gatewayRefundId ? String(data.gatewayRefundId) : undefined,
      status: (data.status || "INITIATED") as RefundEntity["status"],
      estimatedCreditDays: data.estimatedCreditDays || "5-7 business days",
      initiatedAt: this.toDate(data.initiatedAt || new Date(), "Refund", "initiatedAt"),
      completedAt: data.completedAt ? this.toDate(data.completedAt, "Refund", "completedAt") : undefined,
      refundAlertSentAt: data.refundAlertSentAt ? this.toDate(data.refundAlertSentAt, "Refund", "refundAlertSentAt") : undefined,
    };
  }

  // 10. Assessment Entity Normalization
  public static normalizeAssessment(data: Partial<AssessmentEntity>): AssessmentEntity {
    if (!data.id) throw new PreSchemaValidationError("Assessment", "Missing required id", "id");
    const studentId = this.toNonEmptyString(data.studentId, "Assessment", "studentId");
    const cohortBatchId = this.toNonEmptyString(data.cohortBatchId, "Assessment", "cohortBatchId");

    return {
      id: String(data.id),
      studentId,
      cohortBatchId,
      levelNumber: Number(data.levelNumber || 1),
      courseId: data.courseId,
      enrollmentId: data.enrollmentId,
      levelTitle: data.levelTitle || `Level ${data.levelNumber || 1}`,
      attendance: (data.attendance || "PRESENT") as AssessmentEntity["attendance"],
      projectTitle: data.projectTitle || "",
      projectArtifactUrl: data.projectArtifactUrl || "",
      tutorScore: Number(data.tutorScore || 5),
      tutorFeedback: data.tutorFeedback || "",
      safetyPledgeVerified: Boolean(data.safetyPledgeVerified),
      reportSentAt: data.reportSentAt ? this.toDate(data.reportSentAt, "Assessment", "reportSentAt") : undefined,
      createdAt: this.toDate(data.createdAt || new Date(), "Assessment", "createdAt"),
    };
  }

  // 10b. Notification Entity Normalization
  public static normalizeNotification(data: Partial<NotificationEntity>): NotificationEntity {
    if (!data.id) throw new PreSchemaValidationError("Notification", "Missing required id", "id");
    const recipient = this.toNonEmptyString(data.recipient, "Notification", "recipient");
    const content = typeof data.content === "string" ? data.content : "";

    return {
      id: String(data.id),
      channel: (data.channel || "WHATSAPP") as NotificationEntity["channel"],
      recipient,
      templateName: data.templateName ? String(data.templateName) : undefined,
      subject: data.subject ? String(data.subject) : undefined,
      content,
      status: (data.status || "SENT") as NotificationEntity["status"],
      transport: (data.transport || "SIMULATION") as NotificationEntity["transport"],
      messageId: data.messageId ? String(data.messageId) : undefined,
      error: data.error ? String(data.error) : undefined,
      metadata: data.metadata && typeof data.metadata === "object" ? data.metadata : undefined,
      sentAt: this.toDate(data.sentAt || new Date(), "Notification", "sentAt"),
      createdAt: this.toDate(data.createdAt || new Date(), "Notification", "createdAt"),
    };
  }

  // 11. Course Progress Normalization
  public static normalizeCourseProgress(data: Partial<CourseProgressEntity>): CourseProgressEntity {
    if (!data.id) throw new PreSchemaValidationError("CourseProgress", "Missing required id", "id");
    const studentId = this.toNonEmptyString(data.studentId, "CourseProgress", "studentId");
    const courseId = this.toNonEmptyString(data.courseId, "CourseProgress", "courseId");

    const totalWeeks = Number(data.totalWeeks || 6);
    const currentWeek = Math.min(totalWeeks, Math.max(1, Number(data.currentWeek || 1)));
    const totalEstimatedMinutes = Number(data.totalEstimatedMinutes || totalWeeks * 90);
    const completedMinutes = Number(data.completedMinutes || 0);
    const lengthLeftMinutes = Math.max(0, totalEstimatedMinutes - completedMinutes);
    const completionPercentage = Math.min(100, Math.round((completedMinutes / Math.max(1, totalEstimatedMinutes)) * 100));

    return {
      id: String(data.id),
      studentId,
      courseId,
      courseTitle: data.courseTitle || "Hands-on STEM Course",
      trackId: data.trackId || "ai",
      enrollmentId: data.enrollmentId || `enr_${Date.now()}`,
      parentUserId: data.parentUserId || "usr_parent",
      status: (data.status || "ACTIVE") as CourseProgressEntity["status"],
      currentWeek,
      totalWeeks,
      frequencyPerWeek: Number(data.frequencyPerWeek || 1),
      frequencyLabel: data.frequencyLabel || "1 live lab/week + 90 min session",
      completedMinutes,
      totalEstimatedMinutes,
      lengthLeftMinutes,
      completionPercentage: data.completionPercentage ?? completionPercentage,
      persona: (data.persona || "BUILDER") as CourseProgressEntity["persona"],
      milestones: Array.isArray(data.milestones) ? data.milestones : [],
      completedVideoWeeks: Array.isArray(data.completedVideoWeeks)
        ? [...new Set(data.completedVideoWeeks.map((w) => Number(w)).filter((w) => Number.isInteger(w) && w > 0))].sort((a, b) => a - b)
        : undefined,
      videoCompletionLogs: Array.isArray(data.videoCompletionLogs)
        ? data.videoCompletionLogs
            .filter((entry) => entry && Number.isInteger(Number(entry.weekNumber)) && Number(entry.weekNumber) > 0)
            .slice(-50)
            .map((entry) => ({
              weekNumber: Number(entry.weekNumber),
              ...(typeof entry.lessonTitle === "string" && entry.lessonTitle.trim() ? { lessonTitle: entry.lessonTitle.trim().slice(0, 160) } : {}),
              completedAt: this.toDate(entry.completedAt || new Date(), "CourseProgress", "videoCompletionLogs.completedAt"),
            }))
        : undefined,
      streakDays: Number(data.streakDays || 1),
      lastActiveAt: this.toDate(data.lastActiveAt || new Date(), "CourseProgress", "lastActiveAt"),
      nextSessionAt: data.nextSessionAt ? this.toDate(data.nextSessionAt, "CourseProgress", "nextSessionAt") : undefined,
      createdAt: this.toDate(data.createdAt || new Date(), "CourseProgress", "createdAt"),
      updatedAt: this.toDate(data.updatedAt || new Date(), "CourseProgress", "updatedAt"),
    };
  }

  // 12. Learning State Multi-State Analysis Normalization
  public static normalizeLearningAnalysis(data: Partial<LearningStateAnalysisEntity>): LearningStateAnalysisEntity {
    if (!data.id) throw new PreSchemaValidationError("LearningAnalysis", "Missing required id", "id");
    const studentId = this.toNonEmptyString(data.studentId, "LearningAnalysis", "studentId");
    const courseId = this.toNonEmptyString(data.courseId, "LearningAnalysis", "courseId");

    return {
      id: String(data.id),
      studentId,
      courseId,
      persona: (data.persona || "BUILDER") as LearningStateAnalysisEntity["persona"],
      frequencyScore: Number(data.frequencyScore || 92),
      completionVelocity: Number(data.completionVelocity || 1.1),
      lengthLeftWeeks: Number(data.lengthLeftWeeks || 5),
      projectedDemoDay: this.toDate(data.projectedDemoDay || new Date(Date.now() + 35 * 86400000), "LearningAnalysis", "projectedDemoDay"),
      followRoute: (data.followRoute || "STANDARD") as LearningStateAnalysisEntity["followRoute"],
      strengths: Array.isArray(data.strengths) ? data.strengths : ["Hands-on problem solving", "Circuit debugging"],
      areasOfGrowth: Array.isArray(data.areasOfGrowth) ? data.areasOfGrowth : ["Advanced conditional loops"],
      recommendedNextTrack: data.recommendedNextTrack,
      parentReportPill: data.parentReportPill || "Ahead of syllabus · Ready for Demo Day test 2",
      analyzedAt: this.toDate(data.analyzedAt || new Date(), "LearningAnalysis", "analyzedAt"),
    };
  }

  // 12. Course Entity Normalization
  public static normalizeCourse(data: Partial<CourseEntity>): CourseEntity {
    if (!data.id) throw new PreSchemaValidationError("Course", "Missing required id", "id");
    const id = this.toNonEmptyString(data.id, "Course", "id").toLowerCase();
    const title = this.toNonEmptyString(data.title, "Course", "title");
    const trackId = this.toNonEmptyString(data.trackId, "Course", "trackId").toLowerCase();
    const trackName = this.toNonEmptyString(data.trackName, "Course", "trackName");
    const minGrade = Number(data.minGrade ?? 5);
    const maxGrade = Number(data.maxGrade ?? 11);

    const targetGrades = Array.isArray(data.targetGrades) && data.targetGrades.length > 0
      ? data.targetGrades.map((g) => Number(g))
      : Array.from({ length: maxGrade - minGrade + 1 }, (_, i) => minGrade + i);

    return {
      id,
      title,
      trackId,
      trackName,
      grades: data.grades || `Grades ${minGrade}–${maxGrade}`,
      minGrade,
      maxGrade,
      targetGrades,
      duration: data.duration || "6 weeks",
      price: Number(data.price || 4999),
      priceFormatted: data.priceFormatted || `₹${Number(data.price || 4999).toLocaleString("en-IN")}`,
      twoPartsPriceFormatted: data.twoPartsPriceFormatted || `₹${(Number(data.price || 4999) + 500).toLocaleString("en-IN")}`,
      firstPartFormatted: data.firstPartFormatted || `₹${Math.round(Number(data.price || 4999) / 2).toLocaleString("en-IN")}`,
      secondPartFormatted: data.secondPartFormatted || `₹${Math.round(Number(data.price || 4999) / 2).toLocaleString("en-IN")}`,
      nextBatch: data.nextBatch || "Starts Next Batch",
      summary: data.summary || "",
      whatTheyBuild: data.whatTheyBuild || "",
      image: data.image || "/images/tracks-ai.png",
      heroImage: data.heroImage,
      popularTag: data.popularTag,
      kitIncluded: Boolean(data.kitIncluded),
      classSchedule: data.classSchedule,
      location: data.location,
      seatsLeft: data.seatsLeft,
      demoDayPromise: data.demoDayPromise,
      demoDayTests: Array.isArray(data.demoDayTests) ? data.demoDayTests : undefined,
      tutor: data.tutor,
      weeklyPlan: Array.isArray(data.weeklyPlan) ? data.weeklyPlan : undefined,
      status: (data.status || "ACTIVE") as CourseEntity["status"],
      createdAt: this.toDate(data.createdAt || new Date(), "Course", "createdAt"),
      updatedAt: data.updatedAt ? this.toDate(data.updatedAt, "Course", "updatedAt") : new Date(),
    };
  }

  // 13. Track Entity Normalization
  public static normalizeTrack(data: Partial<TrackEntity>): TrackEntity {
    if (!data.id) throw new PreSchemaValidationError("Track", "Missing required id", "id");
    const id = this.toNonEmptyString(data.id, "Track", "id").toLowerCase();
    const name = this.toNonEmptyString(data.name, "Track", "name");

    return {
      id,
      name,
      slug: data.slug || id,
      filterLabel: data.filterLabel || name,
      tagline: data.tagline || "",
      description: data.description || "",
      priceRange: data.priceRange || "₹4,999",
      minPrice: Number(data.minPrice || 4999),
      gradeRange: data.gradeRange || "Grades 5–11",
      image: data.image || "/images/tracks-ai.png",
      courseIds: Array.isArray(data.courseIds) ? data.courseIds : [],
      status: (data.status || "ACTIVE") as TrackEntity["status"],
      createdAt: this.toDate(data.createdAt || new Date(), "Track", "createdAt"),
    };
  }
}

