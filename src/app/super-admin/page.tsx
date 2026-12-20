import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { MANIFEST_TEMPLATE_BUCKET, MANIFEST_TEMPLATES } from "@/lib/manifest-template";
import type { SeatLayoutRef } from "@/lib/seat-layouts";
import { compareVesselNames } from "@/lib/vessel-order";
import { updateUserRole, updateVesselStatus } from "./actions";
import { ManifestTemplateUpload } from "./manifest-template-upload";
import { DeleteUserButton } from "./delete-user-button";
import { ResetPasswordButton } from "./reset-password-button";
import { expectedTargetConfirmation } from "@/lib/account-deletion-shared";

export default async function SuperAdminPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: myProfile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (myProfile?.role !== "super_admin") {
    redirect("/");
  }

  // Paged for the same reason as the Supervision list: a plain select stops
  // silently at 1,000 rows.
  const profiles: { id: string; full_name: string | null; role: string }[] = [];
  for (let from = 0; ; from += 500) {
    const { data, error } = await supabase
      .from("profiles")
      .select("id, full_name, role")
      .order("full_name")
      .order("id")
      .range(from, from + 499);
    if (error || !data) break;
    profiles.push(...data);
    if (data.length < 500) break;
  }

  // Emails aren't stored on profiles — only auth.users has them, which
  // needs the service role to list (§16.5).
  const admin = createAdminClient();
  // listUsers() returns ONE page of 50 by default — past 50 accounts the
  // remaining users silently showed "—" instead of their email. Walk every page.
  const emailById = new Map<string, string>();
  for (let page = 1; ; page++) {
    const { data: authUsers } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    const users = authUsers?.users ?? [];
    for (const u of users) emailById.set(u.id, u.email ?? "—");
    if (users.length < 1000) break;
  }

  const { data: vessels } = await supabase.from("vessels").select("*");
  const sortedVessels = (vessels ?? [])
    .slice()
    .sort((a, b) => compareVesselNames(a.name, b.name));

  const { data: auditLog } = await supabase
    .from("audit_log")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(50);

  // One row per paper form, looked up by its own well-known id — never a
  // bare .maybeSingle() over the whole table, which errors once there is
  // more than one row.
  async function loadManifestTemplate(layoutRef: SeatLayoutRef) {
    const { data: row } = await supabase
      .from("manifest_template")
      .select("storage_path, updated_at")
      .eq("id", MANIFEST_TEMPLATES[layoutRef].rowId)
      .maybeSingle();
    let previewUrl: string | null = null;
    if (row) {
      const { data: signed } = await supabase.storage
        .from(MANIFEST_TEMPLATE_BUCKET)
        .createSignedUrl(row.storage_path, 300);
      previewUrl = signed?.signedUrl ?? null;
    }
    return { previewUrl, updatedAt: row?.updated_at ?? null };
  }
  const template51 = await loadManifestTemplate("51-seats");
  const template50 = await loadManifestTemplate("50-seats");
  const template45 = await loadManifestTemplate("45-seats");

  return (
    <div className="flex flex-1 flex-col items-center bg-zinc-50 px-6 py-8 dark:bg-black">
      <div className="w-full max-w-lg space-y-8">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
            Super Admin
          </h1>
          <Link
            href="/"
            className="text-sm font-medium text-zinc-900 underline dark:text-zinc-50"
          >
            Back to home
          </Link>
        </div>

        <section className="space-y-2">
          <h2 className="text-sm font-medium text-zinc-600 dark:text-zinc-400">
            Users &amp; roles
          </h2>
          <ul className="space-y-2">
            {(profiles ?? []).map((p) => (
              <li
                key={p.id}
                className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800"
              >
               <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-50">
                    {p.full_name || "—"}
                  </p>
                  <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                    {emailById.get(p.id)}
                  </p>
                </div>
                <form action={updateUserRole} className="flex shrink-0 items-center gap-2">
                  <input type="hidden" name="userId" value={p.id} />
                  <select
                    name="role"
                    defaultValue={p.role}
                    className="rounded-md border border-zinc-300 px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
                  >
                    <option value="user">user</option>
                    <option value="admin">admin</option>
                    <option value="super_admin">super_admin</option>
                  </select>
                  <button
                    type="submit"
                    className="rounded-md bg-zinc-900 px-3 py-1 text-sm font-medium text-white dark:bg-zinc-50 dark:text-zinc-900"
                  >
                    Save
                  </button>
                </form>
               </div>
               {p.id === user.id ? (
                 <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                   This is you — delete your own account from your Profile.
                 </p>
               ) : (
                 <div className="mt-2 flex flex-wrap justify-end gap-2">
                   {/* A Super Admin's password can't be reset from here (the server refuses it too). */}
                   {p.role !== "super_admin" && (
                     <ResetPasswordButton
                       targetId={p.id}
                       confirmLabel={expectedTargetConfirmation(p.full_name, emailById.get(p.id) ?? null)}
                       email={emailById.get(p.id) ?? "—"}
                     />
                   )}
                   <DeleteUserButton
                     targetId={p.id}
                     confirmLabel={expectedTargetConfirmation(p.full_name, emailById.get(p.id) ?? null)}
                     email={emailById.get(p.id) ?? "—"}
                   />
                 </div>
               )}
              </li>
            ))}
          </ul>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-medium text-zinc-600 dark:text-zinc-400">
            Vessels
          </h2>
          <ul className="grid grid-cols-2 gap-2">
            {sortedVessels.map((v) => (
              <li
                key={v.id}
                className="flex items-center justify-between rounded-lg border border-zinc-200 p-3 dark:border-zinc-800"
              >
                <div>
                  <p className="text-sm font-medium text-zinc-900 dark:text-zinc-50">
                    {v.name}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {v.status === "active" ? "Active" : "Out of service"}
                  </p>
                </div>
                <form action={updateVesselStatus}>
                  <input type="hidden" name="vesselId" value={v.id} />
                  <input
                    type="hidden"
                    name="status"
                    value={v.status === "active" ? "out_of_service" : "active"}
                  />
                  <button
                    type="submit"
                    className="rounded-md border border-zinc-300 px-2 py-1 text-xs text-zinc-700 dark:border-zinc-700 dark:text-zinc-300"
                  >
                    {v.status === "active" ? "Mark OOS" : "Mark active"}
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </section>

        <ManifestTemplateUpload
          userId={user.id}
          layoutRef="51-seats"
          title="Manifest template — BIRD 1-8 (51 seats)"
          currentPreviewUrl={template51.previewUrl}
          currentUpdatedAt={template51.updatedAt}
        />

        <ManifestTemplateUpload
          userId={user.id}
          layoutRef="50-seats"
          title="Manifest template — BIRD 9-10 (50 seats)"
          currentPreviewUrl={template50.previewUrl}
          currentUpdatedAt={template50.updatedAt}
        />

        <ManifestTemplateUpload
          userId={user.id}
          layoutRef="45-seats"
          title="Manifest template — ARPM2 / A2 (45 seats)"
          currentPreviewUrl={template45.previewUrl}
          currentUpdatedAt={template45.updatedAt}
        />

        <section className="space-y-2">
          <h2 className="text-sm font-medium text-zinc-600 dark:text-zinc-400">
            Audit log (last 50)
          </h2>
          {!auditLog || auditLog.length === 0 ? (
            <p className="py-4 text-center text-sm text-zinc-500 dark:text-zinc-400">
              No audit entries yet.
            </p>
          ) : (
            <ul className="space-y-1 text-xs">
              {auditLog.map((entry) => (
                <li
                  key={entry.id}
                  className="rounded-md border border-zinc-200 p-2 text-zinc-700 dark:border-zinc-800 dark:text-zinc-300"
                >
                  <span className="font-medium">{entry.action}</span>{" "}
                  <span className="text-zinc-500 dark:text-zinc-400">
                    on {entry.target_table} · {new Date(entry.created_at).toLocaleString()}
                  </span>
                  {entry.metadata != null && (
                    <pre className="mt-1 whitespace-pre-wrap text-[10px] text-zinc-500 dark:text-zinc-400">
                      {JSON.stringify(entry.metadata)}
                    </pre>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
