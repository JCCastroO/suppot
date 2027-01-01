import { redirect } from "next/navigation";
import { Suspense } from "react";

import { LogoutButton, requireAdmin } from "@/features/access";
import { DocumentsPanel } from "@/features/knowledge";
import { AdminNav } from "@/shared/ui/admin-nav";

// The fallback is sent to everyone, and so is all that is outside the Suspense
// (ADR 0017).
export default function DocumentsPage() {
  return (
    <Suspense fallback={<p className="p-8">Loading…</p>}>
      <Documents />
    </Suspense>
  );
}

async function Documents() {
  const session = await requireAdmin();
  if (!session.ok) redirect("/admin/login");

  return (
    <>
      <AdminNav current="/admin/documents" />
      <main className="flex flex-col items-start gap-6 p-8">
        <h1 className="text-2xl font-semibold">Documents</h1>
        <LogoutButton />
        <DocumentsPanel />
      </main>
    </>
  );
}
