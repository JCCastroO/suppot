// The questions are about the demo documents of fixtures/, and another document
// would change what the search finds. So the database must hold these only.

export const demoDocumentNames = [
  "account-help.pdf",
  "refund-policy.pdf",
  "shipping-policy.pdf",
  "warranty-policy.pdf",
];

/** Exactly the demo documents, each once and `ready`. */
export function holdsDemoDocuments(
  documents: { name: string; status: string }[],
): boolean {
  return (
    documents.length === demoDocumentNames.length &&
    demoDocumentNames.every((name) =>
      documents.some(
        (document) => document.name === name && document.status === "ready",
      ),
    )
  );
}
