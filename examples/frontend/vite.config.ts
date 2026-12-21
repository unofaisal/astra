import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  server: {
    host: true,
    port: 5173,
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  plugins: [tailwindcss(), viteReact()],
  build: {
    rollupOptions: {
      output: {
        // Split libraries that rarely change from the app code that changes every release,
        // so a new deploy doesn't make people re-download React and Radix.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler)\//.test(id)) return "react";
          if (/node_modules\/(@radix-ui|@floating-ui|aria-hidden|react-remove-scroll)/.test(id)) return "radix";
          if (/node_modules\/(@tanstack|zustand)\//.test(id)) return "data";
          return undefined;
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: false,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
