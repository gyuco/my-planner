import { describe, expect, it } from "vitest";
import { parseRoute, settingsPath, SETTINGS_TABS } from "./routes";

describe("route delle impostazioni", () => {
  it("la pagina Routine AI e' un tab delle impostazioni (/settings/ai-routines)", () => {
    expect(SETTINGS_TABS).toContain("ai-routines");
    expect(settingsPath("ai-routines")).toBe("/settings/ai-routines");
    expect(parseRoute("/settings/ai-routines")).toEqual({
      view: "settings",
      projectId: null,
      valid: true,
      settingsTab: "ai-routines",
    });
  });
});
