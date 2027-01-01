import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { LogoutButton, requireAdmin } from "@/features/access";
import { ConversationView, findConversation } from "@/features/chat";
import { AdminNav } from "@/shared/ui/admin-nav";

type Props = PageProps<"/admin/conversations/[id]">;

// The fallback is sent to everyone, and so is all that is outside the Suspense
// (ADR 0017).
export default function ConversationPage({ params }: Props) {
  return (
    <Suspense fallback={<p className="p-8">Loading…</p>}>
      <Conversation params={params} />
    </Suspense>
  );
}

async function Conversation({ params }: Pick<Props, "params">) {
  const session = await requireAdmin();
  if (!session.ok) redirect("/admin/login");

  const { id } = await params;
  const conversation = await findConversation(id);
  if (!conversation.ok) notFound();

  return (
    <>
      <AdminNav />
      <main className="flex flex-col items-start gap-6 p-8">
        <h1 className="text-2xl font-semibold">Conversation</h1>
        <LogoutButton />
        <ConversationView conversation={conversation.value} />
      </main>
    </>
  );
}
