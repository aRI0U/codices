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
      proxy: { "/api": { target: localOrigin(listenAddress()), changeOrigin: true } },
    }
    : undefined,
  build: { outDir: "dist", sourcemap: true },
}));
