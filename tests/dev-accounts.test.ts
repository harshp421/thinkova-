import { MongoClient } from "mongodb";
import { expect, it, vi } from "vitest";
import { register } from "@backend/instrumentation";
import { testAdminEnabled, testTutorEnabled } from "@backend/lib/test-admin";
import { verifyPassword } from "@backend/auth/crypto";
import { provisionDevAccounts } from "@backend/lib/provision-dev-accounts.mjs";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;

it.skipIf(!uri)("automatically provisions both staff logins on development startup and preserves their identities on restart", async () => {
  if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/)) {
    throw Error("Disposable MongoDB required.");
  }
  const commerceUri = uri.replace("thinkova_class_test", "thinkova_dev_accounts_commerce_test");
  const schoolsUri = uri.replace("thinkova_class_test", "thinkova_dev_accounts_schools_test");
  const commerce = new MongoClient(commerceUri);
  const schools = new MongoClient(schoolsUri);
  const users = commerce.db().collection("users");
  const tutors = schools.db().collection("tutors");
  try {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("STUDENTS_COMMERCE_DATABASE_URL", commerceUri);
    vi.stubEnv("SCHOOLS_DATABASE_URL", schoolsUri);
    vi.stubEnv("THINKOVA_ENABLE_TEST_ADMIN", undefined);
    vi.stubEnv("THINKOVA_ENABLE_TEST_TUTOR", undefined);
    vi.stubEnv("ENABLE_RECORDING_WORKER", "false");
    vi.stubEnv("ENABLE_SIGNUP_EMAIL_RETRIES", "false");
    vi.stubEnv("ENABLE_INTERNAL_CRON", "false");
    await register();
    expect(testAdminEnabled()).toBe(true);
    expect(testTutorEnabled()).toBe(true);
    const admin = await users.findOne({ email: "gunvanth-admin@gmail.com" });
    const tutor = await users.findOne({ email: "gunvanth-tutor@gmail.com" });
    expect(admin?.role).toBe("SUPER_ADMIN");
    expect(tutor?.role).toBe("TUTOR");
    expect(verifyPassword("gunvanth", admin?.passwordHash)).toBe(true);
    expect(verifyPassword("ThinkovaTutor@2026", tutor?.passwordHash)).toBe(true);
    const profile = await tutors.findOne({ userId: tutor!.id });
    expect(profile).toMatchObject({ status: "ACTIVE", backgroundVerified: true });

    await tutors.updateOne({ _id: profile!._id }, { $set: { status: "INACTIVE", city: "Pune" } });
    await register();
    expect(await users.countDocuments()).toBe(2);
    expect(await tutors.countDocuments()).toBe(1);
    expect(await tutors.findOne({ _id: profile!._id })).toMatchObject({ status: "ACTIVE", city: "Pune" });
    expect((await users.findOne({ _id: admin!._id }))?.passwordHash).toBe(admin?.passwordHash);

    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("THINKOVA_ENABLE_TEST_ADMIN", "true");
    vi.stubEnv("THINKOVA_ENABLE_TEST_TUTOR", "true");
    expect(testAdminEnabled()).toBe(false);
    expect(testTutorEnabled()).toBe(false);
    expect(await provisionDevAccounts({ ...process.env, NODE_ENV: "development" })).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    await Promise.allSettled([commerce.close(), schools.close()]);
  }
}, 30000);
