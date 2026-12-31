// The buttons of the design (docs/design/chat/foundations.html).

const button =
  "inline-flex h-11 flex-none items-center gap-2 rounded px-[18px] text-base font-semibold whitespace-nowrap";

export const primaryButton = `${button} bg-ink text-background hover:bg-ink-hover disabled:bg-disabled disabled:text-disabled-ink`;

export const secondaryButton = `${button} border-[1.5px] border-ink bg-background text-ink hover:bg-soft`;
