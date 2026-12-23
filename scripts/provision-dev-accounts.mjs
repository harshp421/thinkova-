import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import { provisionDevAccounts } from "../backend/lib/provision-dev-accounts.mjs";

if (process.env.NODE_ENV === "production") throw Error("Development accounts cannot be provisioned in production mode.");
nextEnv.loadEnvConfig(fileURLToPath(new URL("../backend", import.meta.url)), true);
const accounts = await provisionDevAccounts({ ...process.env, NODE_ENV: "development" });
console.log(accounts.length ? "Development logins ready: " + accounts.join(", ") : "Development logins are disabled.");
