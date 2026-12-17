import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `vite build` makes the dashboard the server serves; `vite build --mode demo` makes the
// GitHub Pages demo, where the agent, the rule-based model and an in-memory store run in the browser.
export default defineConfig(({ mode }) => ({
  root: "src/web",
  base: mode === "demo" ? "./" : "/",
  plugins: [react()],
  build: {
    outDir: mode === "demo" ? "../../dist/demo" : "../../dist/web",
    emptyOutDir: true,
  },
  server: {
    proxy: { "/api": "http://localhost:3000" },
  },
}));
