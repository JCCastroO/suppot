// Runs in the browser before the app becomes interactive, so before a schema is
// built there.
import { z } from "zod";

// Zod otherwise tries `new Function` to speed up parsing. The Content Security
// Policy of next.config.ts refuses it, and the browser reports a violation even
// though Zod handles the error.
z.config({ jitless: true });
