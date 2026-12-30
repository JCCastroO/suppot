import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // The PDF worker runs outside the bundle (ADR 0014), so its files and its
  // library are copied into the standalone output by name.
  outputFileTracingIncludes: {
    "/*": [
      "./src/features/knowledge/server/pdf-worker.ts",
      "./src/features/knowledge/server/pdf-reply.ts",
      "./src/features/knowledge/server/read-pdf-pages.ts",
      "./src/features/knowledge/server/group-pdf-lines.ts",
      "./node_modules/unpdf/**/*",
    ],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
