import { describe, expect, it } from "vitest";
import { claudeSessionHref, toSessionUrl } from "@my-planner/core";

describe("toSessionUrl", () => {
  it("converte l'id cse_ della risposta fire nell'id session_ usato da claude.ai", () => {
    expect(toSessionUrl("https://claude.ai/code/cse_01JKaT9byoMiyGD3256Qtavd")).toBe(
      "https://claude.ai/code/session_01JKaT9byoMiyGD3256Qtavd",
    );
  });

  it("lascia invariate le URL gia' in formato session_", () => {
    expect(toSessionUrl("https://claude.ai/code/session_01ABC")).toBe("https://claude.ai/code/session_01ABC");
  });

  it("non tocca cse_ fuori dal percorso /code/", () => {
    expect(toSessionUrl("https://claude.ai/other/cse_01ABC")).toBe("https://claude.ai/other/cse_01ABC");
  });

  it("restituisce null per valori vuoti", () => {
    expect(toSessionUrl(null)).toBeNull();
    expect(toSessionUrl(undefined)).toBeNull();
    expect(toSessionUrl("")).toBeNull();
    expect(toSessionUrl("   ")).toBeNull();
  });
});

describe("claudeSessionHref", () => {
  it("accetta solo https://claude.ai/code/... e normalizza cse_", () => {
    expect(claudeSessionHref("https://claude.ai/code/cse_01X")).toBe("https://claude.ai/code/session_01X");
    expect(claudeSessionHref("https://claude.ai/code/session_01X")).toBe("https://claude.ai/code/session_01X");
  });

  it.each([
    null,
    undefined,
    "",
    "not a url",
    "http://claude.ai/code/session_01X",
    "https://evil.example/code/session_01X",
    "https://claude.ai.evil.example/code/session_01X",
    "https://evil.example/?https://claude.ai/code/",
    "https://user@evil.example/code/session_01X",
    "https://claude.ai@evil.example/code/session_01X",
    "https://claude.ai:8443/code/session_01X",
    "https://claude.ai/chat/abc",
    "https://claude.ai/code",
    "javascript:alert(1)//https://claude.ai/code/x",
  ])("rifiuta %s", (value) => {
    expect(claudeSessionHref(value)).toBeNull();
  });
});
