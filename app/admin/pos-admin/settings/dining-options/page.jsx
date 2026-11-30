"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase/client";

import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

/* ----------------------------- tiny UI helpers ----------------------------- */

function IconGrip(props) {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor" {...props}>
      <path d="M7 4a1 1 0 110 2 1 1 0 010-2zm6 0a1 1 0 110 2 1 1 0 010-2zM7 9a1 1 0 110 2 1 1 0 010-2zm6 0a1 1 0 110 2 1 1 0 010-2zM7 14a1 1 0 110 2 1 1 0 010-2zm6 0a1 1 0 110 2 1 1 0 010-2z" />
    </svg>
  );
}

function Pill({ tone = "slate", children }) {
  const cls =
    tone === "green"
      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
      : tone === "red"
      ? "bg-red-50 text-red-700 border-red-200"
      : tone === "amber"
      ? "bg-amber-50 text-amber-800 border-amber-200"
      : "bg-slate-50 text-slate-700 border-slate-200";

  return <span className={`text-[11px] font-bold px-2 py-1 rounded-full border ${cls}`}>{children}</span>;
}

function Modal({ open, title, subtitle, children, onClose }) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[200] bg-black/40 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog" aria-modal="true" aria-label={title}
        className="w-full max-w-lg rounded-2xl bg-white shadow-xl border border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
          <div>
            <div className="font-bold text-slate-900">{title}</div>
            {subtitle ? <div className="text-sm text-slate-500 mt-1">{subtitle}</div> : null}
          </div>
          <button
            onClick={onClose}
            className="text-slate-500 hover:text-slate-800 text-sm font-bold"
          >
            ✕
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

/* ----------------------------- sortable row ----------------------------- */

function SortableRow({ row, busyId, onEdit, onDelete, onToggleActive }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: row.id, disabled: !!busyId });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const disabled = !!busyId;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={[
        "flex items-center justify-between gap-3 rounded-xl border px-3 py-3",
        isDragging ? "border-sky-300 bg-sky-50 shadow-md" : "border-slate-200 bg-white",
        !row.is_active ? "opacity-60" : "",
      ].join(" ")}
    >
      <div className="flex items-center gap-3 min-w-0">
        {/* drag handle */}
        <button
          type="button"
          className="touch-none p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 active:scale-95"
          title="Drag to reorder"
          {...attributes}
          {...listeners}
          aria-label={`Reorder ${row.name}`}
        >
          <IconGrip />
        </button>

        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="font-semibold text-slate-900 truncate">{row.name}</div>
            {row.is_active ? <Pill tone="green">ACTIVE</Pill> : <Pill>INACTIVE</Pill>}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            sort_order: <span className="font-mono">{row.sort_order ?? 0}</span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2">
        {/* active toggle */}
        <button
          type="button"
          disabled={disabled}
          onClick={() => onToggleActive(row)}
          className={[
            "px-3 py-2 rounded-lg text-xs font-bold border active:scale-95 transition",
            row.is_active
              ? "bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100"
              : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100",
            disabled ? "opacity-50 cursor-not-allowed" : "",
          ].join(" ")}
        >
          {row.is_active ? "Deactivate" : "Activate"}
        </button>

        {/* edit */}
        <button
          type="button"
          disabled={disabled}
          onClick={() => onEdit(row)}
          className={[
            "px-3 py-2 rounded-lg text-xs font-bold border border-slate-200 text-slate-700 hover:bg-slate-50 active:scale-95",
            disabled ? "opacity-50 cursor-not-allowed" : "",
          ].join(" ")}
        >
          Edit
        </button>

        {/* delete */}
        <button
          type="button"
          disabled={disabled}
          onClick={() => onDelete(row)}
          className={[
            "px-3 py-2 rounded-lg text-xs font-bold border border-red-200 text-red-700 bg-red-50 hover:bg-red-100 active:scale-95",
            disabled ? "opacity-50 cursor-not-allowed" : "",
          ].join(" ")}
        >
          Delete
        </button>
      </div>
    </div>
  );
}

/* --------------------------------- page --------------------------------- */

function getSavedStoreId() {
  if (typeof window === "undefined") return null;
  return (
    localStorage.getItem("pos_store_id") ||
    localStorage.getItem("admin_store_id") ||
    null
  );
}

