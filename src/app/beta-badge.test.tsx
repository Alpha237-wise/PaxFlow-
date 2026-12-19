import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BetaBadge } from "./beta-badge";

describe("BETA badge (2026-12-19)", () => {
  it("renders the word BETA, labelled for assistive tech", () => {
    const html = renderToStaticMarkup(<BetaBadge />);
    expect(html).toContain("BETA");
    expect(html).toContain('title="PaxFlow BETA"');
  });

  it("is shown next to the app title on the home and sign-in screens", () => {
    for (const file of ["home-header.tsx", "login/login-form.tsx"]) {
      expect(readFileSync(new URL(`./${file}`, import.meta.url), "utf8")).toContain("<BetaBadge />");
    }
  });

  it("never reaches the generated manifest or the WhatsApp summary", () => {
    for (const file of [
      "crossings/[id]/manifest-view.tsx",
      "crossings/[id]/whatsapp-summary-view.tsx",
      "../lib/manifest.ts",
      "../lib/whatsapp-summary.ts",
    ]) {
      expect(readFileSync(new URL(`./${file}`, import.meta.url), "utf8")).not.toMatch(/BetaBadge|beta-badge/);
    }
  });
});
