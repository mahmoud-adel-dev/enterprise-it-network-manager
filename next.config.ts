import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingExcludes: {
    "*": [
      "./data/**",
      "./build/**",
      "./release/**",
      "./agent/**",
      "./desktop/**",
      "./installer/**",
      "./service-host/**",
      "./tests/**",
      "./**/*.rar",
    ],
  },
  images: {
    unoptimized: true,
  },
  serverExternalPackages: ["better-sqlite3", "bcryptjs", "ldapjs"],
};

export default nextConfig;
