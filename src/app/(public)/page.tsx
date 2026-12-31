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

/** The mark of the favicon (docs/design/chat/favicon.svg). */
function Mark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" className="size-9 flex-none">
      <rect width="32" height="32" rx="6" className="fill-ink" />
      <path
        d="M12 7H7v18h5M20 7h5v18h-5"
        fill="none"
        strokeWidth="3.5"
        className="stroke-highlight"
      />
      <rect x="13.5" y="13.5" width="5" height="5" className="fill-highlight" />
    </svg>
  );
}

// From the width of a desktop, a rail beside the conversation. Both stay in
// view while the page scrolls.
export default function Home() {
  return (
    <div className="flex flex-1 flex-col lg:flex-row">
      <header className="flex flex-col gap-4 bg-highlight p-5 lg:sticky lg:top-0 lg:h-dvh lg:w-[400px] lg:flex-none lg:gap-8 lg:overflow-y-auto lg:p-10 lg:pb-11">
        <div className="flex items-center gap-3">
          <Mark />
          <h1 className="text-2xl leading-tight font-bold tracking-[-0.02em]">
            Suppot
          </h1>
        </div>
        <p className="text-2xl leading-tight font-semibold tracking-[-0.025em] lg:text-4xl lg:leading-[1.12]">
          An AI support assistant that answers from help documents and cites its
          sources.
        </p>
        <p className="leading-normal lg:mt-auto">
          This is a demo with fictional data. Please do not share personal
          information.
        </p>
      </header>
      <main className="flex min-w-0 flex-1 flex-col">
        <Suspense
          fallback={<p className="p-5 lg:px-18 lg:pt-14">Loading the chat...</p>}
        >
          <Chat />
        </Suspense>
      </main>
    </div>
  );
}
