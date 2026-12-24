import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb, PaxFlowDB } from "./db";
import {
  findDepartmentChange,
  findMatriculeConflict,
  hasHomonyms,
  rememberPerson,
  searchKnownPeople,
  searchKnownPeopleByCompanyId,
} from "./known-people";

describe("known-people (§4.5)", () => {
  beforeEach(async () => {
    const db = new PaxFlowDB();
    await db.delete();
    db.close();
  });

  it("does not suggest anything below 2 characters", async () => {
    await rememberPerson("u1", {
      name: "Malik",
      companyIdNumber: null,
      department: "ENG",
      companyName: null,
    });
    expect(await searchKnownPeople("u1", "M")).toEqual([]);
  });

  it("finds a case-insensitive substring match", async () => {
    await rememberPerson("u1", {
      name: "Malik",
      companyIdNumber: null,
      department: "ENG",
      companyName: null,
    });
    const results = await searchKnownPeople("u1", "mal");
    expect(results).toHaveLength(1);
    expect(results[0].name).toBe("Malik");
  });

  it("never returns another owner's people (strictly private, §13.2)", async () => {
    await rememberPerson("u1", {
      name: "Malik",
      companyIdNumber: null,
      department: "ENG",
      companyName: null,
    });
    expect(await searchKnownPeople("u2", "mal")).toEqual([]);
  });

  it("upserts by (owner_id, name) when there is no matricule, instead of creating a duplicate", async () => {
    await rememberPerson("u1", {
      name: "Malik",
      companyIdNumber: null,
      department: "ENG",
      companyName: null,
    });
    await rememberPerson("u1", {
      name: "Malik",
      companyIdNumber: null,
      department: "FNB",
      companyName: null,
    });

    const db = getDb();
    const all = await db.known_people.where("owner_id").equals("u1").toArray();
    expect(all).toHaveLength(1);
    expect(all[0].department).toBe("FNB");
  });

  it("does nothing for a blank name", async () => {
    await rememberPerson("u1", {
      name: "   ",
      companyIdNumber: null,
      department: "ENG",
      companyName: null,
    });
    const db = getDb();
    expect(await db.known_people.where("owner_id").equals("u1").count()).toBe(
      0,
    );
  });

  it("upserts by matricule when present, updating that same person's details", async () => {
    await rememberPerson("u1", {
      name: "Malik",
      companyIdNumber: "1234",
      department: "ENG",
      companyName: null,
    });
    await rememberPerson("u1", {
      name: "Malik",
      companyIdNumber: "1234",
      department: "FNB",
      companyName: null,
    });

    const db = getDb();
    const all = await db.known_people.where("owner_id").equals("u1").toArray();
    expect(all).toHaveLength(1);
    expect(all[0].department).toBe("FNB");
  });

  it("keeps homonyms (same name, different matricule) as separate people — two TMs never share a matricule (§4.1)", async () => {
    await rememberPerson("u1", {
      name: "Malik",
      companyIdNumber: "1111",
      department: "ENG",
      companyName: null,
    });
    await rememberPerson("u1", {
      name: "Malik",
      companyIdNumber: "2222",
      department: "FNB",
      companyName: null,
    });

    const db = getDb();
    const all = await db.known_people.where("owner_id").equals("u1").toArray();
    expect(all).toHaveLength(2);
    expect(all.map((p) => p.company_id_number).sort()).toEqual(["1111", "2222"]);
  });

  it("does not let a no-matricule entry clobber a homonym's matriculed memory", async () => {
    await rememberPerson("u1", {
      name: "Malik",
      companyIdNumber: "1111",
      department: "ENG",
      companyName: null,
    });
    // A different Malik, entered later as a Contractor with no matricule.
    await rememberPerson("u1", {
      name: "Malik",
      companyIdNumber: null,
      department: null,
      companyName: "Valet",
    });

    const db = getDb();
    const all = await db.known_people.where("owner_id").equals("u1").toArray();
    expect(all).toHaveLength(2);
    const withId = all.find((p) => p.company_id_number === "1111");
    expect(withId?.department).toBe("ENG");
  });

  describe("findMatriculeConflict", () => {
    const malik = { name: "Malik", companyIdNumber: "1111", department: "ENG", companyName: null };

    it("returns the remembered person a save under another name would rename", async () => {
      await rememberPerson("u1", malik);
      const clash = await findMatriculeConflict("u1", "1111", "Zed");
      expect(clash?.name).toBe("Malik");
    });

    it("returns null for the same name (case/padding aside), no matricule, or an unknown matricule", async () => {
      await rememberPerson("u1", malik);
      expect(await findMatriculeConflict("u1", "1111", "  malik ")).toBeNull();
      expect(await findMatriculeConflict("u1", "", "Zed")).toBeNull();
      expect(await findMatriculeConflict("u1", null, "Zed")).toBeNull();
      expect(await findMatriculeConflict("u1", "2222", "Zed")).toBeNull();
      expect(await findMatriculeConflict("u1", "1111", "   ")).toBeNull();
    });

    it("never sees another owner's remembered people (strictly private)", async () => {
      await rememberPerson("u1", malik);
      expect(await findMatriculeConflict("u2", "1111", "Zed")).toBeNull();
    });

    it("flags exactly the row rememberPerson would overwrite", async () => {
      await rememberPerson("u1", malik);
      const clash = await findMatriculeConflict("u1", "1111", "Zed");
      await rememberPerson("u1", { ...malik, name: "Zed" });
      const all = await getDb().known_people.where("owner_id").equals("u1").toArray();
      expect(all).toHaveLength(1);
      expect(all[0].id).toBe(clash?.id);
      expect(all[0].name).toBe("Zed");
    });
  });

  describe("Contractors (CC) sharing a name stay separate people", () => {
    const valet = { name: "John Smith", companyIdNumber: null, department: null, companyName: "Valet" };
    const falcon = { ...valet, companyName: "Falcon Scaffolding" };

    it("two Contractors with the same name but different companies are two remembered people, not one overwritten by the other", async () => {
      await rememberPerson("u1", valet);
      await rememberPerson("u1", falcon);
      const all = await getDb().known_people.where("owner_id").equals("u1").toArray();
      expect(all).toHaveLength(2);
      expect(all.map((p) => p.company_name).sort()).toEqual(["Falcon Scaffolding", "Valet"]);
    });

    it("entering the same Contractor again (same name + company, case/padding aside) updates that entry instead of duplicating it", async () => {
      await rememberPerson("u1", valet);
      await rememberPerson("u1", { ...valet, name: " john smith ", companyName: " VALET " });
      const all = await getDb().known_people.where("owner_id").equals("u1").toArray();
      expect(all).toHaveLength(1);
      expect(all[0].name).toBe("john smith");
    });

    it("both show up when the name is searched, so the disambiguation strip can offer them", async () => {
      await rememberPerson("u1", valet);
      await rememberPerson("u1", falcon);
      const found = await searchKnownPeople("u1", "john");
      expect(found).toHaveLength(2);
      expect(hasHomonyms(found)).toBe(true);
    });

    it("a TM without a matricule (Director / Manager / new joiner) keeps the old behaviour: same name -> one entry, department updated", async () => {
      await rememberPerson("u1", { name: "Dana", companyIdNumber: null, department: "ENG", companyName: null });
      await rememberPerson("u1", { name: "Dana", companyIdNumber: null, department: "FNB", companyName: null });
      const all = await getDb().known_people.where("owner_id").equals("u1").toArray();
      expect(all).toHaveLength(1);
      expect(all[0].department).toBe("FNB");
    });

    it("a Contractor never merges into a no-company, no-matricule person of the same name", async () => {
      await rememberPerson("u1", { name: "Dana", companyIdNumber: null, department: "ENG", companyName: null });
      await rememberPerson("u1", { name: "Dana", companyIdNumber: null, department: null, companyName: "Valet" });
      expect(await getDb().known_people.where("owner_id").equals("u1").count()).toBe(2);
    });
  });

  describe("findDepartmentChange (same matricule, same name, other department)", () => {
    const malik = { name: "Malik", companyIdNumber: "1111", department: "ENG", companyName: null };

    it("returns the remembered person when the matricule and name match but the department differs", async () => {
      await rememberPerson("u1", malik);
      const moved = await findDepartmentChange("u1", "1111", "Malik", "FNB");
      expect(moved?.department).toBe("ENG");
      expect(moved?.name).toBe("Malik");
    });

    it("ignores case and padding on both the name and the department", async () => {
      await rememberPerson("u1", malik);
      expect(await findDepartmentChange("u1", " 1111 ", "  malik ", " fnb ")).not.toBeNull();
      expect(await findDepartmentChange("u1", "1111", "MALIK", " eng ")).toBeNull(); // same department
    });

    it("returns null when there is nothing to confirm: same department, blank department, nothing remembered, no matricule, unknown matricule", async () => {
      await rememberPerson("u1", malik);
      expect(await findDepartmentChange("u1", "1111", "Malik", "ENG")).toBeNull();
      expect(await findDepartmentChange("u1", "1111", "Malik", "")).toBeNull();
      expect(await findDepartmentChange("u1", "1111", "Malik", null)).toBeNull();
      expect(await findDepartmentChange("u1", "9999", "Malik", "FNB")).toBeNull();
      expect(await findDepartmentChange("u1", "", "Malik", "FNB")).toBeNull();
      expect(await findDepartmentChange("u1", null, "Malik", "FNB")).toBeNull();
      await rememberPerson("u1", { name: "Nodept", companyIdNumber: "2222", department: null, companyName: null });
      expect(await findDepartmentChange("u1", "2222", "Nodept", "FNB")).toBeNull(); // nothing to overwrite: just learn it
    });

    it("leaves a NAME change to findMatriculeConflict (a different name is not a department change)", async () => {
      await rememberPerson("u1", malik);
      expect(await findDepartmentChange("u1", "1111", "Zed", "FNB")).toBeNull();
      expect(await findMatriculeConflict("u1", "1111", "Zed")).not.toBeNull();
    });

    it("never sees another owner's remembered people (strictly private)", async () => {
      await rememberPerson("someone-else", malik);
      expect(await findDepartmentChange("u1", "1111", "Malik", "FNB")).toBeNull();
    });

    it("flags exactly the row rememberPerson would update", async () => {
      await rememberPerson("u1", malik);
      const moved = await findDepartmentChange("u1", "1111", "Malik", "FNB");
      await rememberPerson("u1", { ...malik, department: "FNB" });
      const all = await getDb().known_people.where("owner_id").equals("u1").toArray();
      expect(all).toHaveLength(1);
      expect(all[0].id).toBe(moved?.id);
      expect(all[0].department).toBe("FNB");
    });
  });

  describe("rememberPerson and the remembered department", () => {
    const malik = { name: "Malik", companyIdNumber: "1111", department: "ENG", companyName: null };

    it("a new department replaces the remembered one (the confirmed transfer)", async () => {
      await rememberPerson("u1", malik);
      await rememberPerson("u1", { ...malik, department: "FNB" });
      expect((await getDb().known_people.toArray())[0].department).toBe("FNB");
    });

    it("a blank department does NOT erase the remembered one for the same person", async () => {
      await rememberPerson("u1", malik);
      await rememberPerson("u1", { ...malik, department: null });
      expect((await getDb().known_people.toArray())[0].department).toBe("ENG");
    });

    it("...but a person replaced under another name does not inherit the previous person's department", async () => {
      await rememberPerson("u1", malik);
      await rememberPerson("u1", { ...malik, name: "Zed", department: null });
      const row = (await getDb().known_people.toArray())[0];
      expect(row.name).toBe("Zed");
      expect(row.department).toBeNull();
    });

    it("keepRememberedDepartment saves everything else but leaves the remembered department alone (a declined transfer)", async () => {
      await rememberPerson("u1", malik);
      const before = (await getDb().known_people.toArray())[0];
      await rememberPerson("u1", { ...malik, department: "FNB" }, { keepRememberedDepartment: true });
      const all = await getDb().known_people.toArray();
      expect(all).toHaveLength(1);
      expect(all[0].department).toBe("ENG");
      expect(all[0].last_used_at >= before.last_used_at).toBe(true);
    });
  });

  describe("hasHomonyms", () => {
    it("is true when two people share a name, whatever the case or padding", () => {
      expect(hasHomonyms([{ name: "Malik" }, { name: "Sofia" }, { name: " malik " }])).toBe(true);
    });

    it("is false when every name is distinct (even if one contains another)", () => {
      expect(hasHomonyms([{ name: "Malik" }, { name: "Malika" }])).toBe(false);
      expect(hasHomonyms([])).toBe(false);
    });

    it("sees a TM and a CC with the same name as homonyms", async () => {
      await rememberPerson("u1", { name: "Malik", companyIdNumber: "1111", department: "ENG", companyName: null });
      await rememberPerson("u1", { name: "Malik", companyIdNumber: null, department: null, companyName: "Valet" });
      expect(hasHomonyms(await searchKnownPeople("u1", "malik"))).toBe(true);
    });
  });

  describe("searchKnownPeopleByCompanyId (reverse lookup, TM-only)", () => {
    it("finds the exact matricule match", async () => {
      await rememberPerson("u1", {
        name: "Malik",
        companyIdNumber: "5678",
        department: "ENG",
        companyName: null,
      });
      const results = await searchKnownPeopleByCompanyId("u1", "5678");
      expect(results).toHaveLength(1);
      expect(results[0].name).toBe("Malik");
      expect(results[0].department).toBe("ENG");
    });

    it("returns EVERY entry sharing a matricule (a past entry error), never just one", async () => {
      // rememberPerson merges by matricule on one device, but two devices (or
      // old data) can leave two rows with the same matricule and different
      // names — the sheet must be able to show both, not pick one.
      const db = getDb();
      const base = {
        owner_id: "u1",
        company_id_number: "9999",
        company_name: null,
        created_at: "2026-10-01T00:00:00Z",
        sync_status: "synced" as const,
        sync_error: null,
      };
      await db.known_people.put({ ...base, id: "a", name: "Malik", department: "ENG", last_used_at: "2026-10-02T00:00:00Z" });
      await db.known_people.put({ ...base, id: "b", name: "Sofia", department: "FNB", last_used_at: "2026-10-03T00:00:00Z" });

      const results = await searchKnownPeopleByCompanyId("u1", "9999");
      expect(results.map((p) => p.name)).toEqual(["Sofia", "Malik"]);
    });

    it("requires an exact match, not a substring", async () => {
      await rememberPerson("u1", {
        name: "Malik",
        companyIdNumber: "5678",
        department: "ENG",
        companyName: null,
      });
      expect(await searchKnownPeopleByCompanyId("u1", "567")).toEqual([]);
    });

    it("never matches a Contractor (no matricule at all, §4.1)", async () => {
      await rememberPerson("u1", {
        name: "Sofia",
        companyIdNumber: null,
        department: null,
        companyName: "Valet",
      });
      expect(await searchKnownPeopleByCompanyId("u1", "")).toEqual([]);
    });

    it("never returns another owner's people (strictly private, §13.2)", async () => {
      await rememberPerson("u1", {
        name: "Malik",
        companyIdNumber: "5678",
        department: "ENG",
        companyName: null,
      });
      expect(await searchKnownPeopleByCompanyId("u2", "5678")).toEqual([]);
    });
  });
});
