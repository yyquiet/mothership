import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const apiTarget = process.env.VITE_API_TARGET ?? "http://localhost:3000";
const workbenchTarget = new URL(apiTarget);
workbenchTarget.port = process.env.WORKBENCH_PORT ?? "3001";

export default defineConfig({
  plugins: [react()],
  server: {
    host: process.env.WEB_HOST ?? "127.0.0.1",
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: true,
    proxy: {
      "^/api/v1/local-workbenches/(control$|data/)": { target: workbenchTarget.origin, ws: true },
      "/downloads/local-workbench/": apiTarget,
      "/downloads/cloud-dsh/": apiTarget,
      "/api": {
        target: apiTarget,
        configure(proxy) {
          // Better Auth reads the first address. Never append to a browser-supplied chain.
          proxy.on("start", request => {
            const ip = request.socket.remoteAddress;
            request.headers["x-forwarded-for"] = ip;
            request.headers["x-real-ip"] = ip;
          });
        },
      },
      "/health": apiTarget,
    },
  },
});
