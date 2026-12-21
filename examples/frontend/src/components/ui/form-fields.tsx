import { createContext, useContext, useId, type ReactNode } from "react";

/**
 * A labelled form row. The label is tied to the control (and the hint to it
 * as a description) through context, so `Input`, `Select` and `TextArea`
 * pick the right ids up automatically — screen readers announce
 * "Name, edit text" and a label click focuses the field.
 */
type FieldIds = { id: string; hintId: string; hasHint: boolean };
const FieldContext = createContext<FieldIds | null>(null);

/** Ids for the control inside the nearest <Field>, or undefined outside one. */
export function useFieldProps(): { id?: string; "aria-describedby"?: string } {
  const f = useContext(FieldContext);
  return f ? { id: f.id, "aria-describedby": f.hasHint ? f.hintId : undefined } : {};
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const base = useId();
  const ids: FieldIds = { id: `${base}-control`, hintId: `${base}-hint`, hasHint: !!hint };
  return (
    <FieldContext.Provider value={ids}>
      <div>
        <label htmlFor={ids.id} className="mb-1.5 block text-xs font-medium text-muted">
          {label}
        </label>
        {children}
        {hint && (
          <p id={ids.hintId} className="mt-1 text-2xs leading-relaxed text-subtle">
            {hint}
          </p>
        )}
      </div>
    </FieldContext.Provider>
  );
}

export function Select({
  value,
  onChange,
  children,
}: {
  value: string;
  onChange: (v: string) => void;
  children: ReactNode;
}) {
  const field = useFieldProps();
  return (
    <select
      {...field}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-10 w-full rounded-md border border-border bg-elevated px-3 text-sm text-fg focus:border-ring/50 focus:outline-none focus:ring-2 focus:ring-ring/30"
    >
      {children}
    </select>
  );
}
