import type { CapacitorConfig } from "@capacitor/cli";

const url = process.env.MLUVKA_URL;
if (!url) throw new Error("Nastav MLUVKA_URL=https://… (adresa Mluvky)");
const parsed = new URL(url);
if (!["http:", "https:"].includes(parsed.protocol))
  throw new Error("MLUVKA_URL musí být adresa HTTP nebo HTTPS");

const config: CapacitorConfig = {
  appId: "io.github.pawlig.mluvka",
  appName: "Mluvka",
  webDir: "dist",
  server: { url, ...(url.startsWith("http://") ? { cleartext: true } : {}) },
};
export default config;
