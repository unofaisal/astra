import { useNow } from "@/hooks/use-now";

/** The big date and time shown at the left when the panels are hidden. */
export function Clock() {
  const now = useNow(15_000);
  const day = now.toLocaleDateString(undefined, { weekday: "short" });
  const date = now.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const time = now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return (
    <div
      aria-label="Date and time"
      className="pointer-events-none absolute top-1/2 left-16 hidden -translate-y-1/2 text-[52px] leading-[0.93] tracking-[-0.03em] text-fg min-[900px]:block"
    >
      {day}
      <br />
      {date}
      <br />
      {time}
    </div>
  );
}
