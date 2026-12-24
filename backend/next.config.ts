import type { NextConfig } from "next";
import path from "node:path";

const config: NextConfig = {
  output: "standalone",
  agentRules: false,
  outputFileTracingRoot: path.resolve(__dirname, ".."),
  poweredByHeader: false,
  experimental: { ...(process.env.CI ? { cpus: 2 } : {}) },
  serverExternalPackages: ["@azure/identity", "@microsoft/microsoft-graph-client", "pdfkit"],
  async headers() {
    const apiHeaders = [{ key: "Cache-Control", value: "private, no-store" }];
    // Prevent Next.js 16 frontend rewrite proxy (httpxy keepAlive agent) from reusing
    // stale loopback sockets right as Node's 5s keepAliveTimeout closes them in dev.
    if (process.env.NODE_ENV === "development") {
      apiHeaders.push({ key: "Connection", value: "close" });
    }
    return [{ source: "/api/:path*", headers: apiHeaders }];
  },
};
export default config;
