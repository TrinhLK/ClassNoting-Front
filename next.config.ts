import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Production type checking excludes Vitest mocks; tests run separately via Vitest.
  typescript: { tsconfigPath: "tsconfig.app.json" },
  async headers() {
    return [
      {
        source: "/share/:id",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      {
        source: "/(.*)",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "unsafe-none" },
        ],
      },
    ];
  },
};

export default nextConfig;
