export const TEST_ADMIN_EMAIL = "gunvanth-admin@gmail.com";
export const TEST_ADMIN_ID = "admin_test_gunvanth";
export const TEST_TUTOR_EMAIL = "gunvanth-tutor@gmail.com";
export const TEST_TUTOR_ID = "tutor_test_gunvanth";
export const TEST_TUTOR_PROFILE_ID = "profile_test_gunvanth";

export function isTestAdmin(user: { id?: string; userId?: string; email?: string }) {
  return (user.id || user.userId) === TEST_ADMIN_ID || user.email?.toLowerCase() === TEST_ADMIN_EMAIL;
}

export function testAdminEnabled() {
  return process.env.NODE_ENV === "development"
    ? process.env.THINKOVA_ENABLE_TEST_ADMIN !== "false"
    : process.env.NODE_ENV === "test" && process.env.THINKOVA_ENABLE_TEST_ADMIN === "true";
}

export function isTestTutor(user: { id?: string; userId?: string; email?: string }) {
  return (user.id || user.userId) === TEST_TUTOR_ID || user.email?.toLowerCase() === TEST_TUTOR_EMAIL;
}

export function testTutorEnabled() {
  return process.env.NODE_ENV === "development"
    ? process.env.THINKOVA_ENABLE_TEST_TUTOR !== "false"
    : process.env.NODE_ENV === "test" && process.env.THINKOVA_ENABLE_TEST_TUTOR === "true";
}
