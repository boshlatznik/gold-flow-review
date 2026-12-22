// בונה את דף הבדיקה של ההדפסה מהדפדפן (browser-print-pdf.mjs): אותו React, Tailwind והקיצור "@" של האתר, בלי TanStack
import { fileURLToPath } from "node:url";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const root = fileURLToPath(new URL(".", import.meta.url));
export default {
  root,
  base: "./",
  logLevel: "warn",
  plugins: [tailwindcss(), viteReact()],
  resolve: { alias: { "@": fileURLToPath(new URL("../../../src", import.meta.url)) } },
  build: { outDir: fileURLToPath(new URL("../../.out/browser-print", import.meta.url)), emptyOutDir: true },
};
