import { requireAdminApi } from "@/lib/server/admin-api";

const fields = "id, store_id, name, is_active, sort_order";
const validId = (value) => typeof value === "string" && /^[\w-]{1,100}$/.test(value);
const fail = (error, status = 400) => Response.json({ error }, { status });

async function mutate(request) {
  try {
    const { admin, user, response } = await requireAdminApi();
    if (response) return response;
    const body = await request.json().catch(() => null);
    if (!validId(body?.storeId)) return fail("Select a store.");
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("role, store_id").eq("id", user.id).single();
    if (profileError) throw profileError;
    const role = String(profile.role).toLowerCase();
    if (role !== "super_admin" && (role !== "admin" || profile.store_id !== body.storeId)) {
      return fail("You can only manage dining options for your assigned store.", 403);
    }

    const { storeId, id, ids } = body;
    const table = () => admin.from("pos_dining_options");
    if (request.method === "PUT") {
      if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || !ids.every(validId)) return fail("Invalid dining option order.");
      const { error } = await admin.rpc("reorder_pos_dining_options", { p_store_id: storeId, p_ids: ids });
      if (error) throw error;
      return Response.json({ saved: true });
    }

    const adding = request.method === "POST";
    if (!adding && !validId(id)) return fail("Select a dining option.");
    if (request.method === "DELETE") {
      const { data, error } = await table().delete().eq("store_id", storeId).eq("id", id).select("id").maybeSingle();
      if (error) throw error;
      return data ? Response.json({ deleted: data.id }) : fail("Dining option no longer exists in this store.", 404);
    }

    const patch = {};
    if (adding || Object.hasOwn(body, "name")) {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name || name.length > 100) return fail("Enter a name of up to 100 characters.");
      const { data: rows, error } = await table().select("id, name, sort_order").eq("store_id", storeId);
      if (error) throw error;
      if (rows.some((row) => row.id !== id && row.name.trim().toLowerCase() === name.toLowerCase())) return fail("That name already exists in this store.", 409);
      patch.name = name;
      if (adding) Object.assign(patch, { store_id: storeId, is_active: true, sort_order: Math.max(-1, ...rows.map((row) => row.sort_order ?? 0)) + 1 });
    } else if (typeof body.is_active === "boolean") patch.is_active = body.is_active;
    else return fail("Provide an updated name or status.");

    const query = adding ? table().insert(patch) : table().update(patch).eq("store_id", storeId).eq("id", id);
    const { data, error } = await query.select(fields).maybeSingle();
    if (error) throw error;
    return data ? Response.json({ diningOption: data }) : fail("Dining option was not saved. Refresh and retry.", 409);
  } catch (error) {
    return fail(error.message || "Unable to save dining options.", ["22023", "23505"].includes(error.code) ? 409 : 500);
  }
}

export { mutate as POST, mutate as PATCH, mutate as DELETE, mutate as PUT };