export default function DiningOptionsPage() {
  const supabase = getSupabaseClient();

  const [rows, setRows] = useState([]);
  const [newName, setNewName] = useState("");

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);

  const [toast, setToast] = useState(null);

  const [editOpen, setEditOpen] = useState(false);
  const [editRow, setEditRow] = useState(null);
  const [editName, setEditName] = useState("");

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const showToast = (type, message) => {
    setToast({ type, message });

  };

  const existingNames = useMemo(() => {
    return new Set(rows.map((r) => String(r.name || "").trim().toLowerCase()));
  }, [rows]);

  const ids = useMemo(() => rows.map((r) => r.id), [rows]);

  const [userRole, setUserRole] = useState(null);
  const [stores, setStores] = useState([]);
  const [selectedStoreId, setSelectedStoreId] = useState(null);

  const isSuperAdmin = useMemo(
    () => String(userRole || "").toLowerCase() === "super_admin",
    [userRole]
  );

  // ================= INIT =================
  useEffect(() => {
    (async () => {
      setLoading(true);

      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user;

      if (!user) {
        setLoading(false);
        return;
      }

      const { data: profile } = await supabase
        .from("profiles")
        .select("role, store_id")
        .eq("id", user.id)
        .maybeSingle();

      const role = profile?.role || null;
      const assignedStoreId = profile?.store_id || null;
      setUserRole(role);

      if (String(role).toLowerCase() === "super_admin") {
        const { data: s } = await supabase
          .from("stores")
          .select("id, name")
          .order("name");

        const list = s || [];
        setStores(list);

        const saved = getSavedStoreId();
        const exists = saved && list.some((x) => x.id === saved);
        const initial = exists ? saved : (list[0]?.id || null);

        setSelectedStoreId(initial);

        if (initial) localStorage.setItem("pos_store_id", initial);

        setLoading(false);
        return;
      }

      const finalStoreId = assignedStoreId;

      setSelectedStoreId(finalStoreId);
      if (finalStoreId) localStorage.setItem("pos_store_id", finalStoreId);

      setLoading(false);
    })();
  }, [supabase]);

  const fetchRows = useCallback(async () => {
    if (!selectedStoreId) return;
    setLoading(true);
    const { data, error } = await supabase.from("pos_dining_options")
      .select("id, store_id, name, is_active, sort_order")
      .eq("store_id", selectedStoreId).order("sort_order").order("id");
    setRows(error ? [] : data || []);
    if (error) setToast({ type: "error", message: error.message });
    setLoading(false);
  }, [selectedStoreId, supabase]);

  useEffect(() => { fetchRows(); }, [fetchRows]);

  async function addRow() {
    const name = newName.trim();
    if (!name) return showToast("amber", "Name is required.");

    if (existingNames.has(name.toLowerCase())) {
      return showToast("amber", `"${name}" already exists.`);
    }

    setBusyId("ADD");

    try {
      const { diningOption } = await diningOptionRequest("POST", { name });
      setRows((current) => current.some((row) => row.id === diningOption.id) ? current : [...current, diningOption]);
      setNewName("");
      showToast("green", "Added.");
    } catch (error) {
      showToast("error", error.message || "Unable to add dining option.");
    } finally {
      setBusyId(null);
    }
  }

  function openEdit(r) {
    setToast(null);
    setEditRow(r);
    setEditName(r.name || "");
    setEditOpen(true);
  }

  async function diningOptionRequest(method, body) {
    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData?.session?.access_token;
    const response = await fetch("/api/admin/dining-options", {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ ...body, storeId: selectedStoreId }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Unable to update dining option.");
    return result;
  }

  async function saveEdit() {
    if (!editRow?.id) return;

    const name = editName.trim();
    if (!name) return showToast("amber", "Name is required.");

    const lower = name.toLowerCase();
    const dup = rows.some(
      (x) => x.id !== editRow.id && String(x.name || "").trim().toLowerCase() === lower
    );
    if (dup) return showToast("amber", `"${name}" already exists.`);

    setBusyId(editRow.id);
    try {
      const { diningOption: data } = await diningOptionRequest("PATCH", { id: editRow.id, name });
      if (!data || data.name !== name) {
        throw new Error("Payment type name was not saved. Refresh and try again.");
      }

      setRows((current) => current.map((row) => row.id === data.id ? data : row));
      setEditOpen(false);
      setEditRow(null);
      showToast("green", "Updated.");
    } catch (error) {
      console.error(error);
      showToast("error", error.message || "Unable to save dining option name.");
    } finally {
      setBusyId(null);
    }
  }

  async function toggleActive(r) {
    setBusyId(r.id);
    try {
      const nextActive = !r.is_active;
      const { diningOption: data } = await diningOptionRequest("PATCH", { id: r.id, is_active: nextActive });
      if (!data || data.is_active !== nextActive) {
        throw new Error("Payment type status was not saved. Refresh and try again.");
      }

      setRows((current) => current.map((row) => row.id === data.id ? data : row));
      showToast("green", data.is_active ? "Activated." : "Deactivated.");
    } catch (error) {
      console.error(error);
      showToast("error", error.message || "Unable to update dining option status.");
    } finally {
      setBusyId(null);
    }
  }

  async function deleteRow(r) {
    const ok = confirm(`Delete "${r.name}"? This cannot be undone.`);
    if (!ok) return;

    setBusyId(r.id);

    try {
      await diningOptionRequest("DELETE", { id: r.id });
      setRows((current) => current.filter((row) => row.id !== r.id));
      showToast("green", "Deleted.");
    } catch (error) {
      showToast("error", error.message || "Unable to delete dining option.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDragEnd(event) {
    const { active, over } = event;
    if (busyId || !over || active.id === over.id) return;

    const oldIndex = rows.findIndex((x) => x.id === active.id);
    const newIndex = rows.findIndex((x) => x.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;

    const nextRows = arrayMove([...rows], oldIndex, newIndex).map((r, idx) => ({
      ...r,
      sort_order: idx,
    }));

    // update UI immediately
    setRows(nextRows);

    setBusyId("SORT");
    try {
      await diningOptionRequest("PUT", { ids: nextRows.map((row) => row.id) });
      showToast("green", "Order saved.");
    } catch (error) {
      showToast("error", error.message || "Unable to save dining option order.");
      await fetchRows();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="p-6 space-y-4">
      {/* header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="font-bold text-xl text-slate-900">Dining Options</h1>
          <p className="text-sm text-slate-500">
            Drag to sort dining options for this store.
          </p>
        </div>

        {isSuperAdmin && <label className="text-sm text-slate-700">
          Store
          <select value={selectedStoreId || ""} disabled={loading || !!busyId || editOpen}
            className="ml-2 rounded-xl border border-slate-200 bg-white px-3 py-2"
            onChange={(event) => {
              setLoading(true);
              setSelectedStoreId(event.target.value);
              localStorage.setItem("pos_store_id", event.target.value);
            }}>
            {stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
          </select>
        </label>}
        <button
          disabled={loading || !!busyId || !selectedStoreId}
          onClick={fetchRows}
          className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50 active:scale-95"
          type="button"
        >
          Refresh
        </button>
      </div>

      {/* add bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row gap-3 sm:items-center">
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="Add dining option (e.g., DINE-IN, TAKEOUT, TABLE 1)"
          className="w-full px-3 py-3 rounded-xl border border-slate-200 outline-none focus:border-sky-300"
        />
        <button
          onClick={addRow}
          disabled={loading || !!busyId || !selectedStoreId || !newName.trim()}
          className="px-4 py-3 rounded-xl bg-slate-400/78 text-white text-sm font-bold disabled:opacity-50 active:scale-95"
          type="button"
        >
          {busyId === "ADD" ? "Adding…" : "Add"}
        </button>
      </div>

      {/* toast */}
      {toast && (
        <div
          className={[
            "rounded-xl px-4 py-3 text-sm font-semibold border",
            toast.type === "green"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : toast.type === "error"
              ? "bg-red-50 border-red-200 text-red-800"
              : "bg-amber-50 border-amber-200 text-amber-800",
          ].join(" ")}
        >
          {toast.message}
        </div>
      )}

      {/* list */}
      {loading ? (
        <div className="text-sm text-slate-500">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-sm text-slate-500">No dining options yet.</div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <div className="space-y-2">
              {rows.map((r) => (
                <SortableRow
                  key={r.id}
                  row={r}
                  busyId={busyId}
                  onEdit={openEdit}
                  onDelete={deleteRow}
                  onToggleActive={toggleActive}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}

      {/* edit modal */}
      <Modal
        open={editOpen}
        title="Edit Dining Option"
        subtitle={editRow?.name ? `Editing: ${editRow.name}` : ""}
        onClose={() => {
          if (busyId) return;
          setEditOpen(false);
          setEditRow(null);
        }}
      >
        <div className="space-y-3">
          <label className="text-xs font-bold text-slate-600 uppercase tracking-wider">
            Name
          </label>
          <input
            value={editName}
            maxLength={100}
            onChange={(e) => setEditName(e.target.value)}
            className="w-full px-3 py-3 rounded-xl border border-slate-200 outline-none focus:border-sky-300"
          />
          {toast && toast.type !== "green" && <p role="alert" className="text-sm text-red-700">{toast.message}</p>}
          <div className="flex gap-2 justify-end pt-2">
            <button
              onClick={() => {
                setEditOpen(false);
                setEditRow(null);
              }}
              disabled={!!busyId}
              className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-bold text-slate-700 hover:bg-slate-50 active:scale-95"
              type="button"
            >
              Cancel
            </button>
            <button
              onClick={saveEdit}
              disabled={busyId === editRow?.id}
              className="px-4 py-2 rounded-xl bg-slate-600 text-white text-sm font-bold disabled:opacity-50 active:scale-95"
              type="button"
            >
              {busyId === editRow?.id ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
