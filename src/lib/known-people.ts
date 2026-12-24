// Mémoire intelligente — docs/cahier-des-charges.md §4.5. Local cache only
// at this step (§21 step 8); pushing to Supabase in the background is
// built generically for every syncable table at §21 step 13, not here.
import { getDb } from "./db";
import type { LocalKnownPerson } from "./db/schema";

export interface PersonDetails {
  name: string;
  companyIdNumber: string | null;
  department: string | null;
  companyName: string | null;
}

export async function searchKnownPeople(
  ownerId: string,
  query: string,
  limit = 5,
): Promise<LocalKnownPerson[]> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];

  const all = await getDb()
    .known_people.where("owner_id")
    .equals(ownerId)
    .toArray();

  return all
    .filter((p) => p.name.toLowerCase().includes(q))
    .sort((a, b) => b.last_used_at.localeCompare(a.last_used_at))
    .slice(0, limit);
}

// Reverse lookup: matricule -> name/department. TM-only by construction —
// a Company ID Number is the classification rule's (§4.1) most reliable
// per-person identifier (two TMs never share one, unlike names), while CC
// never has one filled in at all, so this naturally never matches a CC.
// Exact match (not substring, unlike searchKnownPeople): a matricule
// either is or isn't this person's.
export async function searchKnownPeopleByCompanyId(
  ownerId: string,
  companyIdNumber: string,
  limit = 5,
): Promise<LocalKnownPerson[]> {
  const q = companyIdNumber.trim();
  if (!q) return [];

  const all = await getDb()
    .known_people.where("owner_id")
    .equals(ownerId)
    .toArray();

  return all
    .filter((p) => p.company_id_number === q)
    .sort((a, b) => b.last_used_at.localeCompare(a.last_used_at))
    .slice(0, limit);
}

// The remembered person that saving `name` under this matricule would
// silently rename, or null when there's nothing to warn about: no matricule,
// no remembered entry for it on this device, or the remembered entry already
// has this name (case/padding aside). Uses the exact same lookup as
// rememberPerson (owner-scoped, first row with that matricule), so the
// warning is about precisely the row that call would overwrite. The sheet
// shows a one-tap confirmation for this (§4.5) — saving itself is never
// blocked by it beyond that tap.
export async function findMatriculeConflict(
  ownerId: string,
  companyIdNumber: string | null | undefined,
  name: string,
): Promise<LocalKnownPerson | null> {
  const id = companyIdNumber?.trim();
  const newName = name.trim().toLowerCase();
  if (!id || !newName) return null;

  const existing = await getDb()
    .known_people.where("owner_id")
    .equals(ownerId)
    .filter((p) => p.company_id_number === id)
    .first();
  if (!existing) return null;
  return existing.name.trim().toLowerCase() === newName ? null : existing;
}

// Case/padding-insensitive comparison key used for names, companies and
// departments: "ENG", " eng " and "Eng" are the same thing here.
const norm = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();

// The remembered person whose DEPARTMENT saving this passenger would change, or
// null when there is nothing to ask (§4.5, v1.25). Same matricule AND same name
// (a different name is findMatriculeConflict's business), but a different
// department: a transfer or a promotion, which is legitimate — the sheet shows a
// one-tap confirmation before the memory is updated. Nothing to ask when:
//  - the new department is blank (leaving it empty is not a different department;
//    rememberPerson keeps the remembered one in that case), or
//  - the remembered person has no department yet (nothing is overwritten — the
//    department is just learned), or
//  - it is the same department (case/padding aside).
// Uses the exact same lookup as rememberPerson (owner-scoped, first row with that
// matricule), so the question is about precisely the row that call would update.
export async function findDepartmentChange(
  ownerId: string,
  companyIdNumber: string | null | undefined,
  name: string,
  department: string | null | undefined,
): Promise<LocalKnownPerson | null> {
  const id = companyIdNumber?.trim();
  const newName = norm(name);
  const newDepartment = norm(department);
  if (!id || !newName || !newDepartment) return null;

  const existing = await getDb()
    .known_people.where("owner_id")
    .equals(ownerId)
    .filter((p) => p.company_id_number === id)
    .first();
  if (!existing || norm(existing.name) !== newName) return null;

  const oldDepartment = norm(existing.department);
  if (!oldDepartment || oldDepartment === newDepartment) return null;
  return existing;
}

// True when at least two of these known people share the same name
// (case-insensitive, trimmed) — homonyms, TM and/or CC mixed (§4.1: two TMs
// never share a matricule, but different people routinely share a name).
// The passenger sheet switches from its plain suggestion list to the
// scrolling disambiguation strip exactly in that case.
export function hasHomonyms(people: Pick<LocalKnownPerson, "name">[]): boolean {
  const seen = new Set<string>();
  for (const p of people) {
    const key = p.name.trim().toLowerCase();
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

// Upserts by (owner_id, company_id_number) when there is one, since two TMs
// never share a matricule (§4.1) — that's the reliable identity for that
// category. Homonyms (same name, different matricule) must stay as
// separate known_people rows, or the second one entered would silently
// overwrite the first's remembered details.
//
// Without a matricule (a Contractor, or a Director/Manager/new-joiner TM) there
// is no id to go by, so the identity is the name AND the external company:
// two Contractors who share a name but work for different companies are two
// people and must stay two entries — before 2026-12-24 the second silently
// overwrote the first, so the disambiguation strip could never offer both. A TM
// without a matricule has no company, so for them it is still just the name (a
// change of department updates their one entry). Case and padding never matter.
// A no-matricule entry never matches a matriculed one, so it can't clobber a
// TM's memory that happens to share a name.
//
// Department (matricule path only): a blank one never erases the remembered
// department of the SAME person; and `keepRememberedDepartment` is for a
// transfer the AB declined to record — everything else is saved, the
// remembered department is left as it was.
export async function rememberPerson(
  ownerId: string,
  details: PersonDetails,
  options: { keepRememberedDepartment?: boolean } = {},
): Promise<void> {
  const db = getDb();
  const name = details.name.trim();
  if (!name) return;
  const now = new Date().toISOString();
  const companyIdNumber = details.companyIdNumber?.trim() || null;

  const existing = companyIdNumber
    ? await db.known_people
        .where("owner_id")
        .equals(ownerId)
        .filter((p) => p.company_id_number === companyIdNumber)
        .first()
    : await db.known_people
        .where("owner_id")
        .equals(ownerId)
        .filter(
          (p) =>
            !p.company_id_number &&
            norm(p.name) === norm(name) &&
            norm(p.company_name) === norm(details.companyName),
        )
        .first();

  // Matricule path: the department to store.
  const samePerson = !!existing && !!companyIdNumber && norm(existing.name) === norm(name);
  const department =
    samePerson && (options.keepRememberedDepartment || !details.department?.trim())
      ? existing!.department
      : details.department;

  await db.known_people.put({
    id: existing?.id ?? crypto.randomUUID(),
    owner_id: ownerId,
    name,
    company_id_number: companyIdNumber,
    department,
    company_name: details.companyName,
    last_used_at: now,
    created_at: existing?.created_at ?? now,
    sync_status: "pending",
    sync_error: null,
  });
}
