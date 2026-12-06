import { test, expect } from "@playwright/test";
import { API_BASE, createProjectViaApi, getJwt, loginViaUi, selectProjectInSidebar } from "./helpers";

test.describe("T19 - toolbar della board: Aggiorna", () => {
  test("Aggiorna c'e' sempre; niente Avvia coda AI e niente routine nelle impostazioni del progetto", async ({ page }) => {
    const project = await createProjectViaApi(`T19 Toolbar ${Date.now()}`);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${await getJwt()}` };
    const res = await fetch(`${API_BASE}/projects/${project.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ repoUrl: "gyuco/demo" }),
    });
    expect(res.ok).toBe(true);
    // Le routine sono globali (Impostazioni > Routine AI): anche con una routine
    // configurata la board non ha piu' il pulsante "Avvia coda AI".
    const saved = await fetch(`${API_BASE}/settings/ai-routines/coder`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ routineId: "trig_e2eToolbar12345", token: "sk-ant-oat01-e2e-fake-token-000000" }),
    });
    expect(saved.ok).toBe(true);

    try {
      await loginViaUi(page);
      await selectProjectInSidebar(page, project.name);

      const toolbar = page.locator(".board-toolbar");
      await expect(toolbar.getByRole("button", { name: "Refresh" })).toBeVisible();
      await expect(toolbar.getByRole("button", { name: "Start AI queue" })).toHaveCount(0);
      // Il refresh non e' piu' nella riga del progetto in sidebar.
      await expect(page.locator(".sidebar-project-refresh")).toHaveCount(0);

      await toolbar.getByRole("button", { name: "Refresh" }).click();
      await expect(toolbar.getByRole("button", { name: "Refresh" })).toBeEnabled();

      await page.getByRole("button", { name: `Project settings ${project.name}` }).click();
      const modal = page.locator(".settings-modal");
      await expect(modal.getByLabel(/Routine ID/)).toHaveCount(0);
      await modal.getByRole("button", { name: "Close" }).last().click();
    } finally {
      await fetch(`${API_BASE}/settings/ai-routines/coder`, { method: "DELETE", headers });
    }
  });
});
