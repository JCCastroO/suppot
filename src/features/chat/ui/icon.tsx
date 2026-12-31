// The line icons of the design (docs/design/chat). Only decoration: the text
// beside one says what it means.

const paths = {
  arrow: "M5 12h13M13 6l6 6-6 6",
  clock: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 7v5l3 2",
  mail: "M3 5h18v14H3zM3 6l9 7 9-7",
  retry: "M4 12a8 8 0 1 0 3-6.2M7 2v4h4",
  warning: "M12 3L22 20H2ZM12 10v4M12 17v.2",
};

export function Icon({
  name,
  className,
}: {
  name: keyof typeof paths;
  className: string;
}) {
  return (
    <svg
      aria-hidden="true"
      data-icon={name}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="square"
      className={`flex-none ${className}`}
    >
      <path d={paths[name]} />
    </svg>
  );
}
