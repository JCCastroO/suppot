import { Children, isValidElement, type ReactElement, Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ConversationPage from "@/app/admin/conversations/[id]/page";
import ConversationsPage from "@/app/admin/conversations/page";
import UnansweredQuestionsPage from "@/app/admin/unanswered-questions/page";

import { fakeAdminEnv } from "./support/admin-env";

// Each page checks the session inside <Suspense>, before it reads its input or
// the database (ADR 0017). Playwright checks what a browser receives.

const { listConversations, findConversation, listUnansweredQuestions } =
  vi.hoisted(() => ({
    listConversations: vi.fn(),
    findConversation: vi.fn(),
    listUnansweredQuestions: vi.fn(),
  }));

vi.mock("@/features/chat", () => ({
  listConversations,
  findConversation,
  listUnansweredQuestions,
  ConversationList: () => null,
  UnansweredList: () => null,
  ConversationView: () => null,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/cache", () => ({ io: async () => {} }));

type Props = { fallback: ReactElement<{ children: unknown }>; children: unknown };

/** A promise that tells whether it was awaited. */
const watched = () => {
  const then = vi.fn();
  return { then } as unknown as Promise<never> & { then: typeof then };
};

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", fakeAdminEnv.SESSION_SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe.each([
  [
    "the conversation list",
    (input: Promise<never>) =>
      ConversationsPage({ searchParams: input, params: input }),
  ],
  [
    "the conversation detail",
    (input: Promise<never>) =>
      ConversationPage({ params: input, searchParams: input }),
  ],
  [
    "the unanswered questions",
    (input: Promise<never>) =>
      UnansweredQuestionsPage({ searchParams: input, params: input }),
  ],
])("%s page", (_, render) => {
  it("is only a Suspense with a neutral loading text", () => {
    const page = render(watched()) as ReactElement<Props>;

    expect(page.type).toBe(Suspense);
    expect(page.props.fallback.type).toBe("p");
    expect(page.props.fallback.props.children).toBe("Loading…");
  });

  it("redirects before it awaits its input or runs a query", async () => {
    const input = watched();
    const page = render(input) as ReactElement<Props>;
    const [child] = Children.toArray(page.props.children as ReactElement);
    if (!isValidElement(child) || typeof child.type !== "function") {
      throw new Error("Expected a component");
    }
    const Inner = child.type as (props: unknown) => Promise<unknown>;

    await expect(Inner(child.props)).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/admin/login;"),
    });
    expect(input.then).not.toHaveBeenCalled();
    expect(listConversations).not.toHaveBeenCalled();
    expect(findConversation).not.toHaveBeenCalled();
    expect(listUnansweredQuestions).not.toHaveBeenCalled();
  });
});
