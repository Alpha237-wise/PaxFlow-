// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getDb, PaxFlowDB } from "@/lib/db";
import type { LocalKnownPerson } from "@/lib/db/schema";
import { PassengerSheet } from "./passenger-sheet";

// Real PassengerSheet, real Dexie (fake-indexeddb), simulated taps/typing —
// not just static markup.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onClose = vi.fn();

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
}

async function mount(seat = 3) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<PassengerSheet crossingId="c1" seatNumber={seat} userId="u1" onClose={onClose} />);
  });
  await flush();
}

function input(id: string): HTMLInputElement {
  return container.querySelector(`#${id}`) as HTMLInputElement;
}

async function type(id: string, value: string) {
  const el = input(id);
  await act(async () => {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent?.trim().startsWith(label),
  );
  if (!found) throw new Error(`No button "${label}" in: ${container.textContent}`);
  return found as HTMLButtonElement;
}

async function tap(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el.click();
  });
  await flush();
}

const text = () => container.textContent ?? "";

function known(over: Partial<LocalKnownPerson> & { id: string; name: string }): LocalKnownPerson {
  return {
    owner_id: "u1",
    company_id_number: null,
    department: null,
    company_name: null,
    last_used_at: "2026-10-10T00:00:00Z",
    created_at: "2026-10-10T00:00:00Z",
    sync_status: "synced",
    sync_error: null,
    ...over,
  };
}

async function seed(people: LocalKnownPerson[]) {
  await getDb().known_people.bulkPut(people);
}

