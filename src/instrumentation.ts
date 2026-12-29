import { validateConfig } from "@/shared/config";

// Runs once at server start, and not during `next build`.
export function register(): void {
  validateConfig();
}
