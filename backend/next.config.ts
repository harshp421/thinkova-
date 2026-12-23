import type { NextConfig } from "next";
import path from "node:path";

const config: NextConfig = {
  output: "standalone",
  agentRules: false,
  outputFileTracingRoot: path.resolve(__dirname, ".."),
  poweredByHeader: false,
  experimental: { cpus: 2 },
  serverExternalPackages: ["@azure/identity", "@microsoft/microsoft-graph-client", "pdfkit"],
  async headers() {
    return [{ source: "/api/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }] }];
  },
};
export default config;
