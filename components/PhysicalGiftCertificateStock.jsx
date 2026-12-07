"use client";
import { useEffect, useRef, useState } from "react";
import GiftCertificatePurchaseForm from "./GiftCertificatePurchaseForm";
import { GIFT_CERTIFICATE_PAYMENT_BRANCHES } from "@/lib/giftCertificatePaymentQr";

const endpoint = "/api/admin/physical-gift-certificates";
export default function PhysicalGiftCertificateStock() {
  const [quantity, setQuantity] = useState(1);
  const [batches, setBatches] = useState([]);
  const [selected, setSelected] = useState(null);
  const [storeId, setStoreId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const request = useRef(null);
  const [purpose, setPurpose] = useState("sale");
  const [validUntil, setValidUntil] = useState("");
  const [identification, setIdentification] = useState("");
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState([]);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState("");
  const groupsById = new Map();
  for (const batch of batches) {
    const key = batch.stock_request_key || batch.id;
    if (!groupsById.has(key)) groupsById.set(key, { id: key, createdAt: batch.stock_created_at || batch.created_at, batches: [] });
    groupsById.get(key).batches.push(batch);
  }
  const stockGroups = [...groupsById.values()].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt) || a.id.localeCompare(b.id));
  for (const group of stockGroups) group.batches.sort((a, b) => (a.stock_sequence || 0) - (b.stock_sequence || 0) || a.id.localeCompare(b.id));
  async function downloadSelected() {
    if (downloading || !checked.length) return;
    setDownloading(true); setError("");
    try {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      const certificates = batches.flatMap(batch => batch.booking_gc_certificates).filter(gc => checked.includes(gc.id));
      for (const [index, gc] of certificates.entries()) {
        setDownloadProgress(`Preparing ${index + 1} of ${certificates.length} certificates…`);
        const response = await fetch(`/api/admin/booking-cancellation-gift-certificate?certificateId=${gc.id}&download=1`, { cache: "no-store" });
        if (!response.ok) throw new Error(`Unable to download ${gc.code}. Please retry.`);
        zip.file(`${gc.code}.png`, await response.blob());
      }
      const blob = await zip.generateAsync({ type: "blob", compression: "STORE" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a"); link.href = url; link.download = "JUJA-physical-GC-stock.zip";
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setMessage(`${certificates.length} certificate images downloaded in a ZIP file.`);
    } catch (err) { setError(err.message); }
    finally { setDownloading(false); setDownloadProgress(""); }
  }
  async function refresh() {
    try {
      const response = await fetch(endpoint, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setBatches(data.batches || []);
      setChecked(previous => previous.filter(id => (data.batches || []).some(batch => batch.booking_gc_certificates.some(gc => gc.id === id))));
    } catch (err) { setError(err.message); }
  }
  useEffect(() => { refresh(); }, []);
  async function generate() {
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    request.current ||= { action: "generate", request_key: crypto.randomUUID(), quantity, purpose, reason, identification, valid_until: validUntil };
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request.current) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setMessage(`${request.current.quantity} physical certificates generated. ${request.current.purpose === "complimentary" ? "Owner gifts are active until the selected expiration date. No payment or sale was recorded." : "They are inactive until sold."}`);
      request.current = null;
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <section className="space-y-4 rounded-xl border bg-white p-5">
    <h2 className="text-xl font-semibold">Physical gift certificate stock</h2>
    <p>Generate ₱100 certificates for printing. Sale stock stays inactive until payment is recorded; its selected expiration date does not change when sold. Owner gifts are active immediately until your chosen expiration date, with no sale or payment recorded. No email is sent.</p>
    <label className="block">Stock purpose<select disabled={busy || Boolean(request.current)} value={purpose} onChange={e => setPurpose(e.target.value)} className="ml-2 rounded border p-2"><option value="sale">For sale — inactive stock</option><option value="complimentary">Owner gift / complimentary — not for sale</option></select></label>
    {purpose === "complimentary" && <label className="block">Gift purpose / recipient<input maxLength={500} disabled={busy || Boolean(request.current)} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Owner gifts for Christmas guests" className="mt-1 block w-full rounded border p-2" /></label>}
    {<label className="block">Expiration date (required)<input type="date" required value={validUntil} disabled={busy || Boolean(request.current)} onChange={e => setValidUntil(e.target.value)} className="ml-2 rounded border p-2" /><span className="mt-1 block text-sm text-slate-600">Valid through the end of this date, Philippine time. Applies to every GC in this batch.</span></label>}
    {<label className="block">Batch identification (optional)<input maxLength={10} value={identification} disabled={busy || Boolean(request.current)} onChange={e => setIdentification(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ""))} placeholder="MOG" className="ml-2 w-36 rounded border p-2" /><span className="mt-1 block text-sm text-slate-600">Printed after every GC code in this batch. Up to 10 letters, numbers or hyphens; not part of the barcode.</span></label>}
    <div className="flex flex-wrap items-end gap-3"><label>Quantity (1–100)<input type="number" min="1" max="100" disabled={busy || Boolean(request.current)} value={quantity} onChange={e => setQuantity(Number(e.target.value))} className="ml-2 w-24 rounded border p-2" /></label><button type="button" disabled={busy || !Number.isInteger(quantity) || quantity < 1 || quantity > 100 || !validUntil || (purpose === "complimentary" && reason.trim().length < 3)} onClick={generate} className="rounded bg-green-800 px-4 py-2 text-white">{busy ? "Generating…" : request.current ? "Retry generation" : purpose === "complimentary" ? "Generate complimentary stock" : "Generate unsold stock"}</button><button type="button" onClick={refresh} className="rounded border px-4 py-2">Refresh stock</button></div>
    {error && <p role="alert" className="text-red-700">{error}</p>}{message && <p role="status">{message}</p>}
    <div className="flex flex-wrap items-center gap-3">
      <span>{checked.length} selected</span>
      <button type="button" disabled={downloading || !checked.length} onClick={downloadSelected} className="rounded bg-green-800 px-4 py-2 text-white disabled:opacity-40">{downloading ? "Preparing ZIP…" : "Download selected (ZIP)"}</button>
    </div>
    {downloadProgress && <p role="status">{downloadProgress}</p>}
    <div className="max-h-[70dvh] space-y-4 overflow-y-auto overscroll-contain pr-2 pb-2">{stockGroups.map(group => {
      const ids = group.batches.flatMap(batch => batch.booking_gc_certificates.map(gc => gc.id));
      const selectedCount = ids.filter(id => checked.includes(id)).length;
      return <section key={group.id} className="space-y-2 rounded-xl border p-3">
      <div className="rounded-lg bg-slate-50 p-3">
        <h3 className="font-semibold">Created {new Date(group.createdAt).toLocaleString("en-PH", { timeZone: "Asia/Manila" })} · {group.batches.reduce((count, batch) => count + batch.booking_gc_certificates.length, 0)} GCs{group.batches[0].gift_identification ? ` · ${group.batches[0].gift_identification}` : ""}</h3>
        <p className="break-all text-xs text-slate-500">Batch: {group.id}</p>
        <label className="mt-2 flex items-center gap-2"><input type="checkbox" aria-label={`Select all GCs in batch ${group.id}`} disabled={downloading || !ids.length} checked={ids.length > 0 && selectedCount === ids.length}
          ref={element => { if (element) element.indeterminate = selectedCount > 0 && selectedCount < ids.length; }}
          onChange={event => { const select = event.target.checked; setChecked(previous => select ? [...new Set([...previous, ...ids])] : previous.filter(id => !ids.includes(id))); }} />Select all in this batch <span className="text-sm text-slate-600">({selectedCount} of {ids.length} selected)</span></label>
      </div>
      {group.batches.map(batch => {
      const gift = batch.stock_purpose === "complimentary";
      return <div key={batch.id} className="space-y-2 rounded border p-3">
        {batch.booking_gc_certificates.map(gc => <div key={gc.id} className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2"><input type="checkbox" aria-label={`Select ${gc.code}`} disabled={downloading} checked={checked.includes(gc.id)} onChange={e => setChecked(previous => e.target.checked ? [...previous, gc.id] : previous.filter(id => id !== gc.id))} /><span className="font-mono">{gc.code}{batch.gift_identification ? ` ${batch.gift_identification}` : ""}</span></label>
          <span>₱100 · {gift ? `Owner gift / complimentary · ${gc.status === "redeemed" ? "Redeemed" : new Date(batch.expires_at) <= new Date() ? "Expired" : "Active"}` : "Unsold / inactive"}</span>
          <a className="text-green-800 underline" target="_blank" rel="noopener noreferrer" href={`/api/admin/booking-cancellation-gift-certificate?certificateId=${gc.id}&download=1`}>Download for printing</a>
        </div>)}
        {!gift && batch.gift_valid_until && <p className="text-sm text-slate-600">Valid until {batch.gift_valid_until} · Fixed at generation</p>}
        {gift ? <p className="text-sm text-slate-600">{batch.gift_reason} · Not for sale · Valid until {new Date(new Date(batch.expires_at).getTime() - 1).toLocaleDateString("en-PH", { timeZone: "Asia/Manila" })}</p> : <button type="button" disabled={busy} onClick={() => { setSelected(batch); setStoreId(""); }} className="rounded border px-3 py-2">Record paid sale</button>}
      </div>;
    })}</section>; })}</div>
    {selected && <div className="space-y-4 border-t pt-4"><h3 className="font-semibold">Sell {selected.booking_gc_certificates[0]?.code}</h3><label>Sale branch<select disabled={busy} value={storeId} onChange={e => setStoreId(e.target.value)} className="ml-2 rounded border p-2"><option value="">Select branch</option>{GIFT_CERTIFICATE_PAYMENT_BRANCHES.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>{storeId && <GiftCertificatePurchaseForm key={`${selected.id}:${storeId}`} source="pos" storeId={storeId} stockBatchId={selected.id} onBusyChange={setBusy} onCreated={() => { setSelected(null); setMessage("Paid sale recorded. The physical certificate is now active; no email was sent."); refresh(); }} />}</div>}
  </section>;
}
