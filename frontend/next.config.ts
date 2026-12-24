import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  agentRules: false,
  outputFileTracingRoot: path.resolve(__dirname, ".."),
  turbopack: { root: path.resolve(__dirname, "..") },
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  experimental: {
    ...(process.env.CI ? { cpus: 2 } : {}),
    optimizePackageImports: ["lucide-react"],
    proxyTimeout: 30 * 60 * 1000,
  },
  images: {
    remotePatterns: [{ protocol: "https", hostname: "images.unsplash.com", port: "", pathname: "/photo-*" }],
    formats: ["image/webp"],
    minimumCacheTTL: 60,
    deviceSizes: [390, 640, 828, 1080, 1200, 1920],
    imageSizes: [200, 240, 480],
    qualities: [75, 85, 90, 95, 100],
  },
  async rewrites() {
    const origin = new URL(process.env.BACKEND_ORIGIN || "http://127.0.0.1:4000").origin;
    return [{ source: "/api/:path*", destination: origin + "/api/:path*" }];
  },
  async headers() {
    return ["/api/auth/:path*", "/api/students", "/api/profile/:path*", "/api/tutor/:path*", "/api/learning/:path*", "/api/cashfree/order", "/api/cashfree/refund", "/api/cashfree/installment"].map(source => ({
      source, headers: [{ key: "Cache-Control", value: "private, no-store" }],
    }));
  },
  async redirects() {
    return [
      {
        source: "/auth/login",
        destination: "/login",
        permanent: false,
      },
      {
        source: "/auth/signup",
        destination: "/signup",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
