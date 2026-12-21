import type { FieldSpec, FormSpec } from "@/features/ui/spec";

export type FormValue = string | boolean | string[];
export type FormValues = Record<string, FormValue>;
export type FormFiles = Record<string, File[]>;

export const stepsOf = (spec: FormSpec) =>
  spec.steps ?? [{ id: "main", title: spec.title ?? "", fields: spec.fields ?? [] }];

export function initialValues(spec: FormSpec): FormValues {
  const out: FormValues = {};
  for (const step of stepsOf(spec)) {
    for (const f of step.fields) {
      const d = f.default;
      if (f.type === "multiselect") out[f.name] = Array.isArray(d) ? d.map(String) : [];
      else if (f.type === "checkbox" || f.type === "toggle")
        out[f.name] = d === true || d === "true";
      else if (f.type === "select" || f.type === "radio" || f.type === "segmented")
        out[f.name] =
          d !== undefined ? String(d) : f.type === "select" ? "" : (f.options?.[0]?.value ?? "");
      else out[f.name] = d !== undefined && !Array.isArray(d) ? String(d) : "";
    }
  }
  return out;
}

/** A conditional field is shown (and required) only while its condition holds. */
export function isVisible(f: FieldSpec, values: FormValues): boolean {
  const c = f.showIf;
  if (!c) return true;
  const v = values[c.field];
  if (c.truthy !== undefined) return Boolean(Array.isArray(v) ? v.length : v) === c.truthy;
  if (c.in) return c.in.some((x) => String(x) === String(v));
  if (c.equals !== undefined) return String(c.equals) === String(v);
  return Boolean(Array.isArray(v) ? v.length : v);
}

export function visibleFields(fields: FieldSpec[], values: FormValues) {
  return fields.filter((f) => isVisible(f, values));
}

const isEmpty = (v: FormValue | undefined, files: File[] | undefined, f: FieldSpec) => {
  if (f.type === "file") return !files || files.length === 0;
  if (f.type === "checkbox") return v !== true;
  if (Array.isArray(v)) return v.length === 0;
  return v === undefined || v === "" || (typeof v === "string" && v.trim() === "");
};

/** The first problem with one field, as a sentence for the person, or null. */
export function validateField(
  f: FieldSpec,
  values: FormValues,
  files: FormFiles = {},
): string | null {
  const v = values[f.name];
  if (f.disabled) return null;
  if (isEmpty(v, files[f.name], f))
    return f.required
      ? f.type === "checkbox"
        ? "Please tick this to continue."
        : "This is required."
      : null;
  const rule = f.validate;
  if (typeof v === "string") {
    if (f.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()))
      return rule?.message ?? "Enter a valid email address.";
    if (rule?.minLength !== undefined && v.length < rule.minLength)
      return rule.message ?? `Use at least ${rule.minLength} characters.`;
    if (rule?.maxLength !== undefined && v.length > rule.maxLength)
      return rule.message ?? `Use at most ${rule.maxLength} characters.`;
    if (f.type === "number" || rule?.min !== undefined || rule?.max !== undefined) {
      const n = Number(v);
      if (f.type === "number" && Number.isNaN(n)) return rule?.message ?? "Enter a number.";
      if (rule?.min !== undefined && n < rule.min)
        return rule.message ?? `Must be at least ${rule.min}.`;
      if (rule?.max !== undefined && n > rule.max)
        return rule.message ?? `Must be at most ${rule.max}.`;
    }
    if (rule?.pattern) {
      try {
        if (!new RegExp(rule.pattern).test(v)) return rule.message ?? "That doesn't look right.";
      } catch {
        /* a bad pattern from a model must not break the form */
      }
    }
  }
  return null;
}

export function validateFields(
  fields: FieldSpec[],
  values: FormValues,
  files: FormFiles = {},
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const f of visibleFields(fields, values)) {
    const e = validateField(f, values, files);
    if (e) errors[f.name] = e;
  }
  return errors;
}

/** What to show for a value on the review step. Secrets are never echoed. */
export function displayValue(f: FieldSpec, values: FormValues, files: FormFiles): string {
  if (f.type === "secret") return values[f.name] ? "••••••••" : "—";
  if (f.type === "file") return files[f.name]?.map((x) => x.name).join(", ") || "—";
  const v = values[f.name];
  const label = (val: string) => f.options?.find((o) => o.value === val)?.label ?? val;
  if (Array.isArray(v)) return v.length ? v.map(label).join(", ") : "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return v ? label(v) : "—";
}

/** Splits submitted values into what the agent may see and what must be stored server-side. */
export function splitSecrets(spec: FormSpec, values: FormValues) {
  const plain: FormValues = {};
  const secrets: Record<string, string> = {};
  for (const step of stepsOf(spec)) {
    for (const f of visibleFields(step.fields, values)) {
      const v = values[f.name];
      if (f.type === "secret") {
        if (typeof v === "string" && v) secrets[f.secretName ?? f.name] = v;
      } else if (v !== undefined) plain[f.name] = v;
    }
  }
  return { plain, secrets };
}
