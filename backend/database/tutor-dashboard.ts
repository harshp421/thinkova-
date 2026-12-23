import type { Db } from "mongodb";

export function tutorDashboardDb(schoolsDb: Db) {
  return schoolsDb.client.db("thinkova_tutor_dashboard");
}
