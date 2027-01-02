// Deletes the conversations that are older than they are kept (ADR 0028). Run it
// with `npm run conversations:delete-old`. It deletes from the database that
// DATABASE_URL names. The production image holds it bundled into one file, run
// with `node commands/delete-old-conversations.js`.

// First, so that @/features/chat can be loaded.
import "./react-component";

import { deleteOldConversations } from "@/features/chat";

import { runCommand } from "./run-command";

runCommand(async () => {
  // It takes none: someone who adds one, such as --dry-run, expects another
  // thing than a deletion. Without a `--` before it, npm keeps --dry-run for
  // itself and only sets this variable.
  const isDryRun = process.env.npm_config_dry_run === "true";
  if (process.argv.length > 2 || isDryRun) {
    console.error("Usage: npm run conversations:delete-old");
    return false;
  }

  await deleteOldConversations();
  return true;
});
