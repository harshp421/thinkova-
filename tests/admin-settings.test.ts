import { expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET, PATCH } from "@backend/app/api/admin/settings/route";
import { dbRouter } from "@backend/database/client";
import { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import { defaultAdminPreferences } from "@shared/lib/admin-preferences";
import { createTestSession } from "./fixtures";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;

it.skipIf(!uri)("stores Admin preferences for the signed-in administrator only", async () => {
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(uri)) {
    throw Error("Disposable Mongo only");
  }
  const driver = new MongoDatabaseDriver(uri.replace("class_test", "admin_settings_test"));
  dbRouter.registerDriver("admin-settings-test", driver);
  dbRouter.setDomainRoute("commerce", "admin-settings-test");

  try {
    const tokens = await Promise.all((["SUPER_ADMIN", "SUPER_ADMIN", "PARENT"] as const).map(async (role, index) => {
      const id = `settings-user-${index}`;
      const email = `${id}@example.test`;
      return createTestSession({ userId: id, role, email, username: id, fullName: id });
    }));
    const request = (index: number, body?: object, query = "") => new NextRequest("http://localhost/api/admin/settings" + query, {
      headers: { authorization: `Bearer ${tokens[index]}`, "content-type": "application/json" },
      ...(body ? { method: "PATCH", body: JSON.stringify(body) } : {}),
    });

    expect((await GET(request(2))).status).toBe(403);
    expect(await (await GET(request(0))).json()).toMatchObject({ preferences: defaultAdminPreferences });
    expect((await PATCH(request(0, { timeZone: "Not/AZone" }))).status).toBe(400);
    expect((await PATCH(request(0, { role: "SUPER_ADMIN" }))).status).toBe(400);
    expect(await (await PATCH(request(0, { locale: "en-US", timeZone: "America/New_York", clock: "24" }))).json())
      .toMatchObject({ preferences: { locale: "en-US", timeZone: "America/New_York", clock: "24" } });
    expect(await (await PATCH(request(0, { alerts: { ordersDue: false, refundsDue: true, batchesDue: true } }))).json())
      .toMatchObject({ preferences: { locale: "en-US", alerts: { ordersDue: false } } });
    expect(await (await GET(request(1))).json()).toMatchObject({ preferences: defaultAdminPreferences });
    const team = await (await GET(request(0, undefined, "?view=team"))).json();
    expect(team.members.map((member: { id: string }) => member.id)).toEqual(["settings-user-0", "settings-user-1"]);
  } finally {
    await driver.withDatabase(db => db.dropDatabase());
    await driver.disconnect();
    dbRouter.setDomainRoute("commerce", "memory");
  }
}, 60000);
