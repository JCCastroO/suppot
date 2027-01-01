import { redirect } from "next/navigation";
import { Suspense } from "react";

import { LogoutButton, requireAdmin } from "@/features/access";
import { listUnansweredQuestions, UnansweredList } from "@/features/chat";
import { AdminNav } from "@/shared/ui/admin-nav";

type Props = PageProps<"/admin/unanswered-questions">;

// The fallback is sent to everyone, and so is all that is outside the Suspense
// (ADR 0017).
export default function UnansweredQuestionsPage({ searchParams }: Props) {
  return (
    <Suspense fallback={<p className="p-8">Loading…</p>}>
      <UnansweredQuestions searchParams={searchParams} />
    </Suspense>
  );
}

async function UnansweredQuestions({
  searchParams,
}: Pick<Props, "searchParams">) {
  const session = await requireAdmin();
  if (!session.ok) redirect("/admin/login");

  const { cursor } = await searchParams;
  const page = await listUnansweredQuestions(cursor);

  return (
    <>
      <AdminNav current="/admin/unanswered-questions" />
      <main className="flex flex-col items-start gap-6 p-8">
        <h1 className="text-2xl font-semibold">Unanswered questions</h1>
        <LogoutButton />
        <UnansweredList page={page} hasCursor={cursor !== undefined} />
      </main>
    </>
  );
}
