/**
 * The contract for everything the agent (or code) can put on screen: cards,
 * panels and forms are all just trees of `Block`s described as plain JSON.
 * The same renderer draws them in chat, on the home column and in dialogs, so
 * a new kind of card is a new spec, not a new component.
 *
 * Specs written by a model are untrusted. `sanitize*` turns whatever arrived
 * into something safe to render (unknown parts dropped, strings capped, only
 * https links and images) and never throws. Keep it in step with
 * astra/tools/ui_tools/spec.py, which validates the same shapes before they leave the server.
 */

export type Tone = "neutral" | "success" | "warning" | "danger" | "info" | "running";

export type ActionSpec = {
  id: string;
  label: string;
  icon?: string;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  /** Ask first. Sensitive actions (`sensitive: true`) get a default confirmation. */
  confirm?: { title?: string; body?: string; confirmLabel?: string };
  sensitive?: boolean;
  /** Don't draw the message as something the person said; the card shows what happened. */
  silent?: boolean;
  /** Said to the agent, as the person, when the action is chosen. */
  message?: string;
  /** Opens a page (https only). */
  href?: string;
};

export type FieldType =
  | "text"
  | "email"
  | "number"
  | "textarea"
  | "search"
  | "select"
  | "multiselect"
  | "date"
  | "time"
  | "datetime"
  | "checkbox"
  | "radio"
  | "toggle"
  | "segmented"
  | "file"
  | "secret";

export type FieldSpec = {
  name: string;
  type: FieldType;
  label: string;
  placeholder?: string;
  help?: string;
  required?: boolean;
  disabled?: boolean;
  default?: string | number | boolean | string[];
  options?: { value: string; label: string }[];
  /** A `secret` field is never sent to the agent: it is stored on the server under this name and the agent refers to it by name. */
  secretName?: string;
  validate?: {
    pattern?: string;
    min?: number;
    max?: number;
    minLength?: number;
    maxLength?: number;
    message?: string;
  };
  /** Only show (and require) this field while another field has a value. */
  showIf?: {
    field: string;
    equals?: string | boolean | number;
    in?: (string | number | boolean)[];
    truthy?: boolean;
  };
  accept?: string;
};

export type FormSpec = {
  id: string;
  title?: string;
  description?: string;
  fields?: FieldSpec[];
  /** Multi-step: each step has its own fields, validated before moving on. */
  steps?: { id: string; title: string; description?: string; fields: FieldSpec[] }[];
  submitLabel?: string;
  cancelLabel?: string;
  /** Show a read-only review of the answers before the final submit. */
  review?: boolean;
  confirm?: { title?: string; body?: string; confirmLabel?: string };
  successMessage?: string;
};

export type ListItem = {
  id: string;
  title: string;
  subtitle?: string;
  meta?: string;
  value?: string;
  image?: string;
  icon?: string;
  checked?: boolean;
  tone?: Tone;
  actions?: ActionSpec[];
};

export type Block =
  | { type: "text"; text: string; lead?: boolean; size?: "sm" | "md" | "lg" }
  | {
      type: "stats";
      items: { label: string; value: string; delta?: string; tone?: Tone; hint?: string }[];
    }
  | {
      type: "chart";
      kind: "bar" | "line";
      title?: string;
      data: { x: string; y: number }[];
      unit?: string;
      highlightLast?: boolean;
    }
  | {
      type: "progress";
      items: {
        label: string;
        value: number;
        max?: number;
        caption?: string;
        steps?: string[];
        step?: number;
      }[];
    }
  | {
      type: "list";
      variant: "rows" | "tiles" | "tasks" | "transactions";
      items: ListItem[];
      empty?: string;
    }
  | {
      type: "table";
      columns: { key: string; label: string; align?: "left" | "right" }[];
      rows: Record<string, string>[];
      caption?: string;
    }
  | {
      type: "kv";
      rows: {
        label: string;
        value: string;
        muted?: boolean;
        strong?: boolean;
        divider?: boolean;
      }[];
    }
  | { type: "calendar"; month: string; marked: { date: string; label?: string; tone?: Tone }[] }
  | {
      type: "media";
      title: string;
      subtitle?: string;
      image?: string;
      playing?: boolean;
      progress?: number;
      actions?: ActionSpec[];
    }
  | { type: "form"; form: FormSpec }
  | {
      type: "tabs";
      variant?: "segmented" | "pager";
      tabs: { id: string; label: string; blocks: Block[] }[];
    }
  | { type: "section"; title: string; defaultOpen?: boolean; blocks: Block[] }
  | { type: "notice"; tone: Tone; text: string }
  | { type: "buttons"; actions: ActionSpec[] }
  | { type: "divider" };

