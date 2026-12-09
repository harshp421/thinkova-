import { defineConfig } from "vitest/config";
import { fileURLToPath } from "url";

export default defineConfig({
  resolve: { alias: {
    "@": fileURLToPath(new URL("./frontend/src", import.meta.url)),
    "@backend": fileURLToPath(new URL("./backend", import.meta.url)),
    "@shared": fileURLToPath(new URL("./shared", import.meta.url)),
  } },
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 60000,
  },
});
