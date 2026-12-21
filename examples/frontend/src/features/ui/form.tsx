import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, Check, Eye, EyeOff, Loader2, Search, Upload } from "lucide-react";
import type { FieldSpec, FormSpec } from "@/features/ui/spec";
import { ConfirmGate } from "@/features/ui/actions";
import {
  displayValue,
  initialValues,
  isVisible,
  stepsOf,
  validateField,
  validateFields,
  visibleFields,
  type FormFiles,
  type FormValue,
  type FormValues,
} from "@/features/ui/form-logic";
import { useTokens } from "@/features/ui/tone";

export type FormResult = void | { ok: boolean; message?: string };
export type FormSubmit = (values: FormValues, files: FormFiles) => Promise<FormResult> | FormResult;

const textLike = new Set(["text", "email", "number", "search", "date", "time", "datetime"]);
const htmlType = (t: string) => (t === "datetime" ? "datetime-local" : t === "number" ? "text" : t);

function FieldControl({
  f,
  value,
  files,
  error,
  disabled,
  onChange,
  onFiles,
  onBlur,
}: {
  f: FieldSpec;
  value: FormValue;
  files: File[];
  error?: string;
  disabled: boolean;
  onChange: (v: FormValue) => void;
  onFiles: (files: File[]) => void;
  onBlur: () => void;
}) {
  const t = useTokens();
  const uid = useId();
  const id = `${uid}-${f.name}`;
  const helpId = `${id}-help`;
  const errId = `${id}-err`;
  const [reveal, setReveal] = useState(false);
  const describedBy =
    [f.help ? helpId : "", error ? errId : ""].filter(Boolean).join(" ") || undefined;
  const common = {
    id,
    disabled: disabled || f.disabled,
    "aria-invalid": error ? true : undefined,
    "aria-required": f.required || undefined,
    "aria-describedby": describedBy,
    onBlur,
  } as const;
  const box = `w-full ${t.input} transition-[border-color,box-shadow] duration-(--motion-quick)`;
  const label = (
    <span className="mb-1.5 block text-[13px]">
      {f.label}
      {f.required && (
        <span aria-hidden className="ml-0.5 text-danger">
          *
        </span>
      )}
    </span>
  );

  let control: ReactNode;
  if (textLike.has(f.type) || f.type === "secret") {
    const secret = f.type === "secret";
    control = (
      <div className="relative">
        {f.type === "search" && (
          <Search
            size={15}
            className={`pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 ${t.subtle}`}
          />
        )}
        <input
          {...common}
          type={secret ? (reveal ? "text" : "password") : htmlType(f.type)}
          inputMode={f.type === "number" ? "decimal" : undefined}
          autoComplete={secret ? "off" : undefined}
          value={String(value ?? "")}
          placeholder={f.placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={`${box} h-11 rounded-full ${f.type === "search" ? "pl-10" : "px-4"} ${secret ? "pr-11" : "pr-4"} text-[15px]`}
        />
        {secret && (
          <button
            type="button"
            aria-label={reveal ? "Hide" : "Show"}
            aria-pressed={reveal}
            onClick={() => setReveal((r) => !r)}
            className={`absolute top-1/2 right-3 -translate-y-1/2 rounded-full p-1 ${t.muted} hover:opacity-80 focus-visible:outline-2 ${t.focus}`}
          >
            {reveal ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        )}
      </div>
    );
  } else if (f.type === "textarea") {
    control = (
      <textarea
        {...common}
        rows={3}
        value={String(value ?? "")}
        placeholder={f.placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`${box} resize-y rounded-2xl px-4 py-3 text-[15px] leading-snug`}
      />
    );
  } else if (f.type === "select") {
    control = (
      <select
        {...common}
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
        className={`${box} h-11 rounded-full px-4 text-[15px]`}
      >
        {!f.required || value === "" ? (
          <option value="">{f.placeholder ?? "Choose…"}</option>
        ) : null}
        {f.options?.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  } else if (f.type === "checkbox" || f.type === "toggle") {
    const on = value === true;
    control =
      f.type === "toggle" ? (
        <button
          {...common}
          type="button"
          role="switch"
          aria-checked={on}
          onClick={() => onChange(!on)}
          className={`relative h-7 w-12 rounded-full transition-colors duration-(--motion-quick) focus-visible:outline-2 ${t.focus} ${on ? t.barStrong : t.bar}`}
        >
          <span
            className={`absolute top-0.5 left-0.5 size-6 rounded-full bg-white shadow transition-transform duration-(--motion-quick) ease-(--ease-out) ${on ? "translate-x-5" : ""}`}
          />
        </button>
      ) : (
        <input
          {...common}
          type="checkbox"
          checked={on}
          onChange={(e) => onChange(e.target.checked)}
          className="size-5 accent-current"
        />
      );
  } else if (f.type === "radio" || f.type === "segmented") {
    control =
      f.type === "radio" ? (
        <div role="radiogroup" aria-labelledby={`${id}-l`} className="grid gap-2">
          {f.options?.map((o) => (
            <label
              key={o.value}
              className={`flex cursor-pointer items-center gap-3 rounded-xl px-3.5 py-2.5 text-[15px] ${t.well} ${t.wellHover}`}
            >
              <input
                type="radio"
                name={id}
                value={o.value}
                checked={value === o.value}
                disabled={disabled || f.disabled}
                onChange={() => onChange(o.value)}
                onBlur={onBlur}
                className="size-4 accent-current"
              />
              {o.label}
            </label>
          ))}
        </div>
      ) : (
        <div
          role="radiogroup"
          aria-labelledby={`${id}-l`}
          className={`flex gap-1 rounded-full p-1 ${t.well}`}
        >
          {f.options?.map((o) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={value === o.value}
              disabled={disabled || f.disabled}
              onClick={() => onChange(o.value)}
              className={`h-9 flex-1 rounded-full px-3 text-[14px] transition-colors duration-(--motion-quick) focus-visible:outline-2 ${t.focus} ${value === o.value ? "bg-white text-[#15161a] shadow-sm" : `${t.muted} ${t.wellHover}`}`}
            >
              {o.label}
            </button>
          ))}
        </div>
      );
  } else if (f.type === "multiselect") {
    const picked = Array.isArray(value) ? value : [];
    control = (
      <div role="group" aria-labelledby={`${id}-l`} className="flex flex-wrap gap-2">
        {f.options?.map((o) => {
          const on = picked.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              disabled={disabled || f.disabled}
              onClick={() =>
                onChange(on ? picked.filter((x) => x !== o.value) : [...picked, o.value])
              }
              className={`flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[14px] transition-colors duration-(--motion-quick) focus-visible:outline-2 ${t.focus} ${on ? "bg-[#1c1c1e] text-white" : `${t.well} ${t.wellHover}`}`}
            >
              {on && <Check size={13} />}
              {o.label}
            </button>
          );
        })}
      </div>
    );
  } else {
    control = (
      <div>
        <label
          className={`flex h-11 cursor-pointer items-center gap-2 rounded-full px-4 text-[15px] ${t.well} ${t.wellHover}`}
        >
          <Upload size={15} />
          <span className="truncate">
            {files.length
              ? files.map((x) => x.name).join(", ")
              : (f.placeholder ?? "Choose a file")}
          </span>
          <input
            {...common}
            type="file"
            accept={f.accept}
            multiple
            className="sr-only"
            onChange={(e) => onFiles(Array.from(e.target.files ?? []))}
          />
        </label>
      </div>
    );
  }

  const inline = f.type === "checkbox" || f.type === "toggle";
  const labelled = f.type === "radio" || f.type === "segmented" || f.type === "multiselect";
  return (
    <div className="min-w-0">
      {inline ? (
        <div className="flex items-center justify-between gap-4">
          <label htmlFor={id} className="text-[15px]">
            {f.label}
            {f.required && (
              <span aria-hidden className="ml-0.5 text-danger">
                *
              </span>
            )}
          </label>
          {control}
        </div>
      ) : labelled ? (
        <>
          <span id={`${id}-l`}>{label}</span>
          {control}
        </>
      ) : (
        <>
          <label htmlFor={id}>{label}</label>
          {control}
        </>
      )}
      {f.help && !error && (
        <p id={helpId} className={`mt-1.5 text-[12.5px] leading-snug ${t.subtle}`}>
          {f.help}
        </p>
      )}
      {error && (
        <p
          id={errId}
          role="alert"
          className="mt-1.5 flex items-center gap-1.5 text-[12.5px] leading-snug text-danger"
        >
          <AlertCircle size={13} className="shrink-0" />
          {error}
        </p>
      )}
    </div>
  );
}

type Phase = "editing" | "review" | "submitting" | "success" | "error";

/**
 * A form, drawn from a spec. Works the same in a card, a panel, a dialog or
 * the chat: required marks, inline validation (once a field is touched, and
 * for all fields on Next/Submit), conditional fields, steps with a review
 * step, a confirmation before the final submit, and clear sending / success /
 * failure states. What to do with the answers is the host's `onSubmit`.
 */
export function FormView({
  spec,
  onSubmit,
  onCancel,
  onDone,
  disabled = false,
  hideHeader = false,
}: {
  spec: FormSpec;
  onSubmit: FormSubmit;
  onCancel?: () => void;
  onDone?: (message?: string) => void;
  disabled?: boolean;
  hideHeader?: boolean;
}) {
  const t = useTokens();
  const steps = useMemo(() => stepsOf(spec), [spec]);
  const multi = steps.length > 1;
  const wantsReview = spec.review || (multi && spec.review !== false);
  const [values, setValues] = useState<FormValues>(() => initialValues(spec));
  const [files, setFiles] = useState<FormFiles>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<Phase>("editing");
  const [message, setMessage] = useState("");
  const [asking, setAsking] = useState(false);
  const root = useRef<HTMLFormElement>(null);
  const current = steps[step];
  const lastStep = step === steps.length - 1;
  const busy = phase === "submitting";

  const setValue = (f: FieldSpec, v: FormValue) => {
    const next = { ...values, [f.name]: v };
    setValues(next);
    if (touched[f.name] || errors[f.name]) {
      const e = validateField(f, next, files);
      setErrors((old) => {
        const copy = { ...old };
        if (e) copy[f.name] = e;
        else delete copy[f.name];
        return copy;
      });
    }
  };
  const blur = (f: FieldSpec) => {
    setTouched((t0) => ({ ...t0, [f.name]: true }));
    const e = validateField(f, values, files);
    setErrors((old) => {
      const copy = { ...old };
      if (e) copy[f.name] = e;
      else delete copy[f.name];
      return copy;
    });
  };

  const check = (fields: FieldSpec[]) => {
    const errs = validateFields(fields, values, files);
    setErrors((old) => ({
      ...old,
      ...Object.fromEntries(fields.map((f) => [f.name, ""])),
      ...errs,
    }));
    setTouched((t0) => ({ ...t0, ...Object.fromEntries(fields.map((f) => [f.name, true])) }));
    const first = visibleFields(fields, values).find((f) => errs[f.name]);
    if (first) root.current?.querySelector<HTMLElement>(`[id$="-${first.name}"]`)?.focus();
    return Object.keys(errs).length === 0;
  };

  const doSubmit = async () => {
    setPhase("submitting");
    setMessage("");
    try {
      const out = await onSubmit(values, files);
      if (out && out.ok === false) {
        setMessage(out.message ?? "Something went wrong. Your answers are kept; try again.");
        setPhase("error");
        return;
      }
      setMessage(spec.successMessage ?? (out && out.message) ?? "Done.");
      setPhase("success");
      onDone?.(spec.successMessage ?? (out && out.message) ?? undefined);
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Something went wrong. Your answers are kept; try again.",
      );
      setPhase("error");
    }
  };

  const advance = () => {
    if (!check(current.fields)) return;
    if (!lastStep) return setStep(step + 1);
    if (wantsReview && phase !== "review") return setPhase("review");
    if (spec.confirm) return setAsking(true);
    void doSubmit();
  };

  if (phase === "success") {
    return (
      <div role="status" className="flex items-center gap-3 py-2 animate-enter">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-success/20 text-success">
          <Check size={18} />
        </span>
        <p className="text-[15px] leading-snug">{message}</p>
      </div>
    );
  }

  const fieldsNow = phase === "review" ? [] : visibleFields(current.fields, values);
  const submitText = spec.submitLabel ?? "Submit";
  return (
    <form
      ref={root}
      noValidate
      aria-label={spec.title}
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) advance();
      }}
      className="space-y-4"
    >
      {!hideHeader && (spec.title || spec.description) && (
        <header>
          {spec.title && <h3 className="text-[16px] font-normal">{spec.title}</h3>}
          {spec.description && (
            <p className={`mt-1 text-[14px] leading-snug ${t.muted}`}>{spec.description}</p>
          )}
        </header>
      )}
      {multi && (
        <div
          aria-label={`Step ${step + 1} of ${steps.length}`}
          className="flex items-center gap-1.5"
        >
          {steps.map((s, i) => (
            <span
              key={s.id}
              className={`h-1 flex-1 rounded-full transition-colors duration-(--motion-fast) ${i <= step ? t.barStrong : t.track}`}
            />
          ))}
          <span className={`ml-2 text-xs tabular-nums ${t.muted}`}>
            {step + 1}/{steps.length}
          </span>
        </div>
      )}
      {multi && phase !== "review" && (
        <div>
          <h4 className="text-[15px] font-normal">{current.title}</h4>
          {current.description && <p className={`text-[13px] ${t.muted}`}>{current.description}</p>}
        </div>
      )}

      {phase === "review" ? (
        <dl
          className={`divide-y rounded-2xl px-4 ${t.well} ${t.hairline}`}
          aria-label="Review your answers"
        >
          {steps
            .flatMap((s) => visibleFields(s.fields, values))
            .map((f) => (
              <div
                key={f.name}
                className={`flex justify-between gap-4 py-2.5 text-[14.5px] ${t.hairline}`}
              >
                <dt className={t.muted}>{f.label}</dt>
                <dd className="min-w-0 truncate text-right">{displayValue(f, values, files)}</dd>
              </div>
            ))}
        </dl>
      ) : (
        fieldsNow.map((f) => (
          <div key={f.name} className="animate-enter">
            <FieldControl
              f={f}
              value={values[f.name]}
              files={files[f.name] ?? []}
              error={errors[f.name] || undefined}
              disabled={disabled || busy}
              onChange={(v) => setValue(f, v)}
              onFiles={(fl) => {
                setFiles((old) => ({ ...old, [f.name]: fl }));
                setErrors((old) => ({ ...old, [f.name]: "" }));
              }}
              onBlur={() => blur(f)}
            />
          </div>
        ))
      )}

      {phase === "error" && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-xl bg-danger/15 px-3.5 py-2.5 text-[14px] leading-snug text-danger"
        >
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          {message}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
        {onCancel && phase === "editing" && step === 0 && (
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className={`${t.btn.ghost} h-11 rounded-[14px] px-5 text-[15px]`}
          >
            {spec.cancelLabel ?? "Cancel"}
          </button>
        )}
        {(step > 0 || phase === "review") && (
          <button
            type="button"
            disabled={busy}
            onClick={() => (phase === "review" ? setPhase("editing") : setStep(step - 1))}
            className={`${t.btn.ghost} h-11 rounded-[14px] px-5 text-[15px]`}
          >
            Back
          </button>
        )}
        <button
          type="submit"
          disabled={busy || disabled}
          className={`${t.btn.primary} h-11 min-w-28 rounded-[14px] px-5 text-[15px]`}
        >
          {busy && <Loader2 size={15} className="animate-spin" />}
          {phase === "review" || (lastStep && !wantsReview)
            ? phase === "error"
              ? "Try again"
              : submitText
            : lastStep
              ? "Review"
              : "Next"}
        </button>
      </div>
      {spec.confirm && (
        <ConfirmGate
          open={asking}
          onOpenChange={setAsking}
          title={spec.confirm.title ?? submitText}
          body={spec.confirm.body}
          confirmLabel={spec.confirm.confirmLabel ?? submitText}
          onConfirm={doSubmit}
        />
      )}
    </form>
  );
}

export { isVisible };
