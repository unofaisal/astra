import { useEffect, useState } from "react";
import { Check, Loader2, RefreshCw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { keys } from "@/lib/query";
import type { AgentConfig } from "@/lib/types";
import { useModels } from "@/features/settings/use-models";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select } from "@/components/ui/form-fields";

const CUSTOM_MODEL = "__custom__";

/** Model picker fed by the provider's live list. Always allows typing an
 * id, because a list can be incomplete (or unavailable). */
export function ModelField({
  value,
  onChange,
  live,
  provider,
}: {
  value: string;
  onChange: (m: string) => void;
  live: ReturnType<typeof useModels>;
  provider: string;
}) {
  const [custom, setCustom] = useState(false);
  const { models, loading, source, error } = live;
  const noList = !loading && models.length === 0;
  const showInput = custom || noList;

  let status: string;
  if (loading) status = `Fetching ${provider}'s models…`;
  else if (source === "live") status = `${models.length} models available from ${provider}.`;
  else if (source === "cached")
    status = `${models.length} models from ${provider} (cached — refresh for the latest).`;
  else if (source === "stale") status = `Showing ${models.length} cached models. ${error ?? ""}`;
  else
    status = `${error ?? "Live list unavailable."}${models.length ? " Showing a built-in short list." : ""} You can type any model id.`;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        {showInput ? (
          <Input
            value={value}
            onChange={(e) => onChange(e.target.value.trim())}
            placeholder="model id, e.g. gpt-4o-mini"
          />
        ) : (
          <Select
            value={models.includes(value) || value === "" ? value : CUSTOM_MODEL}
            onChange={(v) => {
              if (v === CUSTOM_MODEL) setCustom(true);
              else onChange(v);
            }}
          >
            {value === "" && <option value="">Select a model…</option>}
            {value !== "" && !models.includes(value) && (
              <option value={CUSTOM_MODEL}>{value} (custom)</option>
            )}
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
            <option value={CUSTOM_MODEL}>Other — type a model id…</option>
          </Select>
        )}
        <Button
          variant="secondary"
          size="icon"
          onClick={live.refresh}
          disabled={loading}
          aria-label="Refresh model list"
          title="Refresh model list"
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
        </Button>
      </div>
      <p
        className={`text-2xs leading-relaxed ${source === "fallback" || source === "stale" ? "text-attention" : "text-subtle"}`}
      >
        {status}
        {custom && models.length > 0 && (
          <>
            {" "}
            <button
              type="button"
              className="underline hover:text-fg"
              onClick={() => setCustom(false)}
            >
              Pick from the list
            </button>
          </>
        )}
      </p>
    </div>
  );
}

/** Provider, API key, default model and reasoning effort. */
export function GeneralTab() {
  const queryClient = useQueryClient();
  const [providers, setProviders] = useState<Record<string, string[]>>({});
  const [form, setForm] = useState<AgentConfig | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savedProvider, setSavedProvider] = useState("");
  const [providerTouched, setProviderTouched] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.getProviders(), api.getConfig()])
      .then(([providerList, config]) => {
        setProviders(providerList as Record<string, string[]>);
        setForm(config as AgentConfig);
        setSavedProvider((config as AgentConfig).provider);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  // What the selected provider serves right now — re-fetched whenever the
  // provider, a key being typed, or the base URL changes, so the list is
  // never the previous provider's.
  const live = useModels({
    provider: form?.provider ?? "",
    apiKey: apiKeyInput.trim() || undefined,
    baseUrl: form?.base_url_override ?? "",
    enabled: form !== null,
  });

  // After the user switches provider, move off the old provider's model as
  // soon as the new list arrives (the old id usually doesn't exist there).
  useEffect(() => {
    if (!providerTouched || !form || live.loading || live.models.length === 0) return;
    if (!live.models.includes(form.model)) setForm({ ...form, model: live.models[0] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerTouched, live.loading, live.models]);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        provider: form.provider,
        model: form.model,
        reasoning_effort: form.reasoning_effort || null,
        base_url_override: form.base_url_override || null,
      };
      if (apiKeyInput.trim()) payload.api_key = apiKeyInput.trim();
      const updated = (await api.updateConfig(payload)) as AgentConfig;
      setForm(updated);
      setSavedProvider(updated.provider);
      setProviderTouched(false);
      setApiKeyInput("");
      setSaved(true);
      queryClient.setQueryData(keys.config, updated); // the composer's model picker and the agent editor follow the new default
      toast.success("Config saved");
      setTimeout(() => setSaved(false), 1600);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-subtle">
        <Loader2 size={14} className="animate-spin" /> Loading…
      </div>
    );
  }
  if (!form) return null;

  return (
    <div className="max-w-lg space-y-5">
      <Field label="Provider">
        <Select
          value={form.provider}
          onChange={(provider) => {
            setProviderTouched(true);
            setForm({ ...form, provider, model: "" });
          }}
        >
          {Object.keys(providers).map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Default model" hint="Used when a chat does not pick its own model.">
        <ModelField
          value={form.model}
          onChange={(model) => setForm({ ...form, model })}
          live={live}
          provider={form.provider}
        />
      </Field>
      <Field
        label="API key"
        hint={
          form.provider !== savedProvider && !apiKeyInput.trim()
            ? `The saved key belongs to ${savedProvider}. Enter a key for ${form.provider} to load its models and use it.`
            : form.api_key_set
              ? `Currently set (ends in ${form.api_key_suffix ?? "…"})`
              : "Not set"
        }
      >
        <Input
          type="password"
          value={apiKeyInput}
          onChange={(e) => setApiKeyInput(e.target.value)}
          placeholder={form.api_key_set ? "Leave blank to keep current key" : "sk-…"}
        />
      </Field>
      <Field label="Reasoning effort" hint="Provider-dependent. Leave default if unsure.">
        <Select
          value={form.reasoning_effort || ""}
          onChange={(reasoning_effort) => setForm({ ...form, reasoning_effort })}
        >
          <option value="">Default</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
        </Select>
      </Field>
      <Field label="Base URL override" hint="For a self-hosted or proxy endpoint.">
        <Input
          value={form.base_url_override || ""}
          onChange={(e) => setForm({ ...form, base_url_override: e.target.value })}
          placeholder="https://…"
        />
      </Field>
      {error && <p className="text-xs text-danger">{error}</p>}
      <Button onClick={save} disabled={saving || !form.model}>
        {saving && <Loader2 size={14} className="animate-spin" />}
        {saved && <Check size={14} />}
        {saving ? "Saving…" : saved ? "Saved" : "Save changes"}
      </Button>
    </div>
  );
}
