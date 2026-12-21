import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, ChevronDown, HelpCircle, Loader2, Paperclip, Square, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiErrorText, type UploadedFile } from "@/lib/api";
import type { Clarification } from "@/lib/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { APP_NAME } from "@/lib/brand";
import {
  applyMention,
  filterMentions,
  findMentionQuery,
  type MentionOption,
  type MentionQuery,
} from "@/features/groups/group-util";
import { MentionMenu } from "@/features/groups/mention-menu";

export function Composer({
  onSend,
  onAttach,
  onAnswerClarification,
  onStop,
  isStreaming,
  clarification = null,
  model = "",
  models = [],
  onModelChange,
  mentions,
  placeholder,
}: {
  onSend: (text: string, attachments?: UploadedFile[]) => void;
  /** Provide to show the attach button (and accept pasted images): uploads one file and returns its reference. */
  onAttach?: (file: File) => Promise<UploadedFile>;
  onAnswerClarification?: (text: string) => void;
  onStop: () => void;
  isStreaming: boolean;
  clarification?: Clarification | null;
  model?: string;
  models?: string[];
  /** Omit to hide the per-chat model picker (group chat has none). */
  onModelChange?: (m: string) => void;
  /** Group chat: turns on @-autocomplete against these participants. */
  mentions?: MentionOption[];
  placeholder?: string;
}) {
  const [value, setValue] = useState("");
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [uploading, setUploading] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [mq, setMq] = useState<MentionQuery | null>(null);
  const [mIdx, setMIdx] = useState(0);

  const options = useMemo(
    () => (mentions && mq ? filterMentions(mentions, mq.query) : []),
    [mentions, mq],
  );
  const menuOpen = options.length > 0;
  const activeIdx = Math.min(mIdx, Math.max(options.length - 1, 0));

  const syncMention = (el: HTMLTextAreaElement) => {
    if (!mentions) return;
    setMq(findMentionQuery(el.value, el.selectionStart ?? el.value.length));
    setMIdx(0);
  };

  const pickMention = (name: string) => {
    if (!mq) return;
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? value.length;
    const next = applyMention(value, caret, mq, name);
    setValue(next.text);
    setMq(null);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
      autosize(el);
    });
  };

  useEffect(() => {
    if (clarification) textareaRef.current?.focus();
  }, [clarification]);

  const autosize = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  };

  const attach = async (picked: File[]) => {
    if (!onAttach) return;
    for (const f of picked.slice(0, 6)) {
      setUploading((n) => n + 1);
      try {
        const ref = await onAttach(f);
        setFiles((cur) => (cur.some((x) => x.id === ref.id) ? cur : [...cur, ref]));
      } catch (e) {
        toast.error(`${f.name}: ${apiErrorText(e)}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const submit = () => {
    const text = value.trim();
    if ((!text && files.length === 0) || isStreaming || uploading > 0) return;
    if (clarification) onAnswerClarification?.(text);
    else onSend(text || "Please look at the attached file.", files.length ? files : undefined);
    setValue("");
    setFiles([]);
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  };

  return (
    <div className="relative mx-auto w-full max-w-[512px] px-4 pb-3 pt-1">
      {menuOpen && <MentionMenu options={options} activeIndex={activeIdx} onPick={pickMention} />}
      <div
        className={cn(
          "glass overflow-hidden rounded-[26px] border shadow-panel transition-[border-color,box-shadow] duration-(--motion-fast)",
          clarification ? "border-attention/50" : focused ? "border-ring/40" : "border-border",
        )}
      >
        {clarification && (
          <div className="border-b border-attention/25 bg-attention/8 px-4 pt-3 pb-3">
            <div className="mb-2 flex items-start gap-2">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-attention/15 text-attention">
                <HelpCircle size={12} />
              </span>
              <p className="text-sm leading-relaxed text-fg">{clarification.question}</p>
            </div>
            {clarification.options.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pl-7">
                {clarification.options.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    disabled={isStreaming}
                    onClick={() => onAnswerClarification?.(opt)}
                    className="rounded-md border border-attention/40 bg-elevated px-3 py-1.5 text-sm text-fg transition-colors duration-(--motion-quick) hover:bg-attention/15 disabled:opacity-50"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}
            <p className="mt-2 pl-7 text-2xs text-subtle">
              {clarification.options.length > 0
                ? "Or type your own answer."
                : "Type your answer below."}
            </p>
          </div>
        )}

        {(files.length > 0 || uploading > 0) && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-2.5" aria-label="Attached files">
            {files.map((f) => (
              <span key={f.id} className="flex max-w-48 items-center gap-1.5 rounded-full bg-hover py-1 pr-1 pl-2.5 text-xs text-muted">
                <Paperclip size={11} className="shrink-0" />
                <span className="truncate">{f.file_name}</span>
                <button type="button" aria-label={`Remove ${f.file_name}`} onClick={() => setFiles((cur) => cur.filter((x) => x.id !== f.id))} className="grid size-5 shrink-0 place-items-center rounded-full hover:bg-white/15">
                  <X size={11} />
                </button>
              </span>
            ))}
            {uploading > 0 && (
              <span role="status" className="flex items-center gap-1.5 rounded-full bg-hover px-2.5 py-1 text-xs text-muted">
                <Loader2 size={11} className="animate-spin" />
                Uploading…
              </span>
            )}
          </div>
        )}
        <div className="flex items-center gap-1 py-1.5 pr-2 pl-3">
          {onAttach && (
            <>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                accept="image/*,application/pdf,text/*,.csv,.json"
                aria-label="Choose files to attach"
                onChange={(e) => {
                  void attach(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
              <button type="button" title="Attach a file or image" aria-label="Attach a file" onClick={() => picker.current?.click()} className="grid size-8 shrink-0 place-items-center rounded-full text-muted transition-colors duration-(--motion-quick) hover:bg-hover hover:text-fg">
                <Paperclip size={17} />
              </button>
            </>
          )}
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(e) => {
              setValue(e.target.value);
              autosize(e.target);
              syncMention(e.target);
            }}
            onClick={(e) => syncMention(e.currentTarget)}
            onPaste={(e) => {
              const images = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
              if (onAttach && images.length) {
                e.preventDefault();
                void attach(images);
              }
            }}
            onKeyUp={(e) => {
              // Caret moved (←/→/Home/End): re-evaluate. The keys the menu
              // itself handles must not reset its highlighted row.
              if (!["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"].includes(e.key)) {
                syncMention(e.currentTarget);
              }
            }}
            onKeyDown={(e) => {
              if (menuOpen) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMIdx((activeIdx + 1) % options.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMIdx((activeIdx - 1 + options.length) % options.length);
                  return;
                }
                if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                  e.preventDefault();
                  pickMention(options[activeIdx].name);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setMq(null);
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder={
              clarification ? "Type your answer…" : (placeholder ?? `Message ${APP_NAME}`)
            }
            className="max-h-[200px] min-h-9 flex-1 resize-none bg-transparent py-2 text-base text-fg placeholder:text-subtle focus:outline-none"
          />
          {isStreaming ? (
            <button
              type="button"
              onClick={onStop}
              title="Stop"
              className="flex h-8 w-[52px] shrink-0 items-center justify-center rounded-full bg-fg/15 text-fg transition-transform duration-(--motion-micro) active:scale-95"
            >
              <Square size={13} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={(!value.trim() && files.length === 0) || uploading > 0}
              title="Send"
              className="flex h-8 w-[52px] shrink-0 items-center justify-center rounded-full bg-fg text-bg transition-transform duration-(--motion-micro) active:scale-95 disabled:opacity-30"
            >
              <ArrowUp size={16} strokeWidth={2.4} />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between px-3 pb-2">
          {onModelChange ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-1 rounded-sm px-1.5 py-1 font-mono text-2xs text-muted hover:bg-hover hover:text-fg"
                >
                  {model || "Loading model…"}
                  <ChevronDown size={11} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto">
                <DropdownMenuLabel>This chat only</DropdownMenuLabel>
                {models.length === 0 && (
                  <div className="px-2.5 py-2 text-xs text-subtle">No models listed</div>
                )}
                {models.map((m) => (
                  <DropdownMenuItem
                    key={m}
                    onSelect={() => onModelChange?.(m)}
                    className={m === model ? "text-accent" : ""}
                  >
                    <span className="font-mono text-xs">{m}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <span />
          )}
          <p className="text-2xs text-subtle">
            {mentions ? "@ to address someone" : `${APP_NAME} is an AI and can make mistakes.`}
          </p>
        </div>
      </div>
    </div>
  );
}
