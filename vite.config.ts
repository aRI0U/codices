import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { listenAddress, localOrigin } from "./src/server/config.ts";

export default defineConfig(({ command }) => ({
  plugins: [react()],
  server: command === "serve"
    ? {
      host: "127.0.0.1",
      port: 4311,
      strictPort: true,
      cors: false,
      fs: {
        // Vite normally serves the whole project root, which also holds local state.
        allow: ["index.html", "src/client", "src/shared", "node_modules"],
        deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.data/**", "**/.codex/**"],
      },
      proxy: { "/api": { target: localOrigin(listenAddress()), changeOrigin: true } },
    }
    : undefined,
  build: { outDir: "dist", sourcemap: true },
}));
