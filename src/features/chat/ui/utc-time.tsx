const dateAndTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/** The date and time of the admin pages, in UTC and labelled so. */
export function UtcTime({ date }: { date: Date }) {
  return (
    <time dateTime={date.toISOString()}>{dateAndTime.format(date)} UTC</time>
  );
}
