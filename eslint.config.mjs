import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import boundaries from "eslint-plugin-boundaries";

// The only imports allowed between features (ADR 0001). A feature that is not
// listed imports no other feature.
const featureGraph = {
  chat: ["knowledge", "usage"],
  knowledge: ["usage"],
};

const sharedLayer = { element: { type: "shared" } };

// The public API of a feature, or of the named features only.
const featureApi = (featureNames) => ({
  element: {
    type: "feature",
    fileInternalPath: "index.ts",
    ...(featureNames && { captured: { featureName: featureNames } }),
  },
});

// Only the adapter imports the SDK (ADR 0013). The source "openai" also matches
// its subpaths.
const openaiModule = { module: { source: "openai" } };

// Only the admin session imports iron-session (ADR 0016).
const ironSessionModule = { module: { source: "iron-session" } };

// The last matching policy wins, so each allow follows its disallow.
const packagePolicies = [
  // Every package and Node module.
  { allow: { to: { module: { origin: ["external", "core"] } } } },
  { disallow: { to: openaiModule } },
  {
    from: { file: { categories: "openai-adapter" } },
    allow: { to: openaiModule },
  },
  { disallow: { to: ironSessionModule } },
  {
    from: {
      element: { type: "feature", captured: { featureName: "access" } },
    },
    allow: { to: ironSessionModule },
  },
];

const dependencyPolicies = [
  ...packagePolicies,
  {
    from: { element: { type: "app" } },
    allow: {
      to: [{ element: { type: "app" } }, featureApi(), sharedLayer],
    },
  },
  {
    from: { element: { types: { anyOf: ["shared", "feature"] } } },
    allow: { to: sharedLayer },
  },
  ...Object.entries(featureGraph).map(([featureName, imports]) => ({
    from: { element: { type: "feature", captured: { featureName } } },
    allow: { to: featureApi(imports) },
  })),
  // A feature's tests also use the test helpers, such as the test database.
  {
    from: { element: { type: "feature" }, file: { categories: "test" } },
    allow: { to: { element: { type: "tests" } } },
  },
  {
    from: { file: { categories: "instrumentation" } },
    allow: { to: [featureApi(), sharedLayer] },
  },
  {
    from: { element: { type: "scripts" } },
    allow: { to: [featureApi(), sharedLayer] },
  },
  // End-to-end tests see the app only over HTTP (ADR 0015), and so does their
  // configuration: they import test helpers, and nothing from src/.
  {
    from: { element: { type: "e2e" } },
    allow: { to: { element: { type: "tests" } } },
  },
  {
    from: { file: { categories: "playwright-config" } },
    allow: { to: { element: { type: "tests" } } },
  },
  {
    from: { element: { type: "tests" } },
    allow: {
      to: [
        { element: { type: "app" } },
        featureApi(),
        sharedLayer,
        { file: { categories: "root-file" } },
        { file: { categories: "instrumentation" } },
        { file: { categories: "instrumentation-client" } },
      ],
    },
  },
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: [
      "{src,scripts,tests}/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}",
      "playwright.config.ts",
    ],
    plugins: { boundaries },
    settings: {
      "boundaries/root-path": import.meta.dirname,
      // Imports of files in the same element (a feature's own files) are not
      // checked by the rule.
      "boundaries/elements": [
        { type: "app", pattern: "src/app" },
        {
          type: "feature",
          pattern: "src/features/*",
          capture: ["featureName"],
        },
        { type: "shared", pattern: "src/shared" },
        { type: "scripts", pattern: "scripts" },
        // Before "tests": the first matching pattern wins.
        { type: "e2e", pattern: "tests/e2e" },
        { type: "tests", pattern: "tests" },
      ].map((element) => ({ ...element, partialMatch: false })),
      "boundaries/files": [
        { category: "instrumentation", pattern: "src/instrumentation.ts" },
        // Runs in the browser, and imports packages only.
        {
          category: "instrumentation-client",
          pattern: "src/instrumentation-client.ts",
        },
        { category: "root-file", pattern: "*" },
        { category: "playwright-config", pattern: "playwright.config.ts" },
        { category: "test", pattern: "src/features/**/*.test.{ts,tsx}" },
        { category: "openai-adapter", pattern: "src/shared/ai/**" },
      ],
    },
    rules: {
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          // Also reject imports of local files that belong to no layer.
          checkUnknownLocals: true,
          // Check packages too, not only local files.
          checkAllOrigins: true,
          policies: dependencyPolicies,
        },
      ],
      // A new top-level folder must be given a place in the architecture.
      "boundaries/no-unknown-files": "error",
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/features/*/*"],
              message:
                "Import a feature through @/features/<name>. Inside a feature, use relative imports.",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Output of Playwright.
    "test-results/**",
    "playwright-report/**",
    "blob-report/**",
  ]),
]);

export default eslintConfig;