export type CardKind =
  | "info"
  | "action"
  | "approval"
  | "notification"
  | "recommendation"
  | "task"
  | "progress"
  | "stat"
  | "form"
  | "interactive";

export type CardSpec = {
  id?: string;
  kind?: CardKind;
  /** paper: the light card of Hark's chat; glass: the dark one. */
  tone?: "paper" | "glass";
  /** A named icon, an emoji, an https image, or `site:example.com` for that site's icon. */
  icon?: string;
  /** Several icons overlapped, for content from more than one site. Wins over `icon`. */
  icons?: string[];
  title?: string;
  description?: string;
  /** A timestamp or short text, shown small beside the title. */
  meta?: string;
  status?: { label: string; tone?: Tone };
  blocks?: Block[];
  actions?: ActionSpec[];
  secondary?: ActionSpec[];
  footer?: string;
  /** Collapse the body to this height (px) with a toggle. */
  collapsedHeight?: number;
  defaultOpen?: boolean;
  menu?: ActionSpec[];
  dismissible?: boolean;
  archivable?: boolean;
};

export type PanelSpec = {
  id: string;
  title: string;
  description?: string;
  icon?: string;
  icons?: string[];
  blocks?: Block[];
  actions?: ActionSpec[];
  /** Message sent to the agent when the person taps refresh. */
  refresh?: string;
  settings?: FormSpec;
  status?: { label: string; tone?: Tone };
  updatedAt?: string;
  error?: string;
  empty?: string;
  loading?: boolean;
  defaultCollapsed?: boolean;
};

// ── sanitizing ──────────────────────────────────────────────────────

const MAX_DEPTH = 4;
const MAX_BLOCKS = 40;
const TONES: Tone[] = ["neutral", "success", "warning", "danger", "info", "running"];
const FIELD_TYPES: FieldType[] = [
  "text",
  "email",
  "number",
  "textarea",
  "search",
  "select",
  "multiselect",
  "date",
  "time",
  "datetime",
  "checkbox",
  "radio",
  "toggle",
  "segmented",
  "file",
  "secret",
];
const CARD_KINDS: CardKind[] = [
  "info",
  "action",
  "approval",
  "notification",
  "recommendation",
  "task",
  "progress",
  "stat",
  "form",
  "interactive",
];

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 400): string | undefined =>
  typeof v === "string" || typeof v === "number" ? String(v).slice(0, max) : undefined;
const req = (v: unknown, max = 400) => str(v, max) ?? "";
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const oneOf = <T extends string>(v: unknown, all: readonly T[]): T | undefined =>
  all.includes(v as T) ? (v as T) : undefined;
const slug = (v: unknown, fallback: string) =>
  (str(v, 60) ?? fallback).replace(/[^\w.:-]/g, "_") || fallback;