describe("PassengerSheet — homonym strip, matricule strip, replace confirmation", () => {
  beforeEach(async () => {
    onClose.mockClear();
    const db = new PaxFlowDB();
    await db.delete();
    db.close();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("shows the scrolling strip when several known people share the typed name, and tapping a card fills the form", async () => {
    await seed([
      known({ id: "a", name: "Malik", company_id_number: "1111", department: "ENG" }),
      known({ id: "b", name: "Malik", company_id_number: "2222", department: "FNB" }),
    ]);
    await mount();
    await type("passengerName", "Mal");

    expect(text()).toContain("Several people share this name");
    expect(container.querySelector(".overflow-x-auto")).not.toBeNull();
    expect(container.querySelector("ul")).toBeNull(); // not the dropdown list
    expect(text()).toContain("ID 1111");
    expect(text()).toContain("ID 2222");
    // Nothing was auto-selected: the matricule field is still empty.
    expect(input("companyIdNumber").value).toBe("");

    await tap(button("Malik")); // first card (most recent first)
    expect(input("passengerName").value).toBe("Malik");
    expect(input("companyIdNumber").value).not.toBe("");
    expect(text()).not.toContain("Several people share this name");
  });

  it("keeps the plain suggestion list when there is no homonym", async () => {
    await seed([known({ id: "a", name: "Malik", company_id_number: "1111", department: "ENG" })]);
    await mount();
    await type("passengerName", "Mal");
    expect(container.querySelector("ul")).not.toBeNull();
    expect(text()).not.toContain("Several people share this name");
  });

  it("'Annuler' applies nothing and switches this seat to 100% manual entry", async () => {
    await seed([
      known({ id: "a", name: "Malik", company_id_number: "1111", department: "ENG" }),
      known({ id: "b", name: "Malik", company_id_number: "2222", department: "FNB" }),
    ]);
    await mount();
    await type("passengerName", "Mal");
    await tap(button("Annuler"));

    // Every field starts from zero, strip gone.
    expect(input("passengerName").value).toBe("");
    expect(input("companyIdNumber").value).toBe("");
    expect(input("department").value).toBe("");
    expect(input("companyName").value).toBe("");
    expect(text()).not.toContain("Several people share this name");

    // No suggestions any more on this sheet, name or matricule.
    await type("passengerName", "Malik");
    expect(container.querySelector("ul")).toBeNull();
    expect(text()).not.toContain("Several people share this name");
    await type("companyIdNumber", "1111");
    expect(container.querySelector("ul")).toBeNull();
    await type("companyIdNumber", "");

    // Classification is computed normally from what is typed: a contractor.
    await type("passengerName", "Someone New");
    await type("companyName", "Valet");
    await act(async () => {
      (container.querySelector("button[type=submit]") as HTMLButtonElement).click();
    });
    await flush();
    const saved = await getDb().passengers.toArray();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      name: "Someone New",
      company_id_number: null,
      company_name: "Valet",
      classification_computed: "CC",
      classification_final: "CC",
      classification_overridden: false,
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("shows ALL entries sharing a typed matricule in the same strip, never auto-selecting one", async () => {
    await seed([
      known({ id: "a", name: "Malik", company_id_number: "9999", department: "ENG" }),
      known({ id: "b", name: "Sofia", company_id_number: "9999", department: "FNB" }),
    ]);
    await mount();
    await type("companyIdNumber", "9999");

    expect(text()).toContain("saved with this ID");
    expect(container.querySelector(".overflow-x-auto")).not.toBeNull();
    expect(container.querySelector("ul")).toBeNull();
    expect(text()).toContain("Malik");
    expect(text()).toContain("Sofia");
    expect(input("passengerName").value).toBe(""); // nothing prefilled

    await tap(button("Sofia"));
    expect(input("passengerName").value).toBe("Sofia");
    expect(input("department").value).toBe("FNB");
  });

  describe("replace confirmation (same matricule, different name)", () => {
    async function fillAndSave(name: string, matricule: string) {
      await type("passengerName", name);
      await type("companyIdNumber", matricule);
      await act(async () => {
        (container.querySelector("button[type=submit]") as HTMLButtonElement).click();
      });
      await flush();
    }

    it("asks before replacing; 'Annuler' saves nothing and returns to the form with the old name untouched", async () => {
      await seed([known({ id: "a", name: "Malik", company_id_number: "1111", department: "ENG" })]);
      await mount();
      await fillAndSave("Zed", "1111");

      expect(text()).toContain("Ce matricule est déjà associé à Malik — remplacer par Zed ?");
      expect(await getDb().passengers.count()).toBe(0); // not saved yet
      expect(onClose).not.toHaveBeenCalled();

      const notice = container.querySelector('[role="alert"]') as HTMLElement;
      const cancel = Array.from(notice.querySelectorAll("button")).find((b) => b.textContent === "Annuler")!;
      await tap(cancel);

      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(onClose).not.toHaveBeenCalled(); // the sheet stays open to fix the matricule
      expect((await getDb().known_people.get("a"))?.name).toBe("Malik");
      expect(await getDb().passengers.count()).toBe(0);

      // Fix the matricule and carry on: no prompt, saved at once.
      await type("companyIdNumber", "4444");
      await act(async () => {
        (container.querySelector("button[type=submit]") as HTMLButtonElement).click();
      });
      await flush();
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(await getDb().passengers.count()).toBe(1);
      expect(onClose).toHaveBeenCalled();
      expect((await getDb().known_people.get("a"))?.name).toBe("Malik");
    });

    it("'Confirmer' saves the passenger and replaces the remembered name in one tap", async () => {
      await seed([known({ id: "a", name: "Malik", company_id_number: "1111", department: "ENG" })]);
      await mount();
      await fillAndSave("Zed", "1111");

      const notice = container.querySelector('[role="alert"]') as HTMLElement;
      const confirm = Array.from(notice.querySelectorAll("button")).find((b) => b.textContent === "Confirmer")!;
      await tap(confirm);

      expect(onClose).toHaveBeenCalled();
      const passengers = await getDb().passengers.toArray();
      expect(passengers).toHaveLength(1);
      expect(passengers[0]).toMatchObject({ name: "Zed", company_id_number: "1111" });
      expect((await getDb().known_people.get("a"))?.name).toBe("Zed");
    });

    it("does not ask when the name is the same (case aside) or when there's no matricule", async () => {
      await seed([known({ id: "a", name: "Malik", company_id_number: "1111", department: "ENG" })]);
      await mount();
      await fillAndSave("malik", "1111");
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(await getDb().passengers.count()).toBe(1);
    });

    it("never prompts about another account's remembered matricule", async () => {
      await seed([known({ id: "x", owner_id: "someone-else", name: "Malik", company_id_number: "1111" })]);
      await mount();
      await fillAndSave("Zed", "1111");
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(await getDb().passengers.count()).toBe(1);
    });
  });
});

const submit = async () => {
  await act(async () => {
    (container.querySelector("button[type=submit]") as HTMLButtonElement).click();
  });
  await flush();
};
const alertText = () => (container.querySelector('[role="alert"]') as HTMLElement | null)?.textContent ?? "";
const alertButton = (label: string) =>
  Array.from((container.querySelector('[role="alert"]') as HTMLElement).querySelectorAll("button")).find(
    (b) => b.textContent === label,
  ) as HTMLButtonElement;

describe("PassengerSheet — department change on a known matricule (v1.25)", () => {
  beforeEach(async () => {
    onClose.mockClear();
    const db = new PaxFlowDB();
    await db.delete();
    db.close();
    await seed([known({ id: "a", name: "Malik", company_id_number: "1111", department: "ENG" })]);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function fill(name: string, matricule: string, department: string) {
    await type("passengerName", name);
    await type("companyIdNumber", matricule);
    await type("department", department);
  }

  it("asks only when Save is pressed — never while the AB is typing", async () => {
    await mount();
    await fill("Malik", "1111", "FNB");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(await getDb().passengers.count()).toBe(0);
    await submit();
    expect(alertText()).toContain("Ce matricule (Malik) était associé au département ENG — passer à FNB ?");
  });

  it("nothing is saved until the tap, and the remembered department is still ENG meanwhile", async () => {
    await mount();
    await fill("Malik", "1111", "FNB");
    await submit();
    expect(await getDb().passengers.count()).toBe(0);
    expect(onClose).not.toHaveBeenCalled();
    expect((await getDb().known_people.get("a"))?.department).toBe("ENG");
  });

  it("'Confirmer' saves the passenger and the remembered department becomes FNB, in one tap", async () => {
    await mount();
    await fill("Malik", "1111", "FNB");
    await submit();
    await tap(alertButton("Confirmer"));
    expect(onClose).toHaveBeenCalled();
    expect(await getDb().passengers.toArray()).toHaveLength(1);
    expect((await getDb().passengers.toArray())[0]).toMatchObject({ name: "Malik", department: "FNB" });
    const memory = await getDb().known_people.toArray();
    expect(memory).toHaveLength(1);
    expect(memory[0]).toMatchObject({ id: "a", name: "Malik", department: "FNB" });
  });

  it("'Annuler' leaves the memory on ENG, keeps the sheet open with what was typed, and saves nothing yet", async () => {
    await mount();
    await fill("Malik", "1111", "FNB");
    await submit();
    await tap(alertButton("Annuler"));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(input("department").value).toBe("FNB"); // the AB can correct it by hand
    expect((await getDb().known_people.get("a"))?.department).toBe("ENG");
    expect(await getDb().passengers.count()).toBe(0);
  });

  it("after 'Annuler', saving that same department goes through without asking again, and leaves the memory untouched", async () => {
    await mount();
    await fill("Malik", "1111", "FNB");
    await submit();
    await tap(alertButton("Annuler"));
    await submit();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(onClose).toHaveBeenCalled();
    expect((await getDb().passengers.toArray())[0]).toMatchObject({ name: "Malik", department: "FNB" }); // this passenger as typed
    expect((await getDb().known_people.get("a"))?.department).toBe("ENG"); // memory not affected
    expect(await getDb().known_people.count()).toBe(1);
  });

  it("after 'Annuler', correcting the department back to the remembered one saves quietly", async () => {
    await mount();
    await fill("Malik", "1111", "FNB");
    await submit();
    await tap(alertButton("Annuler"));
    await type("department", "ENG");
    await submit();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect((await getDb().passengers.toArray())[0]).toMatchObject({ department: "ENG" });
    expect((await getDb().known_people.get("a"))?.department).toBe("ENG");
  });

  it("after 'Annuler', typing yet another department asks again (the earlier refusal covered only the first value)", async () => {
    await mount();
    await fill("Malik", "1111", "FNB");
    await submit();
    await tap(alertButton("Annuler"));
    await type("department", "KIT");
    await submit();
    expect(alertText()).toContain("passer à KIT ?");
  });

  it("does not ask for the same department, whatever the case or padding", async () => {
    await mount();
    await fill("malik", "1111", " eng ");
    await submit();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });

  it("does not ask when the department is left blank, and the remembered ENG survives", async () => {
    await mount();
    await fill("Malik", "1111", "");
    await submit();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(onClose).toHaveBeenCalled();
    expect((await getDb().known_people.get("a"))?.department).toBe("ENG");
  });

  it("does not ask when nothing is remembered for that matricule, or no department was remembered", async () => {
    await seed([known({ id: "b", name: "Nodept", company_id_number: "2222", department: null })]);
    await mount();
    await fill("Nodept", "2222", "FNB");
    await submit();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect((await getDb().known_people.get("b"))?.department).toBe("FNB"); // simply learned
  });

  it("a different NAME on a known matricule still gets the older rename question, not this one", async () => {
    await mount();
    await fill("Zed", "1111", "FNB");
    await submit();
    expect(alertText()).toContain("Ce matricule est déjà associé à Malik — remplacer par Zed ?");
  });

  it("never asks about another account's remembered matricule", async () => {
    await seed([known({ id: "x", owner_id: "someone-else", name: "Pat", company_id_number: "7777", department: "ENG" })]);
    await mount();
    await fill("Pat", "7777", "FNB");
    await submit();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(await getDb().passengers.count()).toBe(1);
  });

  it("picking the remembered person from the suggestions never triggers it (nothing changed)", async () => {
    await mount();
    await type("passengerName", "Mal");
    await tap(button("Malik"));
    await submit();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });
});

describe("PassengerSheet — Contractors (CC) sharing a name, different companies", () => {
  beforeEach(async () => {
    onClose.mockClear();
    const db = new PaxFlowDB();
    await db.delete();
    db.close();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function saveContractor(seat: number, name: string, company: string) {
    await mount(seat);
    await type("passengerName", name);
    await type("companyName", company);
    await submit();
    await act(async () => root.unmount());
    container.remove();
  }

  it("entering two same-named Contractors of different companies keeps BOTH in memory — the second never overwrites the first", async () => {
    await saveContractor(1, "John Smith", "Valet");
    await saveContractor(2, "John Smith", "Falcon Scaffolding");
    const memory = await getDb().known_people.toArray();
    expect(memory).toHaveLength(2);
    expect(memory.map((p) => p.company_name).sort()).toEqual(["Falcon Scaffolding", "Valet"]);
    expect(memory.every((p) => !p.company_id_number)).toBe(true);
  });

  it("typing that name then offers both in the scrolling strip: name, 'No ID', company, CC badge — plus 'Annuler'", async () => {
    await saveContractor(1, "John Smith", "Valet");
    await saveContractor(2, "John Smith", "Falcon Scaffolding");
    await mount(5);
    await type("passengerName", "John");

    expect(text()).toContain("Several people share this name");
    expect(container.querySelector(".overflow-x-auto")).not.toBeNull();
    const cards = Array.from(container.querySelectorAll('[role="group"] button')).filter((b) => b.textContent !== "Annuler");
    expect(cards).toHaveLength(2);
    const cardsText = cards.map((c) => c.textContent ?? "");
    expect(cardsText.some((t) => t.includes("John Smith") && t.includes("Valet") && t.includes("CC") && t.includes("No ID"))).toBe(true);
    expect(cardsText.some((t) => t.includes("John Smith") && t.includes("Falcon Scaffolding") && t.includes("CC") && t.includes("No ID"))).toBe(true);
    expect(Array.from(container.querySelectorAll("button")).some((b) => b.textContent === "Annuler")).toBe(true);
    // nothing is chosen for the AB
    expect(input("companyName").value).toBe("");
  });

  it("tapping the Falcon card fills that person's company; Annuler instead goes to blank manual entry", async () => {
    await saveContractor(1, "John Smith", "Valet");
    await saveContractor(2, "John Smith", "Falcon Scaffolding");
    await mount(5);
    await type("passengerName", "John");
    const falcon = Array.from(container.querySelectorAll('[role="group"] button')).find((b) => b.textContent?.includes("Falcon")) as HTMLElement;
    await tap(falcon);
    expect(input("passengerName").value).toBe("John Smith");
    expect(input("companyName").value).toBe("Falcon Scaffolding");
    expect(container.textContent).not.toContain("Several people share this name");

    await act(async () => root.unmount());
    container.remove();
    await mount(6);
    await type("passengerName", "John");
    await tap(button("Annuler"));
    expect(input("passengerName").value).toBe("");
    expect(input("companyName").value).toBe("");
  });

  it("re-entering a known company for that name is the same person: no third entry; a NEW company adds one, touching nothing else", async () => {
    await saveContractor(1, "John Smith", "Valet");
    await saveContractor(2, "John Smith", "Falcon Scaffolding");
    const before = await getDb().known_people.toArray();
    await saveContractor(3, "John Smith", "Valet"); // already known
    expect(await getDb().known_people.count()).toBe(2);
    await saveContractor(4, "John Smith", "UHS"); // new company for that name
    const after = await getDb().known_people.toArray();
    expect(after).toHaveLength(3);
    for (const old of before) {
      const same = after.find((p) => p.id === old.id)!;
      expect(same.company_name).toBe(old.company_name); // the earlier two are untouched
      expect(same.name).toBe(old.name);
    }
  });

  it("a Contractor and a TM who share a name are not confused either", async () => {
    await seed([known({ id: "tm", name: "John Smith", company_id_number: "5555", department: "ENG" })]);
    await saveContractor(1, "John Smith", "Valet");
    const memory = await getDb().known_people.toArray();
    expect(memory).toHaveLength(2);
    expect(memory.find((p) => p.id === "tm")).toMatchObject({ company_id_number: "5555", department: "ENG", company_name: null });
  });
});
