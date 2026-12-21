import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { BASE_URL } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Field, Select } from "@/components/ui/form-fields";
import { Input } from "@/components/ui/input";

type Value = string | number | boolean;
type Option = { value: Value; label: string };
type FieldDef = {
  key: string; label: string; type: "toggle" | "select" | "model" | "voice" | "text" | "secret";
  value: Value; help?: string; placeholder?: string; options?: Option[];
  when?: Record<string, Value>; advanced?: boolean; danger?: string;
};
type Section = { id: string; title: string; help: string; fields: FieldDef[] };
type VoiceStatus = { state: "needs_setup" | "installing" | "starting" | "missing" | "running" | "error" | "stopped"; detail: string };
type Catalog = Record<"stt" | "tts" | "hearing", { id: string; name: string; voices: string[] }[]>;
type View = { sections: Section[]; voice: VoiceStatus };

async function call(path: string, init?: RequestInit): Promise<View> {
  const res = await fetch(`${BASE_URL}${path}`, { headers: { "Content-Type": "application/json" }, ...init });
  const body = await res.json();
  if (!res.ok) throw new Error(body.detail ?? "Could not reach the server.");
  return body as View;
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${on ? "bg-accent" : "bg-border"}`}
    >
      <span className={`absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow transition-transform motion-reduce:transition-none ${on ? "translate-x-5" : ""}`} />
    </button>
  );
}

function Control({ f, v, set }: { f: FieldDef; v: Value; set: (v: Value) => void }) {
  if (f.type === "toggle") return <Switch on={v === true} onChange={set} label={f.label} />;
  if (f.type === "select" || f.type === "model") {
    const known = f.options?.some((o) => o.value === v) ?? false;
    const other = f.type === "model" && !known;
    const options = f.options ?? [];
    return (
      <div className="space-y-2">
        <Select value={other ? "__other__" : String(v)} onChange={(x) => set(x === "__other__" ? "" : (options.find((o) => String(o.value) === x)?.value ?? x))}>
          {options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
          {f.type === "model" && <option value="__other__">Other…</option>}
        </Select>
        {other && <Input value={String(v)} placeholder="provider/model-name" onChange={(e) => set(e.target.value)} aria-label={`${f.label}, custom name`} />}
      </div>
    );
  }
  return (
    <Input
      type={f.type === "secret" ? "password" : "text"}
      value={f.type === "secret" && v === "saved" ? "" : String(v)}
      placeholder={f.type === "secret" && v === "saved" ? "Saved. Type to replace." : f.placeholder}
      autoComplete="off"
      onChange={(e) => set(e.target.value)}
    />
  );
}

export function AgentTab() {
  const [view, setView] = useState<View | null>(null);
  const [edits, setEdits] = useState<Record<string, Value>>({});
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [tests, setTests] = useState<{ stage: string; ok: boolean; detail: string }[] | null>(null);
  const fail = (e: Error) => toast.error(e.message);

  useEffect(() => { call("/settings").then(setView).catch(fail); }, []);
  useEffect(() => {
    fetch(`${BASE_URL}/voice/models`).then((r) => r.json()).then(setCatalog).catch(() => {});
  }, []);
  const settling = view?.voice.state === "installing" || view?.voice.state === "starting";
  useEffect(() => {
    if (!settling) return;
    const id = setInterval(() => call("/settings").then(setView).catch(() => {}), 3000);
    return () => clearInterval(id);
  }, [settling]);

  const current = useMemo(() => {
    const out: Record<string, Value> = {};
    view?.sections.forEach((s) => s.fields.forEach((f) => (out[f.key] = edits[f.key] ?? f.value)));
    return out;
  }, [view, edits]);

  if (!view) return <p className="text-sm text-subtle" role="status">Loading settings…</p>;
  // Real choices from OpenRouter: models for each job, and the voices of the chosen speaking model.
  const live = (f: FieldDef): FieldDef => {
    const list = ({ voice_stt_model: catalog?.stt, voice_tts_model: catalog?.tts, voice_llm_model: catalog?.hearing } as Record<string, Catalog["stt"] | undefined>)[f.key];
    if (list?.length) return { ...f, options: list.map((m) => ({ value: m.id, label: m.name })) };
    if (f.key === "voice_tts_voice") {
      const voices = catalog?.tts.find((m) => m.id === current["voice_tts_model"])?.voices ?? [];
      return voices.length ? { ...f, type: "select", options: voices.map((x) => ({ value: x, label: x })) } : { ...f, type: "text" };
    }
    return f;
  };
  const dirty = Object.keys(edits).length > 0;
  const act = (run: () => Promise<View>, done?: string) => {
    setBusy(true);
    run().then((v) => { setView(v); setEdits({}); if (done) toast.success(done); }).catch(fail).finally(() => setBusy(false));
  };
  const save = () => act(() => call("/settings", { method: "PUT", body: JSON.stringify(edits) }), "Settings saved");
  const v = view.voice;
  const tone = v.state === "running" ? "text-green-500" : v.state === "error" ? "text-red-500" : "text-muted";
  const title = { running: "Voice is ready", needs_setup: "Voice needs setup", missing: "Voice components not installed", installing: "Installing voice components…", starting: "Connecting voice agent…", error: "Voice agent stopped", stopped: "Voice agent not running" }[v.state];

  return (
    <div className="space-y-6 pb-20">
      {view.sections.map((s) => {
        const shown = s.fields.filter((f) => Object.entries(f.when ?? {}).every(([k, x]) => current[k] === x));
        const basic = shown.map(live).filter((f) => !f.advanced), adv = shown.map(live).filter((f) => f.advanced);
        return (
          <section key={s.id} aria-labelledby={`s-${s.id}`} className="rounded-xl border border-border bg-elevated/60 p-4">
            <h3 id={`s-${s.id}`} className="text-sm font-semibold">{s.title}</h3>
            <p className="mb-4 mt-0.5 text-xs text-subtle">{s.help}</p>
            {s.id === "voice" && tests && (
              <ul className="mb-4 space-y-1 rounded-lg border border-border p-3 text-xs" aria-label="Model test results">
                {tests.map((t) => (<li key={t.stage} className={t.ok ? "text-green-500" : "text-red-500"}><b>{t.stage}: {t.ok ? "works" : "failed"}.</b> <span className="whitespace-pre-wrap text-muted">{t.detail}</span></li>))}
              </ul>
            )}
            {s.id === "voice" && (
              <div className="mb-4 rounded-lg border border-border p-3" role="status">
                <p className={`text-sm font-medium ${tone}`}>{title}</p>
                <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap text-xs text-subtle">{v.detail}</p>
                <div className="mt-2 flex gap-2">
                  {v.state === "missing" && <Button size="sm" disabled={busy} onClick={() => act(() => call("/voice/install", { method: "POST" }))}>Install voice components</Button>}
                  {v.state === "running" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setBusy(true); setTests(null); fetch(`${BASE_URL}/voice/test`, { method: "POST" }).then(async (r) => { const b = await r.json(); if (!r.ok) throw new Error(b.detail); setTests(b); }).catch(fail).finally(() => setBusy(false)); }}>Test my models</Button>}
                  {(v.state === "error" || v.state === "stopped" || v.state === "running") && <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(() => call("/voice/restart", { method: "POST" }))}>Restart voice agent</Button>}
                </div>
              </div>
            )}
            <div className="space-y-4">
              {[...basic, ...(more ? adv : [])].map((f) => (
                f.type === "toggle" ? (
                  <div key={f.key} className="flex items-start justify-between gap-4">
                    <div><p className="text-sm">{f.label}</p>{f.help && <p className="text-2xs text-subtle">{f.help}</p>}{f.danger && current[f.key] === true && <p className="text-2xs text-red-500">{f.danger}</p>}</div>
                    <Control f={f} v={current[f.key]} set={(x) => setEdits({ ...edits, [f.key]: x })} />
                  </div>
                ) : (
                  <Field key={f.key} label={f.label} hint={f.help}>
                    <Control f={f} v={current[f.key]} set={(x) => setEdits({ ...edits, [f.key]: x })} />
                  </Field>
                )
              ))}
              {adv.length > 0 && <button className="text-xs text-muted underline" onClick={() => setMore(!more)}>{more ? "Hide advanced" : "Show advanced"}</button>}
            </div>
          </section>
        );
      })}
      {dirty && (
        <div className="sticky bottom-0 flex items-center justify-between gap-3 rounded-xl border border-border bg-elevated p-3 shadow-lg">
          <span className="text-xs text-muted">Unsaved changes</span>
          <span className="flex gap-2"><Button variant="ghost" size="sm" onClick={() => setEdits({})}>Discard</Button><Button size="sm" disabled={busy} onClick={save}>Save changes</Button></span>
        </div>
      )}
    </div>
  );
}
