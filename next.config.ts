import type { NextConfig } from "next";

// The bot check of the chat: its script and its widget, a frame (ADR 0025).
const turnstile = "https://challenges.cloudflare.com";

/**
 * Sent with every response (spec 13). Scripts and styles may be inline, without
 * a nonce, which would need a page rendered for each request. React needs
 * `eval` in `next dev`, and only there.
 */
function securityHeaders() {
  const devEval =
    process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' ${turnstile}${devEval}`,
    "style-src 'self' 'unsafe-inline'",
    `frame-src ${turnstile}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];

  return [
    { key: "Content-Security-Policy", value: policy.join("; ") },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // For browsers that do not know `frame-ancestors`.
    { key: "X-Frame-Options", value: "DENY" },
  ];
}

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
  // Next.js sends the redirect that removes a trailing slash without any of
  // these headers.
  headers: async () => [
    { source: "/:path*", headers: securityHeaders() },
    // Every response under /admin, also of pages added later, stays out of
    // search engines and public caches (spec 06, ADR 0017). Next.js would
    // otherwise let shared caches keep the static login page for a year.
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
