import assert from "node:assert/strict";

const frontend = new URL(process.env.EVAL_FRONTEND_ORIGIN || "http://localhost:3107");
const backend = new URL(process.env.EVAL_BACKEND_ORIGIN || "http://127.0.0.1:4000");

for (const origin of [backend, frontend]) {
  for (const path of ["/api/auth/page-access", "/api/tutor/class-sessions", "/api/learning/class-sessions"]) {
    const res = await fetch(new URL(path, origin), { redirect: "manual", signal: AbortSignal.timeout(15000) });
    assert.equal(res.status, 401, origin.host + path + " should require login");
    const payload = await res.json();
    if (path === "/api/tutor/class-sessions") {
      assert.match(payload.error, /log in as an instructor/i, "The backend role guard should handle the request");
    }
    console.log(res.status, origin.host, path);
  }
}

const page = await fetch(new URL("/tutor", frontend), { redirect: "manual" });
assert.equal(page.status, 307, "The tutor dashboard should redirect before rendering");
const login = new URL(page.headers.get("location"), frontend);
assert.equal(login.pathname, "/login");
assert.equal(login.searchParams.get("role"), "tutor");
assert.equal(login.searchParams.get("redirect"), "/tutor");
console.log(page.status, "/tutor redirects to tutor login");
