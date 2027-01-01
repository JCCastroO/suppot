import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // The production image and the end-to-end tests run server.js of this output
  // (spec 13).
  output: "standalone",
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
  // Every response under /admin, also of pages added later, stays out of search
  // engines and public caches (spec 06, ADR 0017). Next.js would otherwise let
  // shared caches keep the static login page for a year. The exception is the
  // redirect that removes a trailing slash: Next.js sends it without them.
  headers: async () => [
    {
      source: "/admin/:path*",
      headers: [
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
        { key: "Cache-Control", value: "no-store" },
      ],
    },
  ],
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
