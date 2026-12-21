import { createContext, useContext } from "react";
import type { Tone } from "@/features/ui/spec";

/** Cards come in two surfaces: Hark's light "paper" and the dark glass. Everything inside reads the tone from here. */
export type Surface = "paper" | "glass";
const SurfaceContext = createContext<Surface>("glass");
export const SurfaceProvider = SurfaceContext.Provider;
export const useSurface = () => useContext(SurfaceContext);

type Tokens = {
  fg: string;
  muted: string;
  /** The dim half of a sentence whose key words stay bright (Hark's "$2,312 spent this month"). */
  lead: string;
  subtle: string;
  hairline: string;
  well: string;
  wellHover: string;
  input: string;
  track: string;
  bar: string;
  barStrong: string;
  focus: string;
  btn: Record<"primary" | "secondary" | "ghost" | "danger", string>;
  tone: Record<Tone, string>;
};

const base =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap font-normal transition-[background-color,opacity,transform] duration-(--motion-quick) ease-(--ease-out) active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:pointer-events-none disabled:opacity-45";

export const TOKENS: Record<Surface, Tokens> = {
  paper: {
    fg: "text-paper-fg",
    muted: "text-paper-fg/55",
    lead: "text-paper-fg/50",
    subtle: "text-paper-fg/40",
    hairline: "border-paper-fg/10",
    well: "bg-paper-fg/[0.045]",
    wellHover: "hover:bg-paper-fg/[0.09]",
    input:
      "border border-paper-fg/12 bg-paper-fg/[0.04] text-paper-fg placeholder:text-paper-fg/40 focus:border-paper-fg/35 focus:outline-none focus:ring-2 focus:ring-paper-fg/12 aria-[invalid=true]:border-[#d64545]",
    track: "bg-paper-fg/10",
    bar: "bg-paper-fg/15",
    barStrong: "bg-paper-fg/80",
    focus: "focus-visible:outline-paper-fg",
    btn: {
      primary: `${base} bg-[#1c1c1e] text-white hover:bg-black focus-visible:outline-paper-fg`,
      secondary: `${base} border border-paper-border bg-white text-paper-fg hover:bg-[#f1f2f5] focus-visible:outline-paper-fg`,
      ghost: `${base} text-paper-fg/65 hover:bg-paper-fg/[0.06] hover:text-paper-fg focus-visible:outline-paper-fg`,
      danger: `${base} bg-[#d64545] text-white hover:bg-[#b93a3a] focus-visible:outline-paper-fg`,
    },
    tone: {
      neutral: "bg-paper-fg/[0.07] text-paper-fg/70",
      success: "bg-[#1f9d55]/12 text-[#177a42]",
      warning: "bg-[#d98a00]/14 text-[#9a6200]",
      danger: "bg-[#d64545]/12 text-[#b93a3a]",
      info: "bg-[#2d6fe0]/12 text-[#2457b3]",
      running: "bg-paper-fg/[0.07] text-paper-fg/70",
    },
  },
  glass: {
    fg: "text-fg",
    muted: "text-muted",
    lead: "text-white/50",
    subtle: "text-subtle",
    hairline: "border-white/12",
    well: "bg-white/[0.08]",
    wellHover: "hover:bg-white/[0.14]",
    input:
      "border border-white/14 bg-white/[0.08] text-fg placeholder:text-subtle focus:border-white/40 focus:outline-none focus:ring-2 focus:ring-white/20 aria-[invalid=true]:border-danger",
    track: "bg-white/14",
    bar: "bg-white/22",
    barStrong: "bg-white/90",
    focus: "focus-visible:outline-white",
    btn: {
      primary: `${base} bg-white text-[#15161a] hover:bg-white/90 focus-visible:outline-white`,
      secondary: `${base} bg-white/14 text-fg hover:bg-white/22 focus-visible:outline-white`,
      ghost: `${base} text-muted hover:bg-white/10 hover:text-fg focus-visible:outline-white`,
      danger: `${base} bg-danger text-[#2a0f0f] hover:opacity-90 focus-visible:outline-white`,
    },
    tone: {
      neutral: "bg-white/12 text-muted",
      success: "bg-success/18 text-success",
      warning: "bg-attention/20 text-attention",
      danger: "bg-danger/18 text-danger",
      info: "bg-white/14 text-fg",
      running: "bg-white/12 text-muted",
    },
  },
};

export const useTokens = () => TOKENS[useSurface()];
