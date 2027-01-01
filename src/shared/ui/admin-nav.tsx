// The links among the admin pages. Plain links: each page is loaded anew.

// A new admin page is added here, and its href to `AdminPath`.
const pages = [
  { href: "/admin/documents", label: "Documents" },
  { href: "/admin/conversations", label: "Conversations" },
  { href: "/admin/unanswered-questions", label: "Unanswered questions" },
] as const;

export type AdminPath = (typeof pages)[number]["href"];

/** `current` is the page that is open, if it is one of the links. */
export function AdminNav({ current }: { current?: AdminPath }) {
  return (
    <nav aria-label="Admin" className="px-8 pt-8">
      <ul className="flex flex-wrap gap-4">
        {pages.map(({ href, label }) => (
          <li key={href}>
            <a
              href={href}
              aria-current={href === current ? "page" : undefined}
              className="underline aria-[current=page]:font-semibold"
            >
              {label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
