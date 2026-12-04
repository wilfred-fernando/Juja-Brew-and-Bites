import { isMenuVisibleOn } from "@/lib/menuVisibility";
import { createClient } from "@supabase/supabase-js";
import { isPromoCategoryName, isPromoMenuItem } from "@/lib/menuPromos";
import { headers } from "next/headers";

function supabaseConfig() {
  return {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
}

function getPublicClient(accessToken = "") {
  const { url, anonKey } = supabaseConfig();
  if (!url || !anonKey) throw new Error("Supabase environment is not configured.");
  return createClient(url, anonKey, {
    global: accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : undefined,
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

function getAdminClient() {
  const { url, serviceRoleKey } = supabaseConfig();
  if (!url || !serviceRoleKey) return null;
  return createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

async function getRequesterAccessToken() {
  const headerStore = await headers();
  return String(headerStore.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
}

async function getRequesterRole(accessToken) {
  if (!accessToken) return "";

  const supabase = getPublicClient(accessToken);
  const { data: userData, error: userError } = await supabase.auth.getUser(accessToken);
  if (userError || !userData?.user?.id) return "";

  const profileClient = getAdminClient() || supabase;
  const { data: profile } = await profileClient
    .from("profiles")
    .select("role")
    .eq("id", userData.user.id)
    .maybeSingle();

  return String(profile?.role || "").toLowerCase();
}

async function loadMenuData(mode, { includeTestStores = false, accessToken = "" } = {}) {
  const isQuotation = mode === "quotation";
  const supabase = includeTestStores || isQuotation
    ? (getAdminClient() || getPublicClient(accessToken))
    : getPublicClient();
  const isCustomer = mode === "customer";

  const itemQuery = supabase
    .from("menu_items")
    .select("*")
    .order("name");

  let categoryQuery = supabase
    .from("menu_categories")
    .select("*")
    .order("name", { ascending: true });
  if (!isQuotation) categoryQuery = categoryQuery.eq("is_active", true);
  const promises = isCustomer || isQuotation
    ? [
        itemQuery,
        categoryQuery,
        supabase
          .from("stores")
          .select("id, name, is_active, is_test, customer_ordering_status, customer_ordering_status_updated_at")
          .eq("is_active", true)
          .order("name"),
        isCustomer ? supabase.from("menu_item_store_availability").select("item_id, store_id, is_available") : null,
        isCustomer ? supabase.from("menu_item_store_stock").select("item_id, store_id, is_available") : null,
        isCustomer ? supabase.from("menu_category_store_availability").select("category_id, store_id, is_available") : null,
        supabase.from("option_group_store_availability").select("store_id, group_key, group_name, is_available"),
        supabase.from("option_selection_store_availability").select("store_id, group_key, option_key, group_name, option_name, is_available"),
      ]
    : [itemQuery, categoryQuery];

  const [itemRes, catRes, storeRes, availabilityRes, stockRes, categoryAvailabilityRes, optionGroupAvailabilityRes, optionSelectionAvailabilityRes] = await Promise.all(promises);
  const errors = [itemRes.error, catRes.error, storeRes?.error, availabilityRes?.error, stockRes?.error, categoryAvailabilityRes?.error, optionGroupAvailabilityRes?.error, optionSelectionAvailabilityRes?.error].filter(Boolean);
  if (errors.length) throw errors[0];

  const items = isQuotation ? (itemRes.data || []) : (itemRes.data || [])
    .filter((item) => isMenuVisibleOn(item, mode) && (isCustomer || !isPromoMenuItem(item)));
  const categories = isQuotation ? (catRes.data || []) : (catRes.data || [])
    .filter((category) => isMenuVisibleOn(category, mode) && (isCustomer || !isPromoCategoryName(category.name)));

  return {
    items,
    categories,
    stores: includeTestStores ? storeRes?.data || [] : (storeRes?.data || []).filter((store) => store.is_test !== true),
    itemStoreAvailability: availabilityRes?.data || [],
    itemStoreStock: stockRes?.data || [],
    categoryStoreAvailability: categoryAvailabilityRes?.data || [],
    optionGroupStoreAvailability: optionGroupAvailabilityRes?.data || [],
    optionSelectionStoreAvailability: optionSelectionAvailabilityRes?.data || [],
    generatedAt: new Date().toISOString(),
  };
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const requestedMode = searchParams.get("mode");
    const mode = requestedMode === "customer" || requestedMode === "quotation" ? requestedMode : "public";
    const accessToken = await getRequesterAccessToken();
    const role = mode === "public" ? "" : await getRequesterRole(accessToken);
    if (mode === "quotation" && !["admin", "super_admin"].includes(role.replace(/-/g, "_"))) {
      return Response.json({ error: "Admin access required." }, {
        status: accessToken ? 403 : 401,
        headers: { "Cache-Control": "no-store" },
      });
    }
    const includeTestStores = mode === "customer" && role === "super_admin";
    const data = await loadMenuData(mode, { includeTestStores, accessToken });

    return Response.json(data, {
      headers: {
        "Cache-Control": "no-store, max-age=0",
        "CDN-Cache-Control": "no-store",
        "Vercel-CDN-Cache-Control": "no-store",
        "X-Juja-Cache": "menu-data",
        "X-Juja-Test-Stores": includeTestStores ? "included" : "hidden",
      },
    });
  } catch (error) {
    return Response.json(
      { error: error?.message || "Unable to load menu data." },
      { status: 500 }
    );
  }
}
