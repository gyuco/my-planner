import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

/** Test unitari e di componente del web (jsdom). Gli e2e restano su Playwright (e2e/). */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
