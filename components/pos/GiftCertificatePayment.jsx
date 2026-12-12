"use client";

import { useEffect, useRef, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase/client";
import GiftCertificateScanner from "./GiftCertificateScanner";

export default function GiftCertificatePayment({ certificates, onChange, total, storeId, disabled, onChecking, customerCheckout = false }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [matches, setMatches] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const numericInput = !customerCheckout && /^\d+$/.test(code.trim());
  const lookupDigits = numericInput ? code.trim() : "";
  const checkingRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    let cancelled = false;
    setMatches([]); setSearchError(""); setSearching(false);
    if (lookupDigits.length < 4 || lookupDigits.length > 18 || disabled || checking || scanning) return;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const { data, error: lookupError } = await getSupabaseClient().rpc("search_pos_gift_certificates", { p_digits: lookupDigits, p_store_id: storeId });
        if (cancelled) return;
        if (lookupError) throw lookupError;
        setMatches(data || []);
      } catch (err) { if (!cancelled) setSearchError(err.message || "Unable to search certificates."); }
      finally { if (!cancelled) setSearching(false); }
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [lookupDigits, storeId, disabled, checking, scanning]);

  async function add(scannedCode) {
    if (disabled || checkingRef.current) return;
    const normalized = (scannedCode ?? code).trim().toUpperCase();
    if (!customerCheckout && /^\d+$/.test(normalized)) return setError("Select a matching certificate below to apply it.");
    const codes = customerCheckout ? [normalized] : normalized.split(/[\s,;]+/).filter(Boolean);
    setError("");
    if (!normalized) return setError("Enter or scan a certificate code.");
    if (new Set(codes).size !== codes.length || codes.some(value => certificates.some(gc => gc.code === value))) return setError("A code is duplicated or already applied. Remove the duplicate and try again.");
    if (certificates.length + codes.length > 100) return setError("A transaction can redeem up to 100 certificates.");
    if (customerCheckout ? (certificates.length + codes.length) * 100 > Number(total) : certificates.length + codes.length > Math.ceil(Number(total) / 100)) return setError("No additional certificate can be applied to this bill.");
    checkingRef.current = true;
    setChecking(true);
    onChecking(true);
    try {
      const additions = [];
      for (const value of codes) {
        const { data, error: validationError } = await getSupabaseClient().rpc(customerCheckout ? "validate_customer_gc" : "validate_pos_booking_gc", customerCheckout ? { p_code: value } : { p_code: value, p_store_id: storeId });
        if (!mounted.current) return;
        if (validationError) throw new Error(`${value}: ${validationError.message}. No new codes were added.`);
        additions.push(data);
      }
      onChange([...certificates, ...additions]);
      setCode("");
    } catch (err) { if (mounted.current) setError(err.message || "Unable to validate the certificate. Check your connection."); }
    finally { checkingRef.current = false; if (mounted.current) { setChecking(false); onChecking(false); } }
  }

  return (
    <div className="rounded-xl border border-green-200 bg-green-50 p-3">
      <h3 className="text-sm font-bold text-green-900">Redeem e-GCs ({certificates.length} applied)</h3>
      {!customerCheckout && <p className="mt-1 text-sm text-green-800">Add multiple certificates to this sale. Type at least 4 digits to find a GC, paste full codes separated by a new line, space or comma, or scan each certificate.</p>}
      <p className="mt-1 text-xs text-green-800">₱100 per approved code. Internet required. {customerCheckout ? "Codes are applied when you place the order." : "Codes are used when the sale is saved."}</p>
      <div className="mt-2 flex gap-2">
        {customerCheckout ? <input aria-label="e-GC code" value={code} disabled={disabled || checking || scanning} autoComplete="off"
          onChange={(event) => setCode(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }}
          placeholder="Enter or scan JUJA-GC code" className="min-w-0 flex-1 rounded-lg border bg-white p-2 text-xs" /> :
        <textarea aria-label="e-GC codes" rows={3} value={code} disabled={disabled || checking || scanning} autoComplete="off"
          onChange={event => setCode(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void add(); } }}
          placeholder="Type 4+ digits or paste full JUJA-GC codes" className="min-w-0 flex-1 rounded-lg border bg-white p-2 text-sm" />}
        <button type="button" onClick={() => add()} disabled={disabled || checking || scanning || numericInput} className="rounded-lg bg-green-800 px-3 text-xs font-bold text-white disabled:opacity-40">{checking ? "Checking…" : customerCheckout ? "Apply" : "Apply codes"}</button>
      </div>
      {numericInput && !checking && !scanning && <div className="mt-2 space-y-2">
        {lookupDigits.length < 4 ? <p className="text-sm">Type at least 4 digits to search.</p> : lookupDigits.length > 18 ? <p className="text-sm text-red-700">Enter no more than 18 digits.</p> : <>
          {searching && <p role="status" className="text-sm">Finding active GCs…</p>}
          {searchError && <p role="alert" className="text-sm text-red-700">{searchError}</p>}
          {!searching && !searchError && matches.length === 0 && <p role="status" className="text-sm">No active, unexpired GCs match these digits.</p>}
          <ul className="max-h-64 space-y-1 overflow-y-auto" aria-label="Matching active gift certificates">{matches.map(gc => {
            const applied = certificates.some(item => item.code === gc.code);
            return <li key={gc.code}><button type="button" disabled={disabled || checking || searching || applied} onClick={() => { setError(""); void add(gc.code); }} className="w-full rounded-lg border bg-white p-3 text-left text-sm disabled:opacity-40">
              <span className="block break-all font-semibold">{gc.code}{gc.gift_identification ? ` ${gc.gift_identification}` : ""}</span>
              <span>₱{gc.amount} · {applied ? "Already applied" : "Select to apply"}</span>
            </button></li>;
          })}</ul>
          {matches.length === 20 && <p className="text-xs">Showing up to 20 matches. Type more digits to narrow the results.</p>}
        </>}
      </div>}
      {!scanning && <button type="button" disabled={disabled || checking} onClick={() => { setError(""); setScanning(true); onChecking(true); }} className="mt-2 w-full rounded-lg border border-green-600 bg-white p-2 text-xs font-semibold disabled:opacity-40">{certificates.length ? "Scan another e-GC" : "Scan e-GC with camera"}</button>}
      {scanning && <GiftCertificateScanner onClose={() => { setScanning(false); onChecking(false); }} onResult={value => {
        setScanning(false); onChecking(false); setCode(value); void add(value);
      }} />}
      {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
      {certificates.map((gc) => <div key={gc.code} className="mt-2 flex items-center justify-between gap-2 text-xs">
        <span className="break-all">{gc.code} · ₱100</span>
        {gc.locked ? <span>Applied online</span> : <button type="button" disabled={disabled || checking || scanning} onClick={() => onChange(certificates.filter((item) => item.code !== gc.code))} className="font-bold underline">Remove</button>}
      </div>)}
      {certificates.length > 0 && <p className="mt-2 text-sm font-bold">e-GC payment: ₱{Math.min(certificates.length * 100, Number(total)).toFixed(2)} · Remaining: ₱{Math.max(0, Number(total) - certificates.length * 100).toFixed(2)}</p>}
    </div>
  );
}
