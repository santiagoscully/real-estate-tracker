import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// GitHub Pages serves the app from /<repo-name>/. The deploy workflow sets VITE_BASE.
export default defineConfig(({ command }) => {
  const base = command === "build" ? (process.env.VITE_BASE ?? "/real-estate-tracker/") : "/";
  return {
    base,
    plugins: [
      VitePWA({
        registerType: "autoUpdate",
        includeAssets: ["apple-touch-icon.png"],
        manifest: {
          id: base,
          name: "Property & Auto Tracker",
          short_name: "Tracker",
          description: "Property tax, insurance, rent, car insurance, leases and registrations.",
          theme_color: "#0f6b6f",
          background_color: "#f3f5f7",
          display: "standalone",
          orientation: "portrait",
          icons: [
            { src: "icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "icon-512.png", sizes: "512x512", type: "image/png" },
            { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
        },
      }),
    ],
  };
});
