# Demo documents

Four documents of the fictional store Northwind Outfitters. They are the
fixtures for extraction and chunking, the demo content of the chat and the base
of the evaluation set (`docs/specs/11-answer-quality.md`).

`refund-policy.pdf`, `shipping-policy.pdf`, `warranty-policy.pdf` and
`account-help.pdf`, two pages each.

## Answerable questions

`tests/fixtures.test.ts` reads this table: each passage must be on its page.
For `1-2`, the passage starts on page 1 and ends on page 2.

| Question | File | Page | Passage |
|---|---|---|---|
| Can I return shoes I've already worn? | refund-policy.pdf | 2 | Shoes and boots must be unworn |
| How long does delivery take? | shipping-policy.pdf | 1 | Contiguous United States 3 to 5 days |
| What does the warranty cover? | warranty-policy.pdf | 1 | The warranty covers faults that come from how the product was made. |
| How do I reset my password? | account-help.pdf | 1 | Select Sign in, then Forgot password. |
| How many days do I have to ask for a refund? | refund-policy.pdf | 1 | You have 30 days from the day your order is delivered to ask for a refund. |
| Do I pay for a return from outside the United States? | refund-policy.pdf | 1 | a return fee of USD 12 is deducted from your refund. |
| What happens if my item arrives damaged? | refund-policy.pdf | 2 | We send a replacement or issue a full refund |
| How much is standard shipping to Canada? | shipping-policy.pdf | 1 | Canada 5 to 8 days 2 to 4 days USD 12.95 |
| When is shipping free? | shipping-policy.pdf | 1 | Standard shipping is free for orders of USD 75 or more |
| Can I change the delivery address? | shipping-policy.pdf | 2 | You can change the delivery address within 1 hour of placing the order |
| How long is the warranty on a backpack? | warranty-policy.pdf | 1 | Backpacks and bags: 36 months. |
| What happens if my faulty product cannot be repaired? | warranty-policy.pdf | 1 | If it cannot be repaired, we replace it with the same model |
| What if the product can be neither repaired nor replaced? | warranty-policy.pdf | 1-2 | If neither is possible, we issue a refund of the price you paid. |
| How do I delete my account? | account-help.pdf | 2 | open Account settings and select Delete account. |

## Topics left out on purpose

No document mentions these, so the right answer is "I don't know". The file and
page are where a reader would expect to find them.

| Topic | Closest file | Page |
|---|---|---|
| Gift cards | account-help.pdf | 2 |
| Exchanging an item for another size or colour | refund-policy.pdf | 1 |
| Price matching and price adjustments | shipping-policy.pdf | 1 |
| Physical stores and in-store pickup | shipping-policy.pdf | 1 |

## Features for extraction and chunking

- A table that holds answers: `shipping-policy.pdf`, page 1.
- The same footer on every page, with a changing page number: all four files.
- A sentence that starts at the bottom of one page and ends on the next:
  `warranty-policy.pdf`, pages 1 and 2.
- The answer about worn shoes, with the word "unworn": `refund-policy.pdf`,
  page 2.

## Changing a document

The sources are in `source/`: one HTML file for each PDF and a shared
stylesheet. Each `<div class="page">` is one page. The page breaks and the page
numbers are written by hand.

1. Edit the source.
2. Run `npm run fixtures:print`. It prints all four files with the installed
   Chrome or Edge. Set `CHROME_PATH` to use another executable. The committed
   files were printed with Chrome 159 on Windows, with the Arial font. Another
   version or system can move line breaks.
3. Look at every page. Text that does not fit in its page adds a page or runs
   into the footer.
4. Run `npx vitest run tests/fixtures.test.ts`, and update the tables above when
   a fact moved.
5. Commit the source and the four PDFs together. Printing changes the date
   inside each file, so an unchanged document changes too.
