// The deletion of old conversations (ADR 0028). It never touches the recorded
// usage, so the monthly cost cap does not change. A database failure is thrown.

import "server-only";

import { logger } from "@/shared/lib/logger";

import { conversationRetentionDays } from "../conversation-retention";
import { deleteConversationsBefore } from "./conversations";

const dayMs = 24 * 60 * 60 * 1000;

/** As `deleteOldConversations`, at the time given. For tests. */
export async function deleteOldConversationsAt(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - conversationRetentionDays * dayMs);
  const deletedConversations = await deleteConversationsBefore(cutoff);
  // Also for none: a missing line means that the deletion did not run.
  logger.info({ deletedConversations }, "Old conversations deleted");

  return deletedConversations;
}

/**
 * Deletes the conversations that are older than they are kept, with their
 * messages and sources, and returns how many.
 */
export function deleteOldConversations(): Promise<number> {
  return deleteOldConversationsAt(new Date());
}