/** Links and images from a model are https only: no javascript:, data: or http: URLs. */
export function safeUrl(v: unknown): string | undefined {
  const s = str(v, 2000);
  if (!s) return undefined;
  try {
    const u = new URL(s);
    return u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function sanitizeAction(raw: unknown, i = 0): ActionSpec | null {
  if (!isRec(raw)) return null;
  const label = str(raw.label, 60);
  if (!label) return null;
  const c = isRec(raw.confirm) ? raw.confirm : undefined;
  return {
    id: slug(raw.id, `action-${i}`),
    label,
    icon: str(raw.icon, 30),
    variant: oneOf(raw.variant, ["primary", "secondary", "ghost", "danger"] as const),
    sensitive: bool(raw.sensitive),
    silent: bool(raw.silent),
    confirm: c
      ? { title: str(c.title, 80), body: str(c.body, 300), confirmLabel: str(c.confirmLabel, 40) }
      : undefined,
    message: str(raw.message, 1000),
    href: safeUrl(raw.href),
  };
}
/** An icon reference: a name, an emoji, an https image, or site:domain. Anything else is dropped. */
export function sanitizeIcon(v: unknown): string | undefined {
  const s = str(v, 120);
  if (!s) return undefined;
  if (s.startsWith("site:"))
    return /^site:[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s) ? s.toLowerCase() : undefined;
  if (s.startsWith("https:")) return safeUrl(s);
  // A name (card, plane) or a short emoji; anything else (a URL, a path) is not an icon.
  if (/^[a-z][\w-]{0,29}$/i.test(s)) return s;
  return [...s].length <= 2 && !/[\w:/.]/.test(s) ? s : undefined;
}
const iconList = (v: unknown) =>
  list(v, 4)
    .map(sanitizeIcon)
    .filter((x): x is string => Boolean(x));
const actions = (v: unknown, max = 6) =>
  list(v, max)
    .map(sanitizeAction)
    .filter((a): a is ActionSpec => a !== null);

function sanitizeField(raw: unknown, i: number): FieldSpec | null {
  if (!isRec(raw)) return null;
  const type = oneOf(raw.type, FIELD_TYPES) ?? "text";
  const name = slug(raw.name, `field_${i}`);
  const v = isRec(raw.validate) ? raw.validate : undefined;
  const s = isRec(raw.showIf) ? raw.showIf : undefined;
  const d = raw.default;
  return {
    name,
    type,
    label: req(raw.label, 80) || name,
    placeholder: str(raw.placeholder, 120),
    help: str(raw.help, 240),
    required: bool(raw.required),
    disabled: bool(raw.disabled),
    default: Array.isArray(d)
      ? d.map((x) => String(x)).slice(0, 20)
      : typeof d === "string" || typeof d === "number" || typeof d === "boolean"
        ? d
        : undefined,
    options: list(raw.options, 50)
      .map((o) =>
        isRec(o)
          ? { value: req(o.value, 80), label: req(o.label ?? o.value, 80) }
          : typeof o === "string"
            ? { value: o.slice(0, 80), label: o.slice(0, 80) }
            : null,
      )
      .filter((o): o is { value: string; label: string } => o !== null && o.value !== ""),
    secretName: type === "secret" ? slug(raw.secretName, name) : undefined,
    validate: v
      ? {
          pattern: str(v.pattern, 200),
          min: num(v.min),
          max: num(v.max),
          minLength: num(v.minLength),
          maxLength: num(v.maxLength),
          message: str(v.message, 160),
        }
      : undefined,
    showIf:
      s && str(s.field, 60)
        ? {
            field: slug(s.field, ""),
            equals:
              typeof s.equals === "string" ||
              typeof s.equals === "number" ||
              typeof s.equals === "boolean"
                ? s.equals
                : undefined,
            in: Array.isArray(s.in)
              ? (s.in.filter((x) => ["string", "number", "boolean"].includes(typeof x)) as (
                  string | number | boolean
                )[])
              : undefined,
            truthy: bool(s.truthy),
          }
        : undefined,
    accept: str(raw.accept, 100),
  };
}

export function sanitizeForm(raw: unknown): FormSpec | null {
  if (!isRec(raw)) return null;
  const fields = list(raw.fields, 40)
    .map(sanitizeField)
    .filter((f): f is FieldSpec => f !== null);
  const steps = list(raw.steps, 8)
    .map((st, i) =>
      isRec(st)
        ? {
            id: slug(st.id, `step-${i}`),
            title: req(st.title, 80) || `Step ${i + 1}`,
            description: str(st.description, 240),
            fields: list(st.fields, 40)
              .map(sanitizeField)
              .filter((f): f is FieldSpec => f !== null),
          }
        : null,
    )
    .filter((s): s is NonNullable<typeof s> => s !== null && s.fields.length > 0);
  if (fields.length === 0 && steps.length === 0) return null;
  const c = isRec(raw.confirm) ? raw.confirm : undefined;
  return {
    id: slug(raw.id, "form"),
    title: str(raw.title, 100),
    description: str(raw.description, 300),
    fields: steps.length ? undefined : fields,
    steps: steps.length ? steps : undefined,
    submitLabel: str(raw.submitLabel, 40),
    cancelLabel: str(raw.cancelLabel, 40),
    review: bool(raw.review),
    confirm: c
      ? { title: str(c.title, 80), body: str(c.body, 300), confirmLabel: str(c.confirmLabel, 40) }
      : undefined,
    successMessage: str(raw.successMessage, 200),
  };
}

function sanitizeItem(raw: unknown, i: number): ListItem | null {
  if (!isRec(raw)) return null;
  const title = str(raw.title, 200);
  if (!title) return null;
  return {
    id: slug(raw.id, `item-${i}`),
    title,
    subtitle: str(raw.subtitle, 240),
    meta: str(raw.meta, 120),
    value: str(raw.value, 60),
    image: safeUrl(raw.image),
    icon: sanitizeIcon(raw.icon),
    checked: bool(raw.checked),
    tone: oneOf(raw.tone, TONES),
    actions: actions(raw.actions, 3),
  };
}

export function sanitizeBlocks(raw: unknown, depth = 0): Block[] {
  if (depth > MAX_DEPTH) return [];
  const out: Block[] = [];
  for (const b of list(raw, MAX_BLOCKS)) {
    if (!isRec(b)) continue;
    const block = sanitizeBlock(b, depth);
    if (block) out.push(block);
  }
  return out;
}

function sanitizeBlock(b: Rec, depth: number): Block | null {
  switch (b.type) {
    case "text": {
      const text = str(b.text, 4000);
      return text
        ? {
            type: "text",
            text,
            lead: bool(b.lead),
            size: oneOf(b.size, ["sm", "md", "lg"] as const),
          }
        : null;
    }
    case "stats": {
      const items = list(b.items, 8).flatMap((x) =>
        isRec(x) && str(x.label, 60) && str(x.value, 40)
          ? [
              {
                label: req(x.label, 60),
                value: req(x.value, 40),
                delta: str(x.delta, 40),
                tone: oneOf(x.tone, TONES),
                hint: str(x.hint, 120),
              },
            ]
          : [],
      );
      return items.length ? { type: "stats", items } : null;
    }
    case "chart": {
      const data = list(b.data, 120).flatMap((p) =>
        isRec(p) && num(p.y) !== undefined ? [{ x: req(p.x, 24), y: p.y as number }] : [],
      );
      return data.length
        ? {
            type: "chart",
            kind: b.kind === "line" ? "line" : "bar",
            title: str(b.title, 80),
            data,
            unit: str(b.unit, 8),
            highlightLast: bool(b.highlightLast),
          }
        : null;
    }
    case "progress": {
      const items = list(b.items, 12).flatMap((x) => {
        if (!isRec(x) || !str(x.label, 80) || num(x.value) === undefined) return [];
        const steps = list(x.steps, 8)
          .map((s) => req(s, 24))
          .filter(Boolean);
        return [
          {
            label: req(x.label, 80),
            value: x.value as number,
            max: num(x.max),
            caption: str(x.caption, 120),
            steps: steps.length >= 2 ? steps : undefined,
            step: num(x.step),
          },
        ];
      });
      return items.length ? { type: "progress", items } : null;
    }
    case "list": {
      const items = list(b.items, 60)
        .map(sanitizeItem)
        .filter((x): x is ListItem => x !== null);
      const variant =
        oneOf(b.variant, ["rows", "tiles", "tasks", "transactions"] as const) ?? "rows";
      return items.length || str(b.empty)
        ? { type: "list", variant, items, empty: str(b.empty, 160) }
        : null;
    }
    case "table": {
      const columns = list(b.columns, 8).flatMap((c) =>
        isRec(c) && str(c.key, 40)
          ? [
              {
                key: req(c.key, 40),
                label: req(c.label ?? c.key, 40),
                align: c.align === "right" ? ("right" as const) : ("left" as const),
              },
            ]
          : [],
      );
      if (!columns.length) return null;
      const rows = list(b.rows, 100).flatMap((r) =>
        isRec(r) ? [Object.fromEntries(columns.map((c) => [c.key, req(r[c.key], 160)]))] : [],
      );
      return { type: "table", columns, rows, caption: str(b.caption, 120) };
    }
    case "kv": {
      const rows = list(b.rows, 30).flatMap((r) =>
        isRec(r) && str(r.label, 80)
          ? [
              {
                label: req(r.label, 80),
                value: req(r.value, 120),
                muted: bool(r.muted),
                strong: bool(r.strong),
                divider: bool(r.divider),
              },
            ]
          : [],
      );
      return rows.length ? { type: "kv", rows } : null;
    }
    case "calendar": {
      const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(b.month))
        ? String(b.month)
        : new Date().toISOString().slice(0, 7);
      const marked = list(b.marked, 200).flatMap((m) =>
        isRec(m) && /^\d{4}-\d{2}-\d{2}$/.test(String(m.date))
          ? [{ date: String(m.date), label: str(m.label, 80), tone: oneOf(m.tone, TONES) }]
          : [],
      );
      return { type: "calendar", month, marked };
    }
    case "media": {
      const title = str(b.title, 120);
      return title
        ? {
            type: "media",
            title,
            subtitle: str(b.subtitle, 120),
            image: safeUrl(b.image),
            playing: bool(b.playing),
            progress: num(b.progress),
            actions: actions(b.actions, 4),
          }
        : null;
    }
    case "form": {
      const form = sanitizeForm(b.form);
      return form ? { type: "form", form } : null;
    }
    case "tabs": {
      const tabs = list(b.tabs, 12).flatMap((t, i) =>
        isRec(t) && str(t.label, 40)
          ? [
              {
                id: slug(t.id, `tab-${i}`),
                label: req(t.label, 40),
                blocks: sanitizeBlocks(t.blocks, depth + 1),
              },
            ]
          : [],
      );
      return tabs.length
        ? { type: "tabs", variant: b.variant === "pager" ? "pager" : "segmented", tabs }
        : null;
    }
    case "section": {
      const title = str(b.title, 80);
      const blocks = sanitizeBlocks(b.blocks, depth + 1);
      return title && blocks.length
        ? { type: "section", title, defaultOpen: bool(b.defaultOpen), blocks }
        : null;
    }
    case "notice": {
      const text = str(b.text, 400);
      return text ? { type: "notice", tone: oneOf(b.tone, TONES) ?? "info", text } : null;
    }
    case "buttons": {
      const a = actions(b.actions, 6);
      return a.length ? { type: "buttons", actions: a } : null;
    }
    case "divider":
      return { type: "divider" };
    default:
      return null;
  }
}

const status = (v: unknown) =>
  isRec(v) && str(v.label, 40)
    ? { label: req(v.label, 40), tone: oneOf(v.tone, TONES) }
    : undefined;

export function sanitizeCard(raw: unknown): CardSpec | null {
  if (!isRec(raw)) return null;
  const card: CardSpec = {
    id: str(raw.id, 60) ? slug(raw.id, "card") : undefined,
    kind: oneOf(raw.kind, CARD_KINDS),
    tone: raw.tone === "glass" ? "glass" : "paper",
    icon: sanitizeIcon(raw.icon),
    icons: iconList(raw.icons),
    title: str(raw.title, 140),
    description: str(raw.description, 400),
    meta: str(raw.meta, 60),
    status: status(raw.status),
    blocks: sanitizeBlocks(raw.blocks),
    actions: actions(raw.actions, 4),
    secondary: actions(raw.secondary, 4),
    footer: str(raw.footer, 240),
    collapsedHeight: num(raw.collapsedHeight),
    defaultOpen: bool(raw.defaultOpen),
    menu: actions(raw.menu, 6),
    dismissible: bool(raw.dismissible),
    archivable: bool(raw.archivable),
  };
  const empty = !card.title && !card.description && !card.blocks?.length && !card.actions?.length;
  return empty ? null : card;
}

export function sanitizePanel(raw: unknown): PanelSpec | null {
  if (!isRec(raw)) return null;
  const title = str(raw.title, 80);
  if (!title) return null;
  return {
    id: slug(raw.id, slug(title, "panel").toLowerCase()),
    title,
    description: str(raw.description, 240),
    icon: sanitizeIcon(raw.icon),
    icons: iconList(raw.icons),
    blocks: sanitizeBlocks(raw.blocks),
    actions: actions(raw.actions, 6),
    refresh: str(raw.refresh, 500),
    settings: raw.settings ? (sanitizeForm(raw.settings) ?? undefined) : undefined,
    status: status(raw.status),
    updatedAt: str(raw.updatedAt, 40),
    error: str(raw.error, 240),
    empty: str(raw.empty, 160),
    loading: bool(raw.loading),
    defaultCollapsed: bool(raw.defaultCollapsed),
  };
}
