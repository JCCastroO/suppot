import { redirect } from "next/navigation";
import { Suspense } from "react";

import { LogoutButton, requireAdmin } from "@/features/access";
import { ConversationList, listConversations } from "@/features/chat";
import { AdminNav } from "@/shared/ui/admin-nav";

type Props = PageProps<"/admin/conversations">;

// The fallback is sent to everyone, and so is all that is outside the Suspense
// (ADR 0017).
export default function ConversationsPage({ searchParams }: Props) {
  return (
    <Suspense fallback={<p className="p-8">Loading…</p>}>
      <Conversations searchParams={searchParams} />
    </Suspense>
  );
}

async function Conversations({ searchParams }: Pick<Props, "searchParams">) {
  const session = await requireAdmin();
  if (!session.ok) redirect("/admin/login");

  const { cursor } = await searchParams;
  const page = await listConversations(cursor);

  return (
    <>
      <AdminNav current="/admin/conversations" />
      <main className="flex flex-col items-start gap-6 p-8">
        <h1 className="text-2xl font-semibold">Conversations</h1>
        <LogoutButton />
        <ConversationList page={page} hasCursor={cursor !== undefined} />
      </main>
    </>
  );
}
