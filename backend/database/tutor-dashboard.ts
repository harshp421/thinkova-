import type { Db } from "mongodb";

export function tutorDashboardDb(schoolsDb: Db) {
  const configured = process.env.NODE_ENV === "test" ? undefined : process.env.TUTOR_DASHBOARD_DATABASE_NAME?.trim();
  const name = schoolsDb.databaseName === "thinkova_schools"
    ? "thinkova_tutor_dashboard"
    : `${schoolsDb.databaseName}_tutor_dashboard`;
  return schoolsDb.client.db(configured || name);
}
