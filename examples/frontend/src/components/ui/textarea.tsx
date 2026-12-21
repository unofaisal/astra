import * as React from "react";
import { cn } from "@/lib/utils";
import { useFieldProps } from "./form-fields";

/** A multi-line field that links itself to its surrounding <Field>. */
export function TextArea({ className, ...props }: React.ComponentProps<"textarea">) {
  const field = useFieldProps();
  return (
    <textarea
      {...field}
      className={cn(
        "w-full resize-y rounded-md border border-border bg-elevated px-3 py-2 text-sm leading-relaxed text-fg placeholder:text-subtle focus:border-ring/50 focus:outline-none focus:ring-2 focus:ring-ring/30",
        className,
      )}
      {...props}
    />
  );
}
