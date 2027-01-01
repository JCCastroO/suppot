import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { UtcTime } from "./utc-time";

it("shows the UTC date of a time that is on the next day locally", () => {
  const date = new Date("2027-01-02T23:05:00Z");
  expect(date.getDate()).toBe(3);

  expect(renderToStaticMarkup(<UtcTime date={date} />)).toMatch(
    />Jan 2, 2027, 11:05\sPM UTC</,
  );
});
