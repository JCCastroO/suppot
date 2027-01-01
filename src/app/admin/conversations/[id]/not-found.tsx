import { AdminNav } from "@/shared/ui/admin-nav";

// Shown by the page, after its session check. It holds nothing of the admin.
export default function ConversationNotFound() {
  return (
    <>
      <AdminNav />
      <main className="flex flex-col items-start gap-6 p-8">
        <h1 className="text-2xl font-semibold">Conversation not found</h1>
        <p>There is no conversation at this address.</p>
      </main>
    </>
  );
}
