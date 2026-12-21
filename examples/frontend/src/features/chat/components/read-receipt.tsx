/**
 * The line under the message you just sent: "Sending" until the agent has it, then "Read" with dots that
 * move while it works (Hark's delivery receipt). It goes away when the reply is done.
 */
export function ReadReceipt({ state }: { state: "sending" | "read" }) {
  const label = state === "sending" ? "Sending" : "Read";
  return (
    <div
      role="status"
      aria-label={state === "sending" ? "Sending your message" : "Read. The agent is working on it"}
      className="-mt-1 flex animate-fade items-center justify-end gap-2 pr-3 text-[12.5px] text-subtle"
    >
      <span aria-hidden className="flex items-center gap-[3px]">
        <span className="size-[5px] rounded-full bg-current opacity-80" />
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="size-[3px] rounded-full bg-current"
            style={{ animation: `pulse-dot 1s ease-in-out ${i * 0.18}s infinite` }}
          />
        ))}
      </span>
      <span>{label}</span>
    </div>
  );
}
