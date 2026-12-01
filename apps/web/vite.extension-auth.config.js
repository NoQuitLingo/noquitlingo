import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// An independent module graph prevents the landing site from serving app chunks.
export default defineConfig({
  base: "/extension-auth/",
  publicDir: false,
  plugins: [react()],
  build: {
    outDir: "dist/extension-auth",
    rollupOptions: { input: "extension-auth.html" },
  },
});
