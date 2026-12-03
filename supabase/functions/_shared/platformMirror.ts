// _shared/platformMirror.ts: copy an Ops location (and its organisation) into the Platform DB.
//
// Moved out of provision-location (3 Dec 2026) so the website sign up (signup-provision) makes
// the same Platform rows, with the service role, as Back Office does. Same steps, same order:
//   1. read the Ops location and its organisation
//   2. find or create the Platform company (by id = Ops org id, then by slug, else create)
//   3. find or create the Platform location (keyed on ops_location_id)
// Idempotent: safe to call again. Returns { ok: true, ... } or { ok: false, status, error }.

export type MirrorResult =
  | { ok: true; companyId: string | null; platformLocationId: string; createdCompany: boolean; createdLocation: boolean }
  | { ok: false; status: number; error: string };

export async function mirrorLocationToPlatform(opsAdmin: any, platformAdmin: any, opsLocationId: string): Promise<MirrorResult> {
  const fail = (status: number, error: string): MirrorResult => ({ ok: false, status, error });
  // 1. Read the Ops location + its org
  const { data: opsLoc, error: locErr } = await opsAdmin
    .from('locations')
    .select('id, name, address, timezone, currency, org_id')
    .eq('id', opsLocationId)
    .maybeSingle();
  if (locErr) return fail(500, `Ops location read failed: ${locErr.message}`);
  if (!opsLoc) return fail(404, 'Ops location not found');
  if (!opsLoc.org_id) return fail(400, 'Ops location has no org_id');

  const { data: opsOrg } = await opsAdmin
    .from('organisations')
    .select('id, name, slug')
    .eq('id', opsLoc.org_id)
    .maybeSingle();
  const orgId = opsLoc.org_id;
  const orgName = opsOrg?.name || 'Company';
  const orgSlug = (opsOrg?.slug || orgName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

  // 2. Find-or-create the platform company.
  //    a. by id === ops org id (the intended model)
  //    b. by matching slug (legacy rows where ids diverged)
  //    c. create new (id = ops org id)
  let companyId: string | null = null;
  let createdCompany = false;

  const { data: byId } = await platformAdmin.from('companies').select('id').eq('id', orgId).maybeSingle();
  if (byId?.id) {
    companyId = byId.id;
  } else {
    const { data: bySlug } = await platformAdmin.from('companies').select('id').eq('slug', orgSlug).maybeSingle();
    if (bySlug?.id) {
      companyId = bySlug.id;
    } else {
      // Create. If the slug somehow collides (race), fall back to a suffixed slug.
      let insertSlug = orgSlug;
      let ins = await platformAdmin.from('companies')
        .insert({ id: orgId, name: orgName, slug: insertSlug, plan: 'free' })
        .select('id').maybeSingle();
      if (ins.error && /slug/.test(ins.error.message || '')) {
        insertSlug = `${orgSlug}-${orgId.slice(0, 8)}`;
        ins = await platformAdmin.from('companies')
          .insert({ id: orgId, name: orgName, slug: insertSlug, plan: 'free' })
          .select('id').maybeSingle();
      }
      if (ins.error || !ins.data) return fail(500, `Company create failed: ${ins.error?.message || 'unknown'}`);
      companyId = ins.data.id;
      createdCompany = true;
    }
  }

  // 3. Upsert the platform location (keyed on ops_location_id)
  let createdLocation = false;
  const { data: existingLoc } = await platformAdmin
    .from('locations')
    .select('id, company_id')
    .eq('ops_location_id', opsLocationId)
    .maybeSingle();

  let platformLocationId: string;
  if (existingLoc?.id) {
    platformLocationId = existingLoc.id;
    // Heal a null company_id if a prior partial provision left one
    if (!existingLoc.company_id && companyId) {
      await platformAdmin.from('locations').update({ company_id: companyId }).eq('id', existingLoc.id);
    }
  } else {
    const { data: newLoc, error: insErr } = await platformAdmin
      .from('locations')
      .insert({
        company_id: companyId,
        name: opsLoc.name || 'Location',
        address: opsLoc.address || null,
        timezone: opsLoc.timezone || 'Europe/London',
        // v5.5.327: carry the currency chosen at creation through to the platform
        // mirror (which the app reads for money formatting + Stripe). Only on
        // INSERT — once provisioned, Location Settings owns the platform value,
        // so a re-provision must not clobber an edited currency.
        currency: opsLoc.currency || 'GBP',
        ops_location_id: opsLocationId,
      })
      .select('id')
      .maybeSingle();
    if (insErr || !newLoc) return fail(500, `Platform location create failed: ${insErr?.message || 'unknown'}`);
    platformLocationId = newLoc.id;
    createdLocation = true;
  }

  return { ok: true, companyId, platformLocationId, createdCompany, createdLocation };
}
