export const TEST_ADMIN_EMAIL = "gunvanth-admin@gmail.com";
export const TEST_ADMIN_ID = "admin_test_gunvanth";
export const PROD_TEST_ADMIN_EMAIL = "prod-test-admin@thinkova.ai";
export const PROD_TEST_ADMIN_ID = "admin_prod_test_thinkova";
export const PROD_TEST_TUTOR_EMAIL = "prod-test-tutor@thinkova.ai";
export const PROD_TEST_TUTOR_ID = "tutor_prod_test_thinkova";
export const PROD_TEST_TUTOR_PROFILE_ID = "profile_prod_test_thinkova";
export const PROD_TEST_STUDENT_EMAIL = "prod-test-student@thinkova.ai";
export const PROD_TEST_STUDENT_ID = "student_prod_test_thinkova";
export const TEST_TUTOR_EMAIL = "gunvanth-tutor@gmail.com";
export const TEST_TUTOR_ID = "tutor_test_gunvanth";
export const TEST_TUTOR_PROFILE_ID = "profile_test_gunvanth";

export function isTestAdmin(user: { id?: string; userId?: string; email?: string }) {
  return (user.id || user.userId) === TEST_ADMIN_ID || user.email?.toLowerCase() === TEST_ADMIN_EMAIL;
}

export function isProdTestAdmin(user: { id?: string; userId?: string; email?: string }) {
  return (user.id || user.userId) === PROD_TEST_ADMIN_ID || user.email?.toLowerCase() === PROD_TEST_ADMIN_EMAIL;
}

export function prodTestAdminEnabled() {
  return process.env.THINKOVA_DISABLE_PROD_TEST_ADMIN !== "true" && process.env.THINKOVA_DISABLE_PROD_TEST_ACCOUNTS !== "true";
}

export function isProdTestTutor(user: { id?: string; userId?: string; email?: string }) {
  return (user.id || user.userId) === PROD_TEST_TUTOR_ID || user.email?.toLowerCase() === PROD_TEST_TUTOR_EMAIL;
}

export function prodTestTutorEnabled() {
  return process.env.THINKOVA_DISABLE_PROD_TEST_TUTOR !== "true" && process.env.THINKOVA_DISABLE_PROD_TEST_ACCOUNTS !== "true";
}

export function isProdTestStudent(user: { id?: string; userId?: string; email?: string }) {
  return (user.id || user.userId) === PROD_TEST_STUDENT_ID || user.email?.toLowerCase() === PROD_TEST_STUDENT_EMAIL;
}

export function prodTestStudentEnabled() {
  return process.env.THINKOVA_DISABLE_PROD_TEST_STUDENT !== "true" && process.env.THINKOVA_DISABLE_PROD_TEST_ACCOUNTS !== "true";
}

export function testAdminEnabled() {
  return process.env.NODE_ENV === "development"
    ? process.env.THINKOVA_ENABLE_TEST_ADMIN !== "false"
    : process.env.NODE_ENV === "test" && process.env.THINKOVA_ENABLE_TEST_ADMIN === "true";
}

export function isTestTutor(user: { id?: string; userId?: string; email?: string }) {
  return (user.id || user.userId) === TEST_TUTOR_ID || user.email?.toLowerCase() === TEST_TUTOR_EMAIL;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLoopbackOrigin(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

export function isLocalRuntime(): boolean {
  if (
    process.env.VERCEL ||
    process.env.VERCEL_ENV ||
    process.env.RAILWAY_ENVIRONMENT ||
    process.env.RENDER ||
    process.env.FLY_APP_NAME ||
    process.env.AWS_EXECUTION_ENV ||
    process.env.WEBSITE_INSTANCE_ID
  ) {
    return false;
  }
  return isLoopbackOrigin(process.env.DASHBOARD_ORIGIN);
}

export function testTutorEnabled() {
  if (process.env.NODE_ENV === "development") {
    return process.env.THINKOVA_ENABLE_TEST_TUTOR !== "false";
  }
  if (process.env.NODE_ENV === "test") {
    return process.env.THINKOVA_ENABLE_TEST_TUTOR === "true";
  }
  return isLocalRuntime() && process.env.THINKOVA_ENABLE_TEST_TUTOR === "true";
}
