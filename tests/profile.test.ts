import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { dbManager } from "../backend/database/client";
import { GET as getDeviceSpecimen, POST as postDeviceSpecimen } from "../backend/app/api/profile/device-specimen/route";
import { NextRequest } from "next/server";
import { createTestSession } from "./fixtures";
import { SESSION_COOKIE_NAME } from "../backend/lib/auth-session";

describe("Profile and device status API", () => {
  let sessionCookie = "";

  beforeEach(async () => {
    const token = await createTestSession({
      userId: "usr_parent_profile_1",
      email: "parent.profile@thinkova.ai",
      username: "parent_profile",
      fullName: "Parent Profile",
      role: "PARENT",
    });
    sessionCookie = `${SESSION_COOKIE_NAME}=${token}`;
    vi.spyOn(dbManager.commerce, "getStudentById").mockImplementation(async (id) => ({
      id, parentUserId: id === "aarav" ? "usr_parent_profile_1" : "other-parent",
      fullName: "Fixture Learner", currentGrade: 6, schoolUid: "QA-01", schoolName: "Little Angel School", createdAt: new Date(),
    }));
  });
  afterEach(() => vi.restoreAllMocks());

  it("0. Rejects unauthenticated GET and POST requests to /api/profile/device-specimen with 401", async () => {
    const unauthGet = await getDeviceSpecimen(
      new NextRequest("http://localhost:3000/api/profile/device-specimen?studentId=aarav")
    );
    expect(unauthGet.status).toBe(401);

    const unauthPost = await postDeviceSpecimen(
      new NextRequest("http://localhost:3000/api/profile/device-specimen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run_diagnostics", studentId: "aarav" }),
      })
    );
    expect(unauthPost.status).toBe(401);
  });

  it("returns the learner's school without fabricating device or station telemetry", async () => {
    const req = new NextRequest("http://localhost:3000/api/profile/device-specimen?studentId=aarav", {
      headers: { Cookie: sessionCookie },
    });
    const res = await getDeviceSpecimen(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toMatchObject({ success: true, specimen: null, schoolName: "Little Angel School" });
    const unrelated = await getDeviceSpecimen(new NextRequest("http://localhost/api/profile/device-specimen?studentId=another-learner", {
      headers: { Cookie: sessionCookie },
    }));
    expect(unrelated.status).toBe(404);
  });

  it("reports that device diagnostics could not be verified", async () => {
    const req = new NextRequest("http://localhost:3000/api/profile/device-specimen", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: sessionCookie },
      body: JSON.stringify({
        action: "run_diagnostics",
        studentId: "aarav",
      }),
    });
    const res = await postDeviceSpecimen(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.specimen).toBeNull();
    expect(data.message).toContain("No verified kit or lab station telemetry");
  });

  it("rejects persona writes through the device status endpoint", async () => {
    const req = new NextRequest("http://localhost:3000/api/profile/device-specimen", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: sessionCookie },
      body: JSON.stringify({
        action: "tune_persona",
        studentId: "aarav",
        persona: "BUILDER",
        schoolName: "Banyan Grove School, Pune",
      }),
    });
    const res = await postDeviceSpecimen(req);
    expect(res.status).toBe(400);
  });

  it("4. AppSidebar routes profile navigation directly to /profile instead of /who-is-learning", async () => {
    // Read the AppSidebar file to verify the navItem mapping
    const fs = await import("fs");
    const appSidebarContent = fs.readFileSync("frontend/src/components/layout/AppSidebar.tsx", "utf8");

    // Profile item must route to /profile
    expect(appSidebarContent).toContain('id: "profile"');
    expect(appSidebarContent).toMatch(/id:\s*"profile"[\s\S]*?label:\s*"Profile"[\s\S]*?href:\s*"\/profile"/);

    // Switch learner still routes to /who-is-learning
    expect(appSidebarContent).toContain('router.push("/who-is-learning")');
  });
});

