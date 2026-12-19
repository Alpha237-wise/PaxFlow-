import { describe, expect, it } from "vitest";
import { SELF_DELETE_WORD, expectedTargetConfirmation } from "./account-deletion-shared";

describe("account deletion — what has to be typed", () => {
  it("an AB deleting their own account types SUPPRIMER", () => {
    expect(SELF_DELETE_WORD).toBe("SUPPRIMER");
  });

  it("an admin deleting someone else's account types that account's name", () => {
    expect(expectedTargetConfirmation("Sarah Connor", "sarah@x.test")).toBe("Sarah Connor");
  });

  it("ignores stray spaces around the stored name", () => {
    expect(expectedTargetConfirmation("  Doni Carlos ", "d@x.test")).toBe("Doni Carlos");
  });

  it("falls back to the e-mail for an account with no name, so there is always something specific to type", () => {
    expect(expectedTargetConfirmation(null, "alice@x.test")).toBe("alice@x.test");
    expect(expectedTargetConfirmation("   ", "alice@x.test")).toBe("alice@x.test");
  });

  it("is empty only when the account has neither (the server then refuses to delete)", () => {
    expect(expectedTargetConfirmation(null, null)).toBe("");
  });
});
