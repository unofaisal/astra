import { useEffect, useRef } from "react";
import { easeColor, paintSky, type Rgb } from "./sky-engine";
import type { Palette } from "./sky-palette";

const W = 120;
const H = 68;
const FRAME_MS = 40; // ~25 fps: clouds drift slowly, more is wasted work

/**
 * The animated sky. Drawn tiny and scaled up (see `.sky-canvas`), colours ease
 * toward the target palette, and it stops drawing while the tab is hidden.
 * With "reduce motion" it paints a still sky and only repaints on a palette change.
 */
export function Sky({ palette }: { palette: Palette }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const target = useRef(palette);
  target.current = palette;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    canvas.width = W;
    canvas.height = H;
    const image = ctx.createImageData(W, H);
    const cur = { sky: [...target.current.sky] as Rgb, cloud: [...target.current.cloud] as Rgb };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = 0;
    let t0 = performance.now();

    const draw = (seconds: number) => {
      paintSky(image.data, W, H, seconds, cur.sky, cur.cloud);
      ctx.putImageData(image, 0, 0);
    };

    if (reduced) {
      draw(0);
      // Repaint (without animating) whenever the palette changes.
      const id = setInterval(() => {
        const t = target.current;
        if (
          cur.sky.some((v, i) => Math.abs(v - t.sky[i]) > 0.5) ||
          cur.cloud.some((v, i) => Math.abs(v - t.cloud[i]) > 0.5)
        ) {
          cur.sky = [...t.sky] as Rgb;
          cur.cloud = [...t.cloud] as Rgb;
          draw(0);
        }
      }, 2000);
      return () => clearInterval(id);
    }

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < FRAME_MS) return;
      last = now;
      easeColor(cur.sky, target.current.sky, 0.04);
      easeColor(cur.cloud, target.current.cloud, 0.04);
      draw((now - t0) / 1000);
    };
    const start = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(frame);
    };
    const onVisibility = () => {
      if (document.hidden) cancelAnimationFrame(raf);
      else {
        t0 = performance.now() - last; // don't jump the clouds after a long pause
        start();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    start();
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <>
      <canvas ref={canvasRef} className="sky-canvas" aria-hidden="true" />
      <div className="sky-vignette" aria-hidden="true" />
    </>
  );
}
