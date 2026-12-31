import { connection } from "next/server";
import { Suspense } from "react";

import { ChatPanel } from "@/features/chat";
import { getTurnstileSiteKeyConfig } from "@/shared/config";

// Read for each request, so that one build serves the key of where it runs
// (ADR 0025).
async function Chat() {
  await connection();

  return <ChatPanel siteKey={getTurnstileSiteKeyConfig().TURNSTILE_SITE_KEY} />;
}

export default function Home() {
  return (
    <main className="flex w-full max-w-3xl flex-col gap-4 self-center p-8">
      <h1 className="text-2xl font-semibold">Suppot</h1>
      <p>
        An AI support assistant that answers from help documents and cites its
        sources.
      </p>
      <p>
        This is a demo with fictional data. Please do not share personal
        information.
      </p>
      <Suspense fallback={<p>Loading the chat...</p>}>
        <Chat />
      </Suspense>
    </main>
  );
}
