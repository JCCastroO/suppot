import type { Viewport } from "next";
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

// Where the browser can, the on-screen keyboard makes the page lower instead of
// covering it, so the input and its buttons stay above the keyboard.
export const viewport: Viewport = { interactiveWidget: "resizes-content" };

/** The mark of the favicon (docs/design/chat/favicon.svg). */
function Mark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" className="size-7 flex-none lg:size-9">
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
      <header className="flex flex-col gap-3 bg-highlight px-4 pt-4 pb-[18px] lg:sticky lg:top-0 lg:h-dvh lg:w-[400px] lg:flex-none lg:gap-8 lg:overflow-y-auto lg:p-10 lg:pb-11">
        <div className="flex items-center gap-3">
          <Mark />
          <h1 className="text-xl leading-[1.2] font-bold tracking-[-0.02em] lg:text-2xl lg:leading-tight">
            Suppot
          </h1>
        </div>
        <p className="text-lg leading-[23px] font-semibold lg:text-4xl lg:leading-[1.12] lg:tracking-[-0.025em]">
          An AI support assistant that answers from help documents and cites its
          sources.
        </p>
        <p className="text-sm leading-normal lg:mt-auto lg:text-base lg:leading-normal">
          This is a demo with fictional data. Please do not share personal
          information.
        </p>
      </header>
      <main className="flex min-w-0 flex-1 flex-col">
        <Suspense
          fallback={<p className="px-4 py-5 lg:px-18 lg:pt-14">Loading the chat...</p>}
        >
          <Chat />
        </Suspense>
      </main>
    </div>
  );
}
