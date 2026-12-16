"use client";
import dynamic from "next/dynamic";
import { excludesFunctionRoomLoyalty } from "@/lib/bookings/loyaltyEligibility.mjs";
import { reservationBookingName, reservationReceiptItems, reservationReceiptNet } from "@/lib/bookings/receiptDisplay.mjs";
import { bookingDisplayLabel, bookingReceiptLabel } from "@/lib/bookings/posBookingDisplay.mjs";
import { bookingsForSavedTicket, savedTicketBookingLocked } from "@/lib/bookings/resumedBooking.mjs";
import ChargedDiningOptionDialog from "@/components/pos/ChargedDiningOptionDialog";
import { isMenuItemAvailableAtBranch, saveBranchMenuStock, updateCatalogBranchStock, withBranchMenuAvailability, updateCatalogOptionAvailability } from "@/lib/menuAvailability.mjs";
import AvailabilityToggle from "@/components/AvailabilityToggle";
import PrinterSetupCard from "@/components/pos/PrinterSetupCard";
import { getCupLabelSize, resizeLabelCanvas, printerMediaKey } from "@/lib/printerLabelSize.mjs";
import AvailabilityCategoryNav from "@/components/pos/AvailabilityCategoryNav";
import { receiptPointsEarned } from "@/lib/loyalty/receiptPoints.mjs";
import { initialItemSelections } from "@/lib/posItemSelections.mjs";
import BookingReminders from "@/components/pos/BookingReminders";
import { priceForMenuChannel } from "@/lib/deliveryPricing";
import { shiftReportDay } from "@/lib/businessDay";
import { shouldAutoPrintCupLabels, cupLabelJobs } from "@/lib/posCupLabelDelivery";
import { createIncomingRingtone } from "@/lib/posIncomingRingtone";
import { isOptionGroupVisibleOn } from "@/lib/menuVisibility";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { findBeneficiaryDuplicates } from "@/lib/beneficiaryDuplicates";
import { getSupabaseClient } from "@/lib/supabase/client";
import { createCoalescedRefresh } from "@/lib/coalescedRefresh";
import { getStableSession, maintainPortalSession } from "@/lib/supabase/session";
import { formatDate, formatDateTime } from "@/lib/dateFormat";
import { deductInventoryForOrder, normalizeUnit, restoreInventoryForOrder } from "@/lib/inventory";
import { markKdsTicketStatus, upsertKdsTicket, webDiningOptionLabel } from "@/lib/kds";
import { queueKdsAdditions, retryKdsAdditions } from "@/lib/kdsOutbox";
import { applyAnnualPointResetToMember, resetMemberPointsIfExpired } from "@/lib/loyalty/annualReset";
import { isWelcomeVoucher, WELCOME_VOUCHER_REWARD_TEXT } from "@/lib/loyalty/welcomeVoucher";
import { welcomeVoucherDiscount, welcomeVoucherSelectionError, welcomeVoucherSettlementError, welcomeVoucherPaidPartnerExclusions } from "@/lib/posWelcomeVoucher";
import { createCupLabelCanvas } from "@/lib/cupLabelCanvas.mjs";
import { fetchPosPrinterRouting } from "@/lib/posPrinterRouting.mjs";
import { savePosPrinterProfile } from "@/lib/posPrinterProfiles.mjs";
import { loyaltyEligibleLineTotal } from "@/lib/menuPromos";
import { ensureNativeNotificationPermission, isNativeApp, showNativeNotification } from "@/lib/nativeNotifications";
import {
  enqueueOutbox,
  getLocalSnapshot,
  initializeLocalData,
  listPendingOutbox,
  markOutboxFailed,
  markOutboxSynced,
  migrateLegacyLocalStorage,
  setLocalSnapshot,
} from "@/lib/localData";
import { isMenuVisibleOn } from "@/lib/menuVisibility";
import TicketPanel from "@/components/pos/TicketPanel";
import GiftCertificatePurchaseForm from "@/components/GiftCertificatePurchaseForm";
import BookingReservationSelector from "@/components/pos/BookingReservationSelector";
import { withVipBookingOption, reservationPayment, reservationCollectionSummary, reservationQrphCollected, bookingPaymentMethod } from "@/lib/bookings/reservationPayment.mjs";
import GiftCertificatePaymentDialog from "@/components/pos/GiftCertificatePaymentDialog";
import { gcPaymentBreakdown } from "@/lib/posGiftCertificates";
import OfflineSyncNotice from "@/components/pos/OfflineSyncNotice";
import { addPosCartLine } from "@/lib/posCart";
import { deliverOrderSlips, withCustomerOrderSlip, enabledOrderSlipJobs } from "@/lib/orderSlipDelivery";
import { mergeReceiptCache, preferredReceiptNumber } from "@/lib/posReceiptCache";
import { loyaltySearchFilter, normalizeLoyaltySearch } from "@/lib/posLoyaltySearch";
import { ensurePosBeneficiarySession } from "@/lib/posBeneficiarySession";
import { receiptLineMetadata } from "@/lib/reports/receiptDetails";
import { buildShiftDiscountBreakdown } from "@/lib/posDiscountBreakdown";
import {
  isPosDiscountRuleCurrentlyActive,
  isRegularDrinkSelection,
  isWholeOrderDiscountRule,
  posDiscountRuleAppliesToItem,
} from "@/lib/posDiscountRules";
import {
  normalizeStoreOrderingStatus,
  STORE_ORDERING_STATUS_OPTIONS,
} from "@/lib/storeOrderingStatus";
import {
  beneficiaryMatchesRule,
  beneficiaryResidencyLabel,
  beneficiaryTypeLabel,
  requiredBeneficiaryTypeForRule,
} from "@/lib/posDiscountBeneficiaries";
import ManualBookingModal from "@/components/pos/ManualBookingModal";
import BookingCalendarModal from "@/components/pos/BookingCalendarModal";
import PosApkUpdatePrompt from "@/components/PosApkUpdatePrompt";
import ApkDownloadBanner from "@/components/ApkDownloadBanner";
import { Barcode, Bluetooth, CalendarDays, DollarSign, MapPin, MessageSquare, Phone, Printer, RefreshCw, RotateCcw, Save, Search, ShoppingBasket, Star, Trash2 } from "lucide-react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { BleClient, ScanMode } from "@capacitor-community/bluetooth-le";

// Initialize Supabase Client instance cleanly at layout bundle level
const PosInventoryManager = dynamic(() => import("@/components/finance/FinanceInventoryManager"), {
  loading: () => <p className="p-6 text-center text-sm text-slate-500">Loading inventory…</p>,
});

const supabaseGlobalInstance = getSupabaseClient();

const POS_ALLOWED_ROLES = new Set(["cashier", "admin", "super_admin"]);
const POS_TEST_STORE_CODE = "TST";

const DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID = "000018f0-0000-1000-8000-00805f9b34fb";
const DEFAULT_BLUETOOTH_PRINTER_CHARACTERISTIC_UUID = "00002af1-0000-1000-8000-00805f9b34fb";
const NIIMBOT_BLE_SERVICE_UUID = "e7810a71-73ae-499d-8c15-faa9aef0c3f2";
const NIIMBOT_BLE_CHARACTERISTIC_UUID = "bef8d6c9-9c21-4c9e-b632-bd58c1009f9f";
const CLABEL_CT221B_SERVICE_UUID = "0000ff00-0000-1000-8000-00805f9b34fb";
const CLABEL_CT221B_CHARACTERISTIC_UUID = "0000ff02-0000-1000-8000-00805f9b34fb";
const BLE_PRINTER_SERVICE_UUID_CANDIDATES = [
  CLABEL_CT221B_SERVICE_UUID,
  DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID,
  "0000ae30-0000-1000-8000-00805f9b34fb",
  "0000ff00-0000-1000-8000-00805f9b34fb",
  "0000ffe0-0000-1000-8000-00805f9b34fb",
  "0000fff0-0000-1000-8000-00805f9b34fb",
  "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
  "49535343-fe7d-4ae5-8fa9-9fafd205e455",
  NIIMBOT_BLE_SERVICE_UUID,
];
const BLE_PRINTER_CHARACTERISTIC_UUID_CANDIDATES = [
  CLABEL_CT221B_CHARACTERISTIC_UUID,
  DEFAULT_BLUETOOTH_PRINTER_CHARACTERISTIC_UUID,
  "0000ae01-0000-1000-8000-00805f9b34fb",
  "0000ae02-0000-1000-8000-00805f9b34fb",
  "0000ff01-0000-1000-8000-00805f9b34fb",
  "0000ff02-0000-1000-8000-00805f9b34fb",
  "0000ffe1-0000-1000-8000-00805f9b34fb",
  "0000fff1-0000-1000-8000-00805f9b34fb",
  "0000fff2-0000-1000-8000-00805f9b34fb",
  "6e400002-b5a3-f393-e0a9-e50e24dcca9e",
  "49535343-8841-43f4-a8d4-ecbe34729bb3",
  NIIMBOT_BLE_CHARACTERISTIC_UUID,
];
const CLABEL_CT221B_MODEL_NAME = "Clabel CT221B label printer";
const CLABEL_CT221B_BLUETOOTH_NAME_PREFIX = "CT221B-";
const ClassicBluetoothPrinter = registerPlugin("ClassicBluetoothPrinter");
const NIIMBOT_B1_PRO_MODEL = {
  label: "Niimbot B1 Pro",
  id: 4097,
  dpi: 300,
  protocol: "v4",
  task: "v4",
  density: 3,
  label_type: 1,
  speed: 1,
  name_prefixes: ["B1"],
};
const NIIMBOT_50X40_LABEL_SIZE = {
  label: "50 x 40 mm",
  code: "T50*40",
  w_mm: 50,
  h_mm: 40,
  w_px: 591,
  h_px: 472,
  margin: 10,
  dpi: 300,
};
const CT221B_53X40_LABEL_SIZE = {
  w_mm: 53,
  h_mm: 40,
  w_dots: 424,
  h_dots: 320,
  left_margin_dots: 0,
  right_margin_dots: 24,
};
const THERMAL_PAPER_WIDTH_MM = 50;
const RECEIPT_COLUMNS = 32;
const RECEIPT_LOGO_URL = "https://images.jujabrewandbites.com/SIGNAGE%20light%20with%20korean%20letters%203.png";
// Realtime subscriptions are the primary update path; polling only recovers missed events.
const POS_AUTO_REFRESH_MS = 300000;
const POS_WEB_ORDER_FALLBACK_MS = 300000;
const POS_CATALOG_REFRESH_MS = 300000;
const POS_CATALOG_FULL_RECONCILE_MS = 7 * 24 * 60 * 60 * 1000;
const bluetoothPrinterDeviceCache = new Map();
const bluetoothPrinterCharacteristicCache = new Map();
const nativeBluetoothPrinterDeviceCache = new Map();
let nativeBluetoothReadyPromise = null;
const PRINTER_ROLE_LABELS = {
  receipt: "Bar",
  order_slip: "Kitchen",
  cup_label: "Cup Labels",
};
const PRINTER_ROLE_DEFAULT_WIDTH = {
  receipt: THERMAL_PAPER_WIDTH_MM,
  order_slip: 58,
  cup_label: 53,
};
const PRINTER_ROLE_HINTS = {
  receipt: "Receipt printer for bills and final receipts.",
  order_slip: "Kitchen order slip printer.",
  cup_label: "53mm x 40mm drink label printer. Select Niimbot B1 Pro for Niimbot labels, or Clabel CT221B for TSPL-style gap labels.",
};
const PRINTER_ROLE_STATUS = {
  receipt: "Final receipts",
  order_slip: "Kitchen tickets",
  cup_label: "53x40 labels",
};
const POS_OFFLINE_CACHE_KEY = "juja_pos_cached_payload_v1";
const POS_OFFLINE_CHARGE_QUEUE_KEY = "juja_pos_offline_charge_queue_v1";
const optionGroupKey = (value) => String(value || "").trim().toLowerCase();
const optionSelectionKey = (value) => String(value || "").trim().toLowerCase();

function inferPrinterModel(role, source = {}) {
  const marker = `${source?.model || ""} ${source?.ble_device_name || ""} ${source?.name || ""}`.toLowerCase();
  if (role === "cup_label") {
    if (marker.includes("clabel") || marker.includes("ct221b") || marker.includes("ct-221b")) return CLABEL_CT221B_MODEL_NAME;
    if (marker.includes("niimbot") || marker.includes("b1 pro") || marker.includes("b1")) return "Niimbot B1 Pro label printer";
    return source?.model || "Niimbot B1 Pro label printer";
  }
  return source?.model || "Other model";
}

function createPrinterProfile(role, source = {}) {
  source = source || {};
  const isCupLabel = role === "cup_label";
  const model = inferPrinterModel(role, source);
  const modelMarker = String(model || "").toLowerCase();
  const isClabelCt221b = isCupLabel && (modelMarker.includes("clabel") || modelMarker.includes("ct221b"));
  const defaultServiceUuid = isClabelCt221b
    ? CLABEL_CT221B_SERVICE_UUID
    : isCupLabel
      ? NIIMBOT_BLE_SERVICE_UUID
      : DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID;
  const defaultCharacteristicUuid = isClabelCt221b
    ? CLABEL_CT221B_CHARACTERISTIC_UUID
    : isCupLabel
      ? NIIMBOT_BLE_CHARACTERISTIC_UUID
      : DEFAULT_BLUETOOTH_PRINTER_CHARACTERISTIC_UUID;
  const savedServiceUuid = normalizeBluetoothUuid(source?.ble_service_uuid);
  const savedCharacteristicUuid = normalizeBluetoothUuid(source?.ble_characteristic_uuid);
  const savedNiimbotPair =
    savedServiceUuid === NIIMBOT_BLE_SERVICE_UUID &&
    savedCharacteristicUuid === NIIMBOT_BLE_CHARACTERISTIC_UUID;

  return {
    id: source?.id || null,
    enabled: Boolean(source?.id || source?.is_active),
    name: source?.ble_device_name || source?.name || (isCupLabel ? "NIIMBOT B1 Pro" : `${PRINTER_ROLE_LABELS[role] || "POS"} Printer`),
    model,
    ...(isCupLabel ? { label_size: getCupLabelSize(source, isClabelCt221b ? "ct221b" : "niimbot").key } : {}),
    interface: source?.interface || "Bluetooth",
    paper_width_mm: isCupLabel ? 50 : Number(source?.paper_width_mm || PRINTER_ROLE_DEFAULT_WIDTH[role] || THERMAL_PAPER_WIDTH_MM),
    service_uuid: isClabelCt221b && savedNiimbotPair ? defaultServiceUuid : source?.ble_service_uuid || defaultServiceUuid,
    characteristic_uuid: isClabelCt221b && savedNiimbotPair
      ? defaultCharacteristicUuid
      : source?.ble_characteristic_uuid || defaultCharacteristicUuid,
    device_id: source?.ble_device_id || "",
  };
}

function createPrinterProfiles(savedByRole = {}) {
  return Object.keys(PRINTER_ROLE_LABELS).reduce((profiles, role) => {
    profiles[role] = createPrinterProfile(role, savedByRole[role]);
    return profiles;
  }, {});
}

function normalizeBluetoothUuid(value, fallback = "") {
  return String(value || fallback).trim().toLowerCase();
}

function uniqueBluetoothUuids(...groups) {
  return [...new Set(groups.flat().map((value) => normalizeBluetoothUuid(value)).filter(Boolean))];
}

function isWritableBleCharacteristic(characteristic) {
  const props = characteristic?.properties || {};
  if (Array.isArray(props)) {
    return props.some((prop) => /write/i.test(String(prop || "")));
  }
  return Boolean(
    props.write ||
    props.writeWithoutResponse ||
    props.writeNoResponse ||
    props.WRITE ||
    props.WRITE_NO_RESPONSE
  );
}

function supportsBleWriteWithoutResponse(characteristic) {
  const props = characteristic?.properties || {};
  if (Array.isArray(props)) {
    return props.some((prop) => /write.?without.?response|write.?no.?response/i.test(String(prop || "")));
  }
  return Boolean(props.writeWithoutResponse || props.writeNoResponse || props.WRITE_NO_RESPONSE);
}

function supportsBleWrite(characteristic) {
  const props = characteristic?.properties || {};
  if (Array.isArray(props)) {
    return props.some((prop) => /^write$/i.test(String(prop || "")));
  }
  return Boolean(props.write || props.WRITE);
}

function isNativeBluetoothApp() {
  return Boolean(Capacitor?.isNativePlatform?.());
}

function bytesToBase64(bytes) {
  const value = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let binary = "";
  const blockSize = 0x8000;
  for (let offset = 0; offset < value.length; offset += blockSize) {
    binary += String.fromCharCode(...value.subarray(offset, offset + blockSize));
  }
  return btoa(binary);
}

async function connectNativeClassicCt221b(cfg = {}) {
  if (!isNativeBluetoothApp()) throw new Error("Native Bluetooth is only available in the POS Android app.");
  const result = await ClassicBluetoothPrinter.connect({
    address: cfg?.ble_device_id || "",
    name: cfg?.ble_device_name || cfg?.name || "",
    namePrefix: CLABEL_CT221B_BLUETOOTH_NAME_PREFIX,
  });
  return {
    deviceId: result?.address || cfg?.ble_device_id || "",
    name: result?.name || cfg?.ble_device_name || cfg?.name || CLABEL_CT221B_MODEL_NAME,
  };
}

async function printNativeClassicCt221b(bytes, cfg = {}) {
  const device = await connectNativeClassicCt221b(cfg);
  await ClassicBluetoothPrinter.write({
    data: bytesToBase64(bytes),
  });
  return device;
}

function isBleAlreadyConnectedError(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return message.includes("already connected") || message.includes("connection already exists");
}

async function resolvePosStoreIdForProfile(profile, supabaseClient) {
  const role = String(profile?.role || "").toLowerCase();

  if (role === "super_admin") {
    const { data: testStore, error } = await supabaseClient
      .from("stores")
      .select("id")
      .eq("store_code", POS_TEST_STORE_CODE)
      .eq("is_active", true)
      .eq("is_test", true)
      .maybeSingle();

    if (error) throw error;
    if (!testStore?.id) throw new Error("Test store is not available. Ask admin.");
    return testStore.id;
  }

  if (!profile?.store_id) throw new Error("No store assigned. Ask admin.");
  return profile.store_id;
}

async function ensureNativeBluetoothReady() {
  if (!isNativeBluetoothApp()) return false;
  if (!nativeBluetoothReadyPromise) {
    nativeBluetoothReadyPromise = BleClient.initialize({ androidNeverForLocation: true }).catch((error) => {
      nativeBluetoothReadyPromise = null;
      throw error;
    });
  }
  await nativeBluetoothReadyPromise;
  try {
    const bluetoothEnabled = await BleClient.isEnabled();
    if (!bluetoothEnabled) {
      await BleClient.requestEnable();
    }
  } catch (error) {
    console.warn("Native Bluetooth enable check failed", error);
  }
  return true;
}

function toDataView(value) {
  if (value instanceof DataView) return value;
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value || []);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function cacheNativeBluetoothPrinterDevice(device, cfg = {}) {
  if (!device?.deviceId) return;
  bluetoothDeviceCacheKeys({ id: device.deviceId, name: device.name }, cfg).forEach((key) => {
    nativeBluetoothPrinterDeviceCache.set(key, device);
  });
}

function getCachedNativeBluetoothPrinterDevice(cfg = {}) {
  const keys = bluetoothDeviceCacheKeys(null, cfg);
  for (const key of keys) {
    const device = nativeBluetoothPrinterDeviceCache.get(key);
    if (device?.deviceId) return device;
  }
  if (cfg?.ble_device_id) return { deviceId: cfg.ble_device_id, name: cfg?.ble_device_name || cfg?.name || "Bluetooth Printer" };
  return null;
}

async function resolveNativeBleWriteTarget(deviceId, cfg = {}) {
  const preferredServiceUuid = normalizeBluetoothUuid(cfg?.ble_service_uuid, DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID);
  const preferredCharacteristicUuid = normalizeBluetoothUuid(
    cfg?.ble_characteristic_uuid,
    DEFAULT_BLUETOOTH_PRINTER_CHARACTERISTIC_UUID
  );
  const serviceCandidates = uniqueBluetoothUuids(preferredServiceUuid, BLE_PRINTER_SERVICE_UUID_CANDIDATES);
  const characteristicCandidates = uniqueBluetoothUuids(preferredCharacteristicUuid, BLE_PRINTER_CHARACTERISTIC_UUID_CANDIDATES);

  try {
    try {
      await BleClient.discoverServices(deviceId);
    } catch {
      // Some Android GATT stacks discover automatically during connect.
    }
    const servicesResult = await BleClient.getServices(deviceId);
    const serviceRows = Array.isArray(servicesResult)
      ? servicesResult
      : Array.isArray(servicesResult?.services)
        ? servicesResult.services
        : [];

    for (const serviceUuid of serviceCandidates) {
      const service = serviceRows.find((row) => normalizeBluetoothUuid(row.uuid) === serviceUuid);
      const characteristics = service?.characteristics || [];
      for (const characteristicUuid of characteristicCandidates) {
        const characteristic = characteristics.find((row) => normalizeBluetoothUuid(row.uuid) === characteristicUuid);
        if (characteristic && isWritableBleCharacteristic(characteristic)) {
          return {
            serviceUuid,
            characteristicUuid,
            canWrite: supportsBleWrite(characteristic),
            canWriteWithoutResponse: supportsBleWriteWithoutResponse(characteristic),
          };
        }
      }
      const writable = characteristics.find(isWritableBleCharacteristic);
      if (writable?.uuid) {
        return {
          serviceUuid,
          characteristicUuid: normalizeBluetoothUuid(writable.uuid),
          canWrite: supportsBleWrite(writable),
          canWriteWithoutResponse: supportsBleWriteWithoutResponse(writable),
        };
      }
    }

    for (const service of serviceRows) {
      const writable = (service?.characteristics || []).find(isWritableBleCharacteristic);
      if (service?.uuid && writable?.uuid) {
        return {
          serviceUuid: normalizeBluetoothUuid(service.uuid),
          characteristicUuid: normalizeBluetoothUuid(writable.uuid),
          canWrite: supportsBleWrite(writable),
          canWriteWithoutResponse: supportsBleWriteWithoutResponse(writable),
        };
      }
    }
    throw new Error(`No writable characteristic was exposed across ${serviceRows.length} Bluetooth service(s).`);
  } catch (error) {
    console.warn("Native BLE service discovery failed.", error);
    throw new Error(
      "The selected printer connected, but it did not expose a writable Bluetooth characteristic. Turn the CT221B off and on, enable phone Location and Nearby devices, then tap Search and select CT221B again."
    );
  }
}

function createNativeBleCharacteristicAdapter(device, cfg = {}, target = {}) {
  const serviceUuid = normalizeBluetoothUuid(target.serviceUuid || cfg?.ble_service_uuid, DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID);
  const characteristicUuid = normalizeBluetoothUuid(
    target.characteristicUuid || cfg?.ble_characteristic_uuid,
    DEFAULT_BLUETOOTH_PRINTER_CHARACTERISTIC_UUID
  );

  const adapter = {
    nativeBle: true,
    service: {
      device: {
        id: device.deviceId,
        name: device.name,
        gatt: { connected: true },
      },
    },
    async startNotifications(callback) {
      await BleClient.startNotifications(device.deviceId, serviceUuid, characteristicUuid, callback);
    },
  };
  if (target.canWrite !== false) {
    adapter.writeValue = async (value) => {
      await BleClient.write(device.deviceId, serviceUuid, characteristicUuid, toDataView(value));
    };
  }
  if (target.canWriteWithoutResponse !== false) {
    adapter.writeValueWithoutResponse = async (value) => {
      await BleClient.writeWithoutResponse(device.deviceId, serviceUuid, characteristicUuid, toDataView(value));
    };
  }
  return adapter;
}

async function requestNativeBluetoothPrinterDevice(cfg = {}) {
  await ensureNativeBluetoothReady();
  const device = await BleClient.requestDevice({
    scanMode: ScanMode.SCAN_MODE_LOW_LATENCY,
  });
  if (!device?.deviceId) throw new Error("No Bluetooth printer was selected.");
  try {
    await BleClient.connect(device.deviceId);
  } catch (error) {
    if (isBleAlreadyConnectedError(error)) {
      cacheNativeBluetoothPrinterDevice(device, cfg);
      return device;
    }
    throw new Error(
      `${device?.name || "Selected Bluetooth device"} was found, but POS could not connect. Make sure the printer supports BLE mode, is turned on, and is not connected to another device.`
    );
  }
  cacheNativeBluetoothPrinterDevice(device, cfg);
  return device;
}

async function connectNativeBluetoothPrinter(cfg = {}) {
  await ensureNativeBluetoothReady();
  const savedDevice = getCachedNativeBluetoothPrinterDevice(cfg);
  let device = savedDevice;

  if (!device?.deviceId) {
    device = await requestNativeBluetoothPrinterDevice(cfg);
  } else {
    try {
      await BleClient.connect(device.deviceId);
    } catch (error) {
      if (!isBleAlreadyConnectedError(error)) {
        if (!cfg?.ble_device_id) throw error;
        try {
          await BleClient.disconnect(device.deviceId);
        } catch {
          // A stale Android GATT session may already be gone.
        }
        try {
          await BleClient.connect(device.deviceId);
        } catch (retryError) {
          if (!isBleAlreadyConnectedError(retryError)) {
            device = await requestNativeBluetoothPrinterDevice(cfg);
          }
        }
      }
    }
  }

  cacheNativeBluetoothPrinterDevice(device, cfg);
  const target = await resolveNativeBleWriteTarget(device.deviceId, cfg);
  return createNativeBleCharacteristicAdapter(device, cfg, target);
}

function bluetoothDeviceCacheKeys(device, cfg = {}) {
  return [
    device?.id,
    device?.name,
    cfg?.ble_device_id,
    cfg?.ble_device_name,
    cfg?.name,
    "default",
  ].filter(Boolean);
}

function cacheBluetoothPrinterDevice(device, cfg = {}) {
  bluetoothDeviceCacheKeys(device, cfg).forEach((key) => {
    bluetoothPrinterDeviceCache.set(key, device);
  });
}

function bluetoothConnectionCacheKeys(cfg = {}) {
  return [
    cfg?.ble_device_id,
    cfg?.ble_device_name,
    cfg?.name,
    `${normalizeBluetoothUuid(cfg?.ble_service_uuid, DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID)}:${normalizeBluetoothUuid(
      cfg?.ble_characteristic_uuid,
      DEFAULT_BLUETOOTH_PRINTER_CHARACTERISTIC_UUID
    )}`,
    "default",
  ].filter(Boolean);
}

function cacheBluetoothPrinterCharacteristic(cfg = {}, characteristic) {
  if (!characteristic) return;
  bluetoothConnectionCacheKeys(cfg).forEach((key) => {
    bluetoothPrinterCharacteristicCache.set(key, characteristic);
  });
}

function getCachedBluetoothPrinterCharacteristic(cfg = {}) {
  const keys = bluetoothConnectionCacheKeys(cfg);
  for (const key of keys) {
    const characteristic = bluetoothPrinterCharacteristicCache.get(key);
    const device = characteristic?.service?.device;
    if (characteristic && device?.gatt?.connected) return characteristic;
  }
  return null;
}

function getCachedBluetoothPrinterDevice(cfg = {}) {
  const keys = bluetoothDeviceCacheKeys(null, cfg);
  for (const key of keys) {
    const device = bluetoothPrinterDeviceCache.get(key);
    if (device) return device;
  }
  return null;
}

function forgetBluetoothPrinterCharacteristic(cfg = {}) {
  bluetoothConnectionCacheKeys(cfg).forEach((key) => bluetoothPrinterCharacteristicCache.delete(key));
}

function bluetoothDeviceMatchesConfig(device, cfg = {}) {
  if (!device) return false;
  if (cfg?.ble_device_id && device.id === cfg.ble_device_id) return true;
  if (cfg?.ble_device_name && device.name === cfg.ble_device_name) return true;
  if (cfg?.name && device.name === cfg.name) return true;
  const configuredName = String(cfg?.ble_device_name || cfg?.name || "").trim().toLowerCase();
  const deviceName = String(device.name || "").trim().toLowerCase();
  return Boolean(configuredName && deviceName && (configuredName.includes(deviceName) || deviceName.includes(configuredName)));
}

async function warmBluetoothPrinterDeviceCache(configByRole = {}) {
  if (isNativeBluetoothApp()) {
    Object.values(configByRole || {}).forEach((cfg) => {
      if (!cfg?.ble_device_id) return;
      cacheNativeBluetoothPrinterDevice({ deviceId: cfg.ble_device_id, name: cfg?.ble_device_name || cfg?.name }, cfg);
    });
    return;
  }
  if (typeof navigator === "undefined" || !navigator.bluetooth?.getDevices) return;
  const devices = await navigator.bluetooth.getDevices();
  Object.values(configByRole || {}).forEach((cfg) => {
    if (!cfg) return;
    const match = devices.find((device) => bluetoothDeviceMatchesConfig(device, cfg));
    if (match) cacheBluetoothPrinterDevice(match, cfg);
  });
}

// ================= PRINT HELPERS =================

function print58mmTextBrowser(text) {
  const safe = String(text || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

  const html = `
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      @page { size: ${THERMAL_PAPER_WIDTH_MM}mm auto; margin: 0; }
      html, body { width: ${THERMAL_PAPER_WIDTH_MM}mm; margin: 0; padding: 0; background: #fff; }
      body { color: #020617; font-family: Arial, sans-serif; font-size: 11px; line-height: 1.25; }
      .receipt { padding: 7px 8px 10px; }
      .logo { display: block; width: 30mm; max-width: 78%; margin: 4px auto 10px; }
      pre { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: "Courier New", ui-monospace, monospace; font-size: 10.5px; line-height: 1.35; }
    </style>
  </head>
  <body>
    <div class="receipt">
      <img class="logo" src="${RECEIPT_LOGO_URL}" alt="Juja Brew & Bites" />
      <pre>${safe}</pre>
    </div>
  </body>
</html>
  `;

  const frame = document.createElement("iframe");
  frame.style.display = "none";

  frame.onload = () => {
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 800);
  };

  document.body.appendChild(frame);
  const doc = frame.contentDocument || frame.contentWindow?.document;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();
  }
}

// ================= BLE PRINT =================

async function findSavedBluetoothDevice(cfg, serviceUuid) {
  if (isNativeBluetoothApp()) {
    const nativeDevice = getCachedNativeBluetoothPrinterDevice(cfg);
    if (nativeDevice?.deviceId) return { id: nativeDevice.deviceId, name: nativeDevice.name, nativeDevice };
    throw new Error("Bluetooth printer permission is not available in this app. Open POS Settings, choose the printer once, then save it.");
  }

  const deviceKey = cfg?.ble_device_id || cfg?.ble_device_name || cfg?.name || cfg?.id || "default";
  const cached = bluetoothPrinterDeviceCache.get(deviceKey);
  if (cached) return cached;

  if (navigator.bluetooth?.getDevices) {
    const devices = await navigator.bluetooth.getDevices();
    const match = devices.find((device) => bluetoothDeviceMatchesConfig(device, cfg));
    if (match) {
      cacheBluetoothPrinterDevice(match, cfg);
      return match;
    }
  }

  throw new Error("Bluetooth printer permission is not available in this browser. Open POS Settings, choose the printer once, then save it. Browsers cannot keep a live Bluetooth connection after refresh or app close.");
}

async function resolveWebBluetoothWriteCharacteristic(server, preferredServiceUuid, preferredCharacteristicUuid) {
  const serviceCandidates = uniqueBluetoothUuids(preferredServiceUuid, BLE_PRINTER_SERVICE_UUID_CANDIDATES);
  const characteristicCandidates = uniqueBluetoothUuids(preferredCharacteristicUuid, BLE_PRINTER_CHARACTERISTIC_UUID_CANDIDATES);

  for (const serviceUuid of serviceCandidates) {
    let service = null;
    try {
      service = await server?.getPrimaryService(serviceUuid);
    } catch {
      service = null;
    }
    if (!service) continue;

    for (const characteristicUuid of characteristicCandidates) {
      try {
        const characteristic = await service.getCharacteristic(characteristicUuid);
        if (characteristic && isWritableBleCharacteristic(characteristic)) {
          return { serviceUuid, characteristicUuid, characteristic };
        }
      } catch {}
    }

    try {
      const characteristics = await service.getCharacteristics();
      const writable = characteristics.find(isWritableBleCharacteristic);
      if (writable) {
        return {
          serviceUuid,
          characteristicUuid: normalizeBluetoothUuid(writable.uuid),
          characteristic: writable,
        };
      }
    } catch {}
  }

  throw new Error("Bluetooth printer write characteristic was not found. Select the printer again, then tap Test. If it still fails, try UUID defaults or another printer model.");
}

async function bleConnect(cfg) {
  if (isNativeBluetoothApp()) {
    const characteristic = await connectNativeBluetoothPrinter(cfg);
    cacheBluetoothPrinterCharacteristic(cfg, characteristic);
    return characteristic;
  }

  const cachedCharacteristic = getCachedBluetoothPrinterCharacteristic(cfg);
  if (cachedCharacteristic) return cachedCharacteristic;

  const serviceUuid = normalizeBluetoothUuid(cfg?.ble_service_uuid, DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID);
  const characteristicUuid = normalizeBluetoothUuid(
    cfg?.ble_characteristic_uuid,
    DEFAULT_BLUETOOTH_PRINTER_CHARACTERISTIC_UUID
  );
  const device = await findSavedBluetoothDevice(cfg, serviceUuid);

  const server = await device.gatt?.connect();
  const { serviceUuid: resolvedServiceUuid, characteristicUuid: resolvedCharacteristicUuid, characteristic } =
    await resolveWebBluetoothWriteCharacteristic(server, serviceUuid, characteristicUuid);

  cacheBluetoothPrinterDevice(device, cfg);
  cacheBluetoothPrinterCharacteristic({
    ...cfg,
    ble_service_uuid: resolvedServiceUuid,
    ble_characteristic_uuid: resolvedCharacteristicUuid,
  }, characteristic);
  return characteristic;
}

function concatBytes(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  chunks.forEach((chunk) => {
    bytes.set(chunk, offset);
    offset += chunk.length;
  });
  return bytes;
}

function buildEscPosPrintBytes(text, role) {
  const encoder = new TextEncoder();
  const safeText = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const isCupLabel = role === "cup_label";
  const init = Uint8Array.from([0x1b, 0x40]);
  const codePage = Uint8Array.from([0x1b, 0x74, 0x00]);
  const alignLeft = Uint8Array.from([0x1b, 0x61, 0x00]);
  const lineSpacing = isCupLabel ? Uint8Array.from([0x1b, 0x33, 0x18]) : Uint8Array.from([0x1b, 0x32]);
  const normalFont = Uint8Array.from([0x1b, 0x21, 0x00]);
  const textBytes = encoder.encode(`${safeText}\n`);
  const finish = isCupLabel
    ? Uint8Array.from([0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00])
    : Uint8Array.from([0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00]);

  return concatBytes([init, codePage, alignLeft, lineSpacing, normalFont, textBytes, finish]);
}

async function blePrint(characteristic, text, role = "receipt") {
  const bytes = buildEscPosPrintBytes(text, role);
  await writeBleBytes(characteristic, bytes);
}

async function writeBleChunk(characteristic, bytes) {
  const chunk = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (characteristic?.writeValueWithoutResponse) {
    try {
      await characteristic.writeValueWithoutResponse(chunk);
      return;
    } catch (error) {
      console.warn("BLE writeWithoutResponse failed; trying writeValue.", error);
    }
  }
  if (characteristic?.writeValue) {
    await characteristic.writeValue(chunk);
    return;
  }
  throw new Error("Bluetooth printer characteristic cannot write. Reconnect the printer and try again.");
}

async function writeBleBytes(characteristic, bytes, chunkSize = 180) {
  for (let i = 0; i < bytes.length; i += chunkSize) {
    await writeBleChunk(characteristic, bytes.slice(i, i + chunkSize));
  }
}

function isClabelCt221bCupLabelConfig(role, cfg = {}) {
  if (role !== "cup_label") return false;
  const marker = `${cfg?.model || ""} ${cfg?.ble_device_name || ""} ${cfg?.name || ""}`.toLowerCase();
  return marker.includes("clabel") || marker.includes("ct221b") || marker.includes("ct-221b");
}

function isNiimbotCupLabelConfig(role, cfg = {}) {
  if (role !== "cup_label") return false;
  const marker = `${cfg?.model || ""} ${cfg?.ble_device_name || ""} ${cfg?.name || ""}`.toLowerCase();
  return marker.includes("niimbot") || marker.includes("b1 pro") || marker.includes("b1");
}

function wrapLabelCanvasText(ctx, text, maxWidth) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";
  words.forEach((word) => {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  });
  if (current) lines.push(current);
  return lines;
}

function drawCupLabelDetails(ctx, { itemName, detailLines, x, y, width, bottom, itemSize, detailSize, fontFamily }) {
  const values = [itemName, ...detailLines];
  let ratio = 1, blocks;
  while (ratio > 0) {
    blocks = values.map((value, index) => {
      const size = Math.max(1, Math.floor((index === 0 ? itemSize : detailSize) * ratio));
      ctx.font = `${index === 0 ? 800 : 500} ${size}px ${fontFamily}`;
      const lines = wrapLabelCanvasText(ctx, normalizeLabelLine(value), width);
      return { size, lines, fits: lines.every(line => ctx.measureText(line).width <= width) };
    });
    const height = blocks.reduce((sum, block) => sum + block.lines.length * block.size * 1.2 + 3, 0);
    if (height <= bottom - y && blocks.every(block => block.fits)) break;
    ratio = Math.round((ratio - .05) * 100) / 100;
  }
  if (ratio <= 0) throw new Error("Too many cup label details. Use a larger sticker size.");
  blocks.forEach((block, index) => {
    ctx.font = `${index === 0 ? 800 : 500} ${block.size}px ${fontFamily}`;
    block.lines.forEach(line => { ctx.fillText(line, x, y); y += block.size * 1.2; });
    y += 3;
  });
}

function createNiimbotCupLabelCanvas(text) {
  if (typeof document === "undefined") throw new Error("Label rendering is only available in the browser.");
  const canvas = document.createElement("canvas");
  canvas.width = NIIMBOT_50X40_LABEL_SIZE.w_px;
  canvas.height = NIIMBOT_50X40_LABEL_SIZE.h_px;
  canvas.style.width = `${NIIMBOT_50X40_LABEL_SIZE.w_mm}mm`;
  canvas.style.height = `${NIIMBOT_50X40_LABEL_SIZE.h_mm}mm`;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Unable to create cup label canvas.");

  const margin = 24;
  const width = canvas.width - margin * 2;
  const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const storeName = lines[0] || "JUJA BREW & BITES";
  const dining = lines[1] || "ORDER";
  const itemName = lines[2] || "Item";
  const footerRaw = lines[lines.length - 1] || `#ORDER|${formatCupLabelDateTime(new Date())}`;
  const [footerLeftRaw, footerRightRaw] = footerRaw.split("|");
  const footerLeft = normalizeLabelLine(footerLeftRaw || "");
  const footerRight = normalizeLabelLine(footerRightRaw || "");
  const detailLines = lines.slice(3, -1).filter((line) => line !== "---");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000000";
  ctx.textBaseline = "top";

  let y = 12;
  const drawFitSingleLine = (value, weight, startSize, minSize, lineHeight) => {
    const textValue = normalizeLabelLine(value);
    let size = startSize;
    do {
      ctx.font = `${weight} ${size}px Arial, sans-serif`;
      if (ctx.measureText(textValue).width <= width || size <= minSize) break;
      size -= 2;
    } while (size >= minSize);
    const textWidth = ctx.measureText(textValue).width;
    ctx.fillText(textValue, margin + Math.max(0, (width - textWidth) / 2), y);
    y += lineHeight;
  };

  const drawWrapped = (value, font, lineHeight, maxLines = 4) => {
    ctx.font = font;
    const wrapped = wrapLabelCanvasText(ctx, value, width).slice(0, maxLines);
    wrapped.forEach((line) => {
      ctx.fillText(line, margin, y);
      y += lineHeight;
    });
  };

  drawFitSingleLine(storeName, 700, 26, 14, 31);
  drawWrapped(dining, "800 49px Arial, sans-serif", 54, 1);
  y += 5;

  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(margin, y);
  ctx.lineTo(canvas.width - margin, y);
  ctx.stroke();
  y += 20;

  drawCupLabelDetails(ctx, { itemName, detailLines, x: margin, y, width, bottom: canvas.height - 72,
    itemSize: 42, detailSize: 26, fontFamily: "Arial, sans-serif" });

  const footerY = canvas.height - 48;
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(margin, footerY - 16);
  ctx.lineTo(canvas.width - margin, footerY - 16);
  ctx.stroke();

  ctx.font = "500 28px Arial, sans-serif";
  ctx.fillText(footerLeft, margin, footerY);
  const rightWidth = ctx.measureText(footerRight).width;
  ctx.fillText(footerRight, canvas.width - margin - rightWidth, footerY);
  return canvas;
}

async function createConfiguredCupLabelCanvas(text, cfg = {}, kind = "niimbot") {
  const size = getCupLabelSize(cfg, kind);
  if (size.key === "50x40") return createCupLabelCanvas(text, size);
  const legacyCanvas = kind === "ct221b" ? createCt221bCupLabelCanvas(text) : createNiimbotCupLabelCanvas(text);
  return resizeLabelCanvas(legacyCanvas, size);
}

async function renderNiimbotCupLabelImage(text, cfg = {}) {
  const canvas = await createConfiguredCupLabelCanvas(text, cfg);
  return canvas.toDataURL("image/png");
}

function tsplEscape(value) {
  return String(value || "").replace(/["\\]/g, " ").replace(/[^\x20-\x7e]/g, " ").trim();
}

function wrapTsplText(value, maxChars) {
  const words = tsplEscape(value).split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";
  words.forEach((word) => {
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxChars && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  });
  if (current) lines.push(current);
  return lines;
}

function fitTsplSingleLine(value, maxChars) {
  const clean = tsplEscape(value);
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trimEnd()}.`;
}

function createCt221bCupLabelCanvas(text) {
  if (typeof document === "undefined") throw new Error("Label rendering is only available in the browser.");
  const canvas = document.createElement("canvas");
  canvas.width = CT221B_53X40_LABEL_SIZE.w_dots;
  canvas.height = CT221B_53X40_LABEL_SIZE.h_dots;
  canvas.style.width = `${CT221B_53X40_LABEL_SIZE.w_mm}mm`;
  canvas.style.height = `${CT221B_53X40_LABEL_SIZE.h_mm}mm`;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Unable to create Clabel cup label canvas.");

  const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const storeName = lines[0] || "JUJA BREW & BITES";
  const dining = lines[1] || "ORDER";
  const itemName = lines[2] || "Item";
  const footerRaw = lines[lines.length - 1] || `#ORDER|${formatCupLabelDateTime(new Date())}`;
  const [footerLeftRaw, footerRightRaw] = footerRaw.split("|");
  const footerLeft = normalizeLabelLine(footerLeftRaw || "");
  const footerRight = normalizeLabelLine(footerRightRaw || "");
  const detailLines = lines.slice(3, -1).filter((line) => line !== "---");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000000";
  ctx.textBaseline = "top";

  const leftMargin = CT221B_53X40_LABEL_SIZE.left_margin_dots;
  const rightMargin = CT221B_53X40_LABEL_SIZE.right_margin_dots;
  const contentWidth = canvas.width - leftMargin - rightMargin;
  let y = 5;
  const fitSingleLine = (value, weight, startSize, minSize, lineHeight) => {
    const clean = normalizeLabelLine(value);
    let size = startSize;
    do {
      ctx.font = `${weight} ${size}px "Arial Narrow", Arial, sans-serif`;
      if (ctx.measureText(clean).width <= contentWidth || size <= minSize) break;
      size -= 1;
    } while (size >= minSize);
    ctx.fillText(clean, leftMargin, y);
    y += lineHeight;
  };
  const drawWrapped = (value, font, lineHeight, maxLines = 1) => {
    ctx.font = font;
    wrapLabelCanvasText(ctx, normalizeLabelLine(value), contentWidth).slice(0, maxLines).forEach((line) => {
      ctx.fillText(line, leftMargin, y);
      y += lineHeight;
    });
  };
  const drawRule = (ruleY) => {
    ctx.fillRect(leftMargin, ruleY, contentWidth, 2);
  };

  fitSingleLine(storeName, 500, 18, 13, 22);
  fitSingleLine(dining, 700, 36, 26, 40);
  drawRule(y + 1);
  y += 12;

  drawCupLabelDetails(ctx, { itemName, detailLines, x: leftMargin, y, width: contentWidth, bottom: 278,
    itemSize: 32, detailSize: 20, fontFamily: '"Arial Narrow", Arial, sans-serif' });

  const footerRuleY = 284;
  drawRule(footerRuleY);
  ctx.font = '500 20px "Arial Narrow", Arial, sans-serif';
  ctx.fillText(footerLeft, leftMargin, 289);
  const footerRightWidth = ctx.measureText(footerRight).width;
  const footerDateOffset = 16;
  ctx.fillText(footerRight, canvas.width - rightMargin - footerRightWidth - footerDateOffset, 289);
  return canvas;
}

async function buildCt221bCupLabelBytes(text, cfg = {}) {
  const encoder = new TextEncoder();
  const size = getCupLabelSize(cfg, "ct221b");
  const canvas = await createConfiguredCupLabelCanvas(text, cfg, "ct221b");
  const { buf, stride, height } = niimbotCanvasToPacked(canvas);
  const invertedBitmap = new Uint8Array(buf.length);
  for (let index = 0; index < buf.length; index += 1) {
    invertedBitmap[index] = buf[index] ^ 0xff;
  }
  const prefix = encoder.encode([
    `SIZE ${size.w_mm} mm,${size.h_mm} mm`,
    "GAP 2 mm,0 mm",
    "DENSITY 8",
    "SPEED 2",
    "DIRECTION 1",
    "REFERENCE 0,0",
    "OFFSET 0",
    "CLS",
    `BITMAP 0,0,${stride},${height},0,`,
  ].join("\r\n"));
  const suffix = encoder.encode("\r\nPRINT 1,1\r\n");
  const bytes = new Uint8Array(prefix.length + invertedBitmap.length + suffix.length);
  bytes.set(prefix, 0);
  bytes.set(invertedBitmap, prefix.length);
  bytes.set(suffix, prefix.length + invertedBitmap.length);
  return bytes;
}

async function printCt221bCupLabel(text, cfg) {
  const bytes = await buildCt221bCupLabelBytes(text, cfg);
  if (isNativeBluetoothApp()) {
    await printNativeClassicCt221b(bytes, cfg);
    return true;
  }
  const characteristic = await bleConnect(cfg);
  await writeBleBytes(characteristic, bytes);
  return true;
}

function niimbotPackFrame(cmd, data = []) {
  const pkt = new Uint8Array(7 + data.length);
  pkt[0] = 0x55;
  pkt[1] = 0x55;
  pkt[2] = cmd;
  pkt[3] = data.length;
  let crc = cmd ^ data.length;
  data.forEach((byte, index) => {
    pkt[4 + index] = byte;
    crc ^= byte;
  });
  pkt[4 + data.length] = crc & 0xff;
  pkt[5 + data.length] = 0xaa;
  pkt[6 + data.length] = 0xaa;
  return pkt;
}

function niimbotCanvasToPacked(canvas) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Unable to read cup label canvas.");
  const width = canvas.width;
  const height = canvas.height;
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const stride = (width + 7) >> 3;
  const buf = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const lum = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      if (pixels[i + 3] > 32 && lum < 128) {
        buf[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return { buf, stride, height, width };
}

function niimbotRowEmpty(buf, off, stride) {
  for (let b = 0; b < stride; b++) if (buf[off + b]) return false;
  return true;
}

function niimbotPopcountRow(buf, off, stride) {
  let count = 0;
  for (let b = 0; b < stride; b++) {
    let value = buf[off + b];
    while (value) {
      count += value & 1;
      value >>= 1;
    }
  }
  return count;
}

async function printNativeNiimbotCupLabel(text, cfg) {
  const characteristic = await bleConnect({
    ...cfg,
    ble_service_uuid: cfg?.ble_service_uuid || NIIMBOT_BLE_SERVICE_UUID,
    ble_characteristic_uuid: cfg?.ble_characteristic_uuid || NIIMBOT_BLE_CHARACTERISTIC_UUID,
  });
  const pending = { current: null, lastStatus: null };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const onNotify = (value) => {
    const view = value instanceof DataView ? value : toDataView(value);
    if (view.byteLength < 7 || view.getUint8(0) !== 0x55 || view.getUint8(1) !== 0x55) return;
    const cmd = view.getUint8(2);
    const len = view.getUint8(3);
    const data = [];
    for (let i = 0; i < len && 4 + i < view.byteLength; i++) data.push(view.getUint8(4 + i));
    if (pending.current && (pending.current.cmd === cmd || pending.current.cmd === null)) {
      const waiter = pending.current;
      pending.current = null;
      waiter.resolve({ cmd, data });
    } else if (cmd === 0xb3) {
      pending.lastStatus = { cmd, data };
    }
  };

  try {
    await characteristic.startNotifications?.(onNotify);
  } catch (error) {
    console.warn("Niimbot notifications are unavailable; printing will continue without status polling.", error);
  }

  const writeRaw = async (bytes) => {
    for (let tries = 0; tries < 30; tries++) {
      try {
        await writeBleChunk(characteristic, bytes);
        return;
      } catch (error) {
        await sleep(4);
      }
    }
    throw new Error("Failed to write to Niimbot printer. Reconnect the cup label printer and try again.");
  };

  const send = (cmd, data = []) => writeRaw(niimbotPackFrame(cmd, data));
  const sendWait = async (cmd, data, wantResp, timeoutMs) => {
    const wait = new Promise((resolve) => {
      pending.current = { cmd: wantResp, resolve };
    });
    await send(cmd, data);
    const result = await Promise.race([wait, sleep(timeoutMs).then(() => null)]);
    if (pending.current?.cmd === wantResp) pending.current = null;
    return result;
  };

  const sendImageRows = async ({ buf, stride, height }) => {
    let row = 0;
    while (row < height) {
      const off = row * stride;
      const isEmpty = niimbotRowEmpty(buf, off, stride);
      let run = 1;
      while (row + run < height && run < 200) {
        let same = true;
        const nextOff = (row + run) * stride;
        for (let b = 0; b < stride; b++) {
          if (buf[off + b] !== buf[nextOff + b]) {
            same = false;
            break;
          }
        }
        if (!same) break;
        run++;
      }
      if (isEmpty) {
        await send(0x84, [(row >> 8) & 0xff, row & 0xff, run]);
      } else {
        const total = niimbotPopcountRow(buf, off, stride);
        const data = new Array(6 + stride);
        data[0] = (row >> 8) & 0xff;
        data[1] = row & 0xff;
        data[2] = 0;
        data[3] = total & 0xff;
        data[4] = (total >> 8) & 0xff;
        data[5] = run;
        for (let b = 0; b < stride; b++) data[6 + b] = buf[off + b];
        await send(0x85, data);
      }
      row += run;
    }
  };

  const getPrintStatus = async (timeoutMs) => {
    pending.lastStatus = null;
    const wait = new Promise((resolve) => {
      pending.current = { cmd: 0xb3, resolve };
    });
    await send(0xa3, [0x01]);
    const result = await Promise.race([wait, sleep(timeoutMs).then(() => null)]);
    if (pending.current?.cmd === 0xb3) pending.current = null;
    const status = result || pending.lastStatus;
    if (!status?.data || status.data.length < 4) return null;
    return { page: (status.data[0] << 8) | status.data[1], print: status.data[2], feed: status.data[3] };
  };

  const waitForPrintedPage = async () => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < 8000) {
      const status = await getPrintStatus(900);
      if (status?.page >= 1) return;
      await sleep(150);
    }
  };

  const canvas = await createConfiguredCupLabelCanvas(text, cfg);
  const packed = niimbotCanvasToPacked(canvas);
  const width = canvas.width;
  const height = canvas.height;
  const copies = 1;

  await writeRaw(new Uint8Array([0x03, 0x55, 0x55, 0xc1, 0x01, 0x01, 0xc1, 0xaa, 0xaa]));
  await sleep(200);
  await sendWait(0x21, [NIIMBOT_B1_PRO_MODEL.density], 0x31, 1000);
  await sendWait(0x23, [NIIMBOT_B1_PRO_MODEL.label_type], 0x33, 1000);
  await sendWait(0x01, [0x00, copies, 0, 0, 0, 0, 0, NIIMBOT_B1_PRO_MODEL.speed, 0], 0x02, 2000);
  await send(0xa3, [0x01]);
  await sleep(30);
  await sendWait(
    0x13,
    [(height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 0x00, copies, 0, 0, 0, 0, 0, 0, 0],
    0x14,
    2000
  );
  await sendImageRows(packed);
  await sendWait(0xe3, [0x01], 0xe4, 3000);
  await waitForPrintedPage();
  await sendWait(0xf3, [0x01], 0xf4, 2500);
  return true;
}

async function getNiimbotDriver() {
  if (typeof window === "undefined") throw new Error("Niimbot printing is only available in the browser.");
  if (!window.Niimbot) await import("niimbot-web-bluetooth");
  if (!window.Niimbot?.isSupported?.()) throw new Error("Niimbot Web Bluetooth needs Chrome or Edge over HTTPS, or localhost.");
  return window.Niimbot;
}

async function withRememberedNiimbotDevice(cfg, callback) {
  if (typeof navigator === "undefined" || !navigator.bluetooth?.requestDevice) return callback();
  const originalRequestDevice = navigator.bluetooth.requestDevice.bind(navigator.bluetooth);
  let patched = false;
  try {
    navigator.bluetooth.requestDevice = async (options) => {
      try {
        return await findSavedBluetoothDevice(cfg, NIIMBOT_BLE_SERVICE_UUID);
      } catch {
        return originalRequestDevice(options);
      }
    };
    patched = true;
  } catch {}
  try {
    return await callback();
  } finally {
    if (patched) navigator.bluetooth.requestDevice = originalRequestDevice;
  }
}

async function printNiimbotCupLabel(text, cfg) {
  if (isNativeBluetoothApp()) {
    return printNativeNiimbotCupLabel(text, cfg);
  }
  const Niimbot = await getNiimbotDriver();
  const imageUrl = await renderNiimbotCupLabelImage(text, cfg);
  await withRememberedNiimbotDevice(cfg, () =>
    Niimbot.printImage(imageUrl, {
      model: NIIMBOT_B1_PRO_MODEL,
      size: getCupLabelSize(cfg),
      copies: 1,
    })
  );
  return true;
}

// ================= PRINT ROUTER =================

async function printByRole(role, text, printerConfig, opts = {}) {
  const cfg = printerConfig?.[role];
  const fallbackToBrowser = opts.fallbackToBrowser !== false;

  if (!cfg) {
    if (fallbackToBrowser) print58mmTextBrowser(text);
    else throw new Error(`${PRINTER_ROLE_LABELS[role] || "Printer"} Bluetooth printer is not configured.`);
    return false;
  }

  if (cfg.transport === "browser") {
    if (!fallbackToBrowser) throw new Error(`${PRINTER_ROLE_LABELS[role] || "Printer"} is set to browser preview, not Bluetooth.`);
    print58mmTextBrowser(text);
    return true;
  }

  try {
    if (isClabelCt221bCupLabelConfig(role, cfg)) {
      return await printCt221bCupLabel(text, cfg);
    }
    if (isNiimbotCupLabelConfig(role, cfg)) {
      return await printNiimbotCupLabel(text, cfg);
    }
    const characteristic = await bleConnect(cfg);
    await blePrint(characteristic, text, role);
    return true;
  } catch (err) {
    forgetBluetoothPrinterCharacteristic(cfg);
    console.warn("Bluetooth printing failed", err);
    throw err;
  }
}

// ================= TEXT BUILDERS =================

function receiptLine(char = "-", width = RECEIPT_COLUMNS) {
  return char.repeat(width);
}

function centerReceiptText(value, width = RECEIPT_COLUMNS) {
  const text = String(value || "");
  if (text.length >= width) return text;
  const left = Math.floor((width - text.length) / 2);
  return `${" ".repeat(left)}${text}`;
}

function splitReceiptText(value, width = RECEIPT_COLUMNS) {
  const words = String(value || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";
  words.forEach((word) => {
    const next = current ? `${current} ${word}` : word;
    if (next.length > width && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  });
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

function receiptAmount(value) {
  return peso2(value).replace("₱", "P");
}

function normalizePaymentMethodName(value) {
  const text = String(value || "").trim();
  const compact = text.toLowerCase().replace(/[\s_-]+/g, "");
  const map = {
    cash: "Cash",
    card: "Card",
    qrph: "QRPH",
    gcash: "Gcash",
    grabfood: "GrabFood",
    grabdineout: "Grab Dine Out",
    panda: "Panda",
    foodpanda: "Panda",
    giftcertificate: "Gift Certificate",
  };
  return map[compact] || text || "Other";
}

function parsePaymentAmountText(value) {
  const cleaned = String(value || "").replace(/[^\d.-]/g, "");
  const amount = Number(cleaned);
  return Number.isFinite(amount) ? amount : 0;
}

function paymentSplitEntries(rawSplits, paymentLabel, fallbackAmount = 0) {
  const fromJson = Array.isArray(rawSplits)
    ? rawSplits
        .map((entry) => ({
          method: normalizePaymentMethodName(entry.method || entry.payment_method || entry.type || entry.name),
          amount: Number(entry.amount || entry.value || 0),
        }))
        .filter((entry) => entry.method && entry.amount > 0)
    : [];
  if (fromJson.length > 0) return fromJson;

  const label = String(paymentLabel || "").trim();
  if (!label) return [];
  const parts = label.split(/\s+\+\s+/);
  if (parts.length > 1) {
    const parsed = parts
      .map((part) => {
        const match = part.match(/^(.+?)\s+([₱P]?\s*[\d,]+(?:\.\d{1,2})?)$/i);
        return match
          ? { method: normalizePaymentMethodName(match[1]), amount: parsePaymentAmountText(match[2]) }
          : null;
      })
      .filter((entry) => entry?.method && entry.amount > 0);
    if (parsed.length > 0) return parsed;
  }
  return [{ method: normalizePaymentMethodName(label), amount: Number(fallbackAmount || 0) }];
}

function coerceReceiptTimestamp(value) {
  if (!value) return new Date();
  if (value instanceof Date) return value;
  const text = String(value).trim();
  const normalizedTimestamp = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(text)
    ? `${text.replace(" ", "T")}Z`
    : text;
  return new Date(normalizedTimestamp);
}

function customerDisplayName(customer) {
  return customer?.name || customer?.customer_name || customer?.full_name || "";
}

function customerDisplayCode(customer) {
  return customer?.code || customer?.customer_code || "";
}

function customerDisplayPhone(customer) {
  return customer?.phone || customer?.Phone || customer?.contact_number || customer?.customer_contact || "";
}

function customerAvailablePoints(customer) {
  return Number(customer?.availablePoints ?? customer?.available_points ?? customer?.["Available points"] ?? 0);
}

function customerPointsBalance(customer) {
  return Number(customer?.pointsBalance ?? customer?.points_balance ?? customer?.["Points balance"] ?? customer?.["Points Balance"] ?? 0);
}

function customerField(customer, keys, fallback = "") {
  for (const key of keys) {
    const value = customer?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return fallback;
}

function formatCustomerDate(value) {
  if (!value) return "-";
  const date = coerceReceiptTimestamp(value);
  if (isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "2-digit",
    year: "numeric",
  }).format(date);
}

function formatCustomerDateTime(value) {
  if (!value) return "-";
  const date = coerceReceiptTimestamp(value);
  if (isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date).replace(",", " at");
}

function formatReceiptFooterDate(value) {
  const date = coerceReceiptTimestamp(value);
  if (isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Manila",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date).replace(",", "");
}

function receiptPair(left, right, width = RECEIPT_COLUMNS) {
  const l = String(left || "");
  const r = String(right || "");
  const maxLeft = Math.max(0, width - r.length - 1);
  const safeLeft = l.length > maxLeft ? l.slice(0, Math.max(0, maxLeft - 1)) + "…" : l;
  return `${safeLeft}${" ".repeat(Math.max(1, width - safeLeft.length - r.length))}${r}`;
}

function formatReceiptDate(value) {
  const date = coerceReceiptTimestamp(value);
  if (isNaN(date.getTime())) return formatDateTime(new Date());
  return date.toLocaleString("en-PH", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).replace(",", "");
}

function formatReceiptTime(value) {
  const date = coerceReceiptTimestamp(value);
  if (isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatCupLabelDateTime(value) {
  const date = coerceReceiptTimestamp(value);
  if (isNaN(date.getTime())) return "";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.day}-${String(parts.month || "").toUpperCase()} | ${parts.hour}:${parts.minute} ${parts.dayPeriod}`;
}

function formatReceiptDateTime(value) {
  const date = coerceReceiptTimestamp(value);
  if (isNaN(date.getTime())) return "";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${parts.dayPeriod}`;
}

function formatReceiptDayLabel(value) {
  const date = coerceReceiptTimestamp(value);
  if (isNaN(date.getTime())) return "Unknown Date";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "short",
    day: "2-digit",
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function receiptDisplayTimestamp(row) {
  return row?.paid_at || row?.completed_at || row?.closed_at || row?.receipt_date || row?.created_at || null;
}

function readJsonStorage(key, fallback) {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(key, JSON.stringify(value));
}

function isProbablyOfflineError(error) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const message = String(error?.message || error || "").toLowerCase();
  return [
    "failed to fetch",
    "networkerror",
    "network request failed",
    "load failed",
    "timeout",
    "err_internet_disconnected",
    "fetch failed",
  ].some((needle) => message.includes(needle));
}

function shortReceiptNumber(value) {
  const text = String(value || "");
  const match = text.match(/(\d+)[^\d]*(\d+)$/);
  if (match) return `${match[1]}-${match[2]}`;
  return text.slice(-8) || text;
}

function buildReceiptText({
  receiptSettings,
  order,
  cart,
  diningOptionName,
  payment,
  customer,
  subtotal,
  discount,
  total,
  voucher,
  appliedDiscount,
  printedAt,
  copyLabel,
  store,
  cashierName,
  cashTendered = null,
  changeDue = null,
}) {
  const rs = receiptSettings || {};
  const lines = [];

  const header = (rs.header_text || "").trim();
  const footer = (rs.footer_text || "").trim();
  const branchName = store?.store_name || store?.name || store?.branch_name || "Pasong Tamo";
  const businessName = store?.business_name || "Juja Brew & Bites";
  const receiptTitle = store?.receipt_title || `${branchName}`;
  const address = store?.address || "36D Visayas Ave., Pasong Tamo, Quezon City";
  const receiptId = order.receipt_number || order.order_number || order.id;
  const dining = bookingReceiptLabel({ ...order, description: diningOptionName || order.dining_option || order.order_type || "-" });
  const employee = cashierName || order.cashier_name || "Owner";
  const posName = `Cashier - ${branchName}`;
  const paidBy = payment || order.payment_method || "QRPH";
  const isCashPayment = normalizePaymentMethodName(paidBy) === "Cash";
  const storedCashTendered = order?.source_metadata?.cash_tendered;
  const storedCashChange = order?.source_metadata?.cash_change;
  const cashTenderedValue = cashTendered ?? storedCashTendered;
  const cashChangeValue = changeDue ?? storedCashChange;
  const showCashTenderDetails = (isCashPayment || ((order?.source_metadata?.gc_codes?.length > 0 || order?.source_metadata?.legacy_gc_serials?.length > 0 || order?.source_metadata?.booking_id) && Number(cashTenderedValue) > 0))
    && cashTenderedValue !== null
    && cashTenderedValue !== undefined
    && cashTenderedValue !== ""
    && Number.isFinite(Number(cashTenderedValue));
  const subtotalValue = Number(order?.source_metadata?.reservation_bill_subtotal ?? subtotal ?? 0);
  const discountValue = Number(discount || 0);
  const totalValue = Number(order?.source_metadata?.reservation_bill_total ?? total ?? subtotalValue - discountValue);
  const customerName = customerDisplayName(customer);
  const customerPhone = customerDisplayPhone(customer);
  const pointsEarned = receiptPointsEarned({ ...order, dining_option: order?.dining_option || diningOptionName });
  const availablePoints = customerName
    ? Number(Number(order?.receipt_points_balance ?? customerAvailablePoints(customer)).toFixed(2))
    : 0;

  lines.push(centerReceiptText(businessName));
  lines.push(centerReceiptText(header || receiptTitle));
  splitReceiptText(address, RECEIPT_COLUMNS).forEach((line) => lines.push(centerReceiptText(line)));
  lines.push(receiptLine());
  if (copyLabel) lines.push(centerReceiptText(copyLabel));
  lines.push(centerReceiptText(receiptAmount(totalValue)));
  lines.push(centerReceiptText("Total"));
  lines.push(receiptLine());

  if (rs.show_order_number !== false) lines.push(`Order: ${receiptId}`);
  if (rs.show_cashier !== false) lines.push(`Employee: ${employee}`);
  if (rs.show_store_name !== false) lines.push(`POS: ${posName}`);
  lines.push(receiptLine());

  if (customerName) {
    lines.push(`Customer: ${customerName}`);
    if (customerPhone) lines.push(customerPhone);
    lines.push(receiptLine());
  }

  lines.push(String(dining).toUpperCase());
  lines.push(receiptLine());

  if (voucher?.code) {
    lines.push(`Voucher: ${voucher.code}`);
    const voucherRewardText = displayVoucherRewardText(voucher);
    if (voucherRewardText) {
      splitReceiptText(voucherRewardText, RECEIPT_COLUMNS).forEach((line) => lines.push(`  ${line}`));
    }
  }
  if (appliedDiscount?.name) {
    lines.push(`Discount: ${appliedDiscount.name}${appliedDiscount.manual_label ? ` (${appliedDiscount.manual_label})` : ""}`);
  }
  if (voucher?.code || appliedDiscount?.name) lines.push(receiptLine());

  reservationReceiptItems(order, cart).forEach((x) => {
    const quantity = Number(x.quantity || 1);
    const unitPrice = Number(x.unitPrice || 0);
    const lineTotal = unitPrice * quantity;
    const itemDiscount = lineDiscountAmount(x);
    const netLineTotal = Math.max(0, lineTotal - itemDiscount);
    const nameLines = splitReceiptText(x.name || "Item", RECEIPT_COLUMNS - 12);
    lines.push(receiptPair(nameLines[0], receiptAmount(netLineTotal)));
    nameLines.slice(1).forEach((line) => lines.push(line));
    lines.push(`${quantity} x ${receiptAmount(unitPrice)}`);
    const optionLines = selectedOptionReceiptLines(x);
    const instructions = normalizeLabelLine(x.instructions || x.specialInstructions || x.special_instructions || "");
    optionLines.forEach((optionLine) => {
      splitReceiptText(optionLine, RECEIPT_COLUMNS).forEach((line) => lines.push(`  ${line}`));
    });
    if (instructions) splitReceiptText(`Note: ${instructions}`, RECEIPT_COLUMNS).forEach((line) => lines.push(`  ${line}`));
    if (itemDiscount > 0) lines.push(receiptPair("  Item discount", `-${receiptAmount(itemDiscount)}`));
  });
  lines.push(receiptLine());
  if (customerName || excludesFunctionRoomLoyalty({ ...order, dining_option: order?.dining_option || diningOptionName })) {
    lines.push(receiptPair("Points earned", pointsEarned.toFixed(2)));
    if (customerName) lines.push(receiptPair("Points balance", availablePoints.toFixed(2)));
    lines.push(receiptLine());
  }
  if (discountValue > 0) {
    lines.push(receiptPair("Subtotal", receiptAmount(subtotalValue)));
    lines.push(receiptPair("Discount", `-${receiptAmount(discountValue)}`));
  }
  lines.push(receiptPair("Total", receiptAmount(totalValue)));
  if (Number(order?.source_metadata?.reservation_advance_total ?? order?.source_metadata?.reservation_credit ?? 0) > 0) {
    if (Number(order.source_metadata.reservation_excess_refund || 0) > 0) {
      lines.push(receiptPair("Advance payment", receiptAmount(order.source_metadata.reservation_advance_total)));
      lines.push(receiptPair("Cash returned", receiptAmount(order.source_metadata.reservation_excess_refund)));
    }
    lines.push(receiptPair("Reservation fee applied", receiptAmount(order.source_metadata.reservation_credit)));
    lines.push(receiptPair("Collected this bill", receiptAmount(order.source_metadata.reservation_remaining_collected)));
    lines.push("Booking: " + (order.source_metadata.reservation_booking_name || order.customer_name || "Customer name unavailable"));
  }
  if (rs.show_payment_type !== false) {
    if (order?.source_metadata?.booking_id) {
      for (const entry of order.source_metadata.payment_splits || []) {
        if (entry.method !== "Reservation Fee Applied") lines.push(receiptPair(entry.method, receiptAmount(entry.amount)));
      }
    } else lines.push(receiptPair(paidBy, receiptAmount(totalValue)));
  }
  if (order?.source_metadata?.transaction_kind === "booking_reservation_fee") {
    lines.push("Booking: " + (reservationBookingName(order) || "Function Room"));
    lines.push("Voucher: " + order.source_metadata.reservation_voucher_code);
  }
  for (const code of order?.source_metadata?.gc_codes || []) lines.push(`e-GC: ${code}`);
  for (const serial of order?.source_metadata?.legacy_gc_serials || []) lines.push(...splitReceiptText(`Physical GC: ${serial} · P100.00`));
  if (showCashTenderDetails) {
    lines.push(receiptPair("Cash tendered", receiptAmount(cashTenderedValue)));
    lines.push(receiptPair("Change", receiptAmount(Math.max(0, Number(cashChangeValue ?? Number(cashTenderedValue) - totalValue)))));
  }
  lines.push(receiptLine());

  lines.push(centerReceiptText("THIS IS NOT VALID"));
  lines.push(centerReceiptText("FOR CLAIM OF INPUT TAX"));
  lines.push(centerReceiptText("For Orders: 0939 9228383"));

  if (footer) {
    lines.push("");
    splitReceiptText(footer, RECEIPT_COLUMNS).forEach((line) => lines.push(centerReceiptText(line)));
  }

  lines.push("");
  lines.push(receiptPair(rs.show_datetime === false ? "" : formatReceiptFooterDate(printedAt || new Date()), `N° ${shortReceiptNumber(receiptId)}`));

  return lines.join("\n");
}

function buildOrderSlipText({ orderId, cart, diningOptionName, customerName, total, printedAt, slipTitle = "ORDER SLIP" }) {
  const customer = normalizeLabelLine(customerName);
  const lines = [
    centerReceiptText(slipTitle),
    ...(customer ? [centerReceiptText(customer)] : []),
    receiptLine(),
    `Order: ${orderId || "-"}`,
    `Dining: ${normalizeLabelLine(diningOptionName || "POS ORDER").toUpperCase()}`,
  ];
  lines.push(receiptLine());

  (cart || []).forEach((x) => {
    const quantity = Number(x.quantity || x.qty || 1);
    const name = normalizeLabelLine(x.name || "Item");
    splitReceiptText(`${quantity}x ${name}`, RECEIPT_COLUMNS).forEach((line) => lines.push(line));

    const variants = normalizeLabelLine(x.variantDetails || "");
    const instructions = normalizeLabelLine(x.instructions || x.specialInstructions || x.special_instructions || "");
    if (variants) splitReceiptText(variants, RECEIPT_COLUMNS).forEach((line) => lines.push(`  ${line}`));
    if (instructions) splitReceiptText(`Note: ${instructions}`, RECEIPT_COLUMNS).forEach((line) => lines.push(`  ${line}`));
  });

  lines.push(receiptLine());
  lines.push(receiptPair("Printed", formatReceiptFooterDate(printedAt || new Date())));
  return lines.join("\n");
}

function buildBillText({ receiptSettings, orderId, cart, diningOptionName, customerName, subtotal, discount, total, printedAt, store, appliedDiscount, reservationCredit = 0 }) {
  const rs = receiptSettings || {};
  const header = (rs.header_text || "").trim();
  const branchName = store?.store_name || store?.name || store?.branch_name || "Pasong Tamo";
  const businessName = store?.business_name || "Juja Brew & Bites";
  const receiptTitle = store?.receipt_title || `${branchName}`;
  const address = store?.address || "36D Visayas Ave., Pasong Tamo, Quezon City";
  const subtotalValue = Number(subtotal || 0);
  const discountValue = Number(discount || 0);
  const totalValue = Number(total ?? Math.max(0, subtotalValue - discountValue));
  const lines = [];
  lines.push(centerReceiptText(businessName));
  lines.push(centerReceiptText(header || receiptTitle));
  splitReceiptText(address, RECEIPT_COLUMNS).forEach((line) => lines.push(centerReceiptText(line)));
  lines.push(receiptLine());
  lines.push(centerReceiptText("BILL"));
  lines.push(receiptLine());
  lines.push(`Order: ${orderId || "-"}`);
  lines.push(`Dining: ${normalizeLabelLine(diningOptionName || "POS ORDER")}`);
  const customer = normalizeLabelLine(customerName);
  if (customer) lines.push(`Customer: ${customer}`);
  lines.push(receiptLine());
  if (appliedDiscount?.name) {
    lines.push(`Discount: ${appliedDiscount.name}${appliedDiscount.manual_label ? ` (${appliedDiscount.manual_label})` : ""}`);
    lines.push(receiptLine());
  }

  (cart || []).forEach((x) => {
    const quantity = Number(x.quantity || x.qty || 1);
    const unitPrice = Number(x.price ?? x.unitPrice ?? x.unit_price ?? 0);
    const lineTotal = lineNetAmount({ ...x, unitPrice, quantity });
    const itemDiscount = lineDiscountAmount({ ...x, unitPrice, quantity });
    const nameLines = splitReceiptText(normalizeLabelLine(x.name || "Item"), RECEIPT_COLUMNS - 12);
    lines.push(receiptPair(nameLines[0], receiptAmount(lineTotal)));
    nameLines.slice(1).forEach((line) => lines.push(line));
    lines.push(`${quantity} x ${receiptAmount(unitPrice)}`);
    const optionLines = selectedOptionReceiptLines(x);
    const instructions = normalizeLabelLine(x.instructions || x.specialInstructions || x.special_instructions || "");
    optionLines.forEach((optionLine) => {
      splitReceiptText(optionLine, RECEIPT_COLUMNS).forEach((line) => lines.push(`  ${line}`));
    });
    if (instructions) splitReceiptText(`Note: ${instructions}`, RECEIPT_COLUMNS).forEach((line) => lines.push(`  ${line}`));
    if (itemDiscount > 0) lines.push(receiptPair("  Item discount", `-${receiptAmount(itemDiscount)}`));
    if (x.appliedVoucher?.code) {
      lines.push(`  Voucher: ${x.appliedVoucher.code}`);
      const voucherRewardText = displayVoucherRewardText(x.appliedVoucher);
      if (voucherRewardText) {
        splitReceiptText(voucherRewardText, RECEIPT_COLUMNS - 2).forEach((line) => lines.push(`  ${line}`));
      }
    }
  });

  lines.push(receiptLine());
  if (discountValue > 0) {
    lines.push(receiptPair("Subtotal", receiptAmount(subtotalValue)));
    lines.push(receiptPair("Discount", `-${receiptAmount(discountValue)}`));
  }
  if (reservationCredit > 0) {
    lines.push(receiptPair("Bill Total", receiptAmount(totalValue)));
    lines.push(receiptPair("Reservation fee credit", `-${receiptAmount(reservationCredit)}`));
  }
  lines.push(receiptPair("Total Due", receiptAmount(Math.max(0, totalValue - reservationCredit))));
  lines.push(receiptLine());
  lines.push(receiptPair("Printed", formatReceiptFooterDate(printedAt || new Date())));
  return lines.join("\n");
}

function buildCashBreakdownReportText({ store, cashierName, denominations, expectedCash, printedAt }) {
  const branchName = store?.store_name || store?.name || store?.branch_name || "Store";
  const totalCash = SHIFT_DENOMINATIONS.reduce((sum, denom) => sum + denom * Number(denominations?.[denom] || 0), 0);
  const hasExpectedCash = expectedCash !== undefined && expectedCash !== null && expectedCash !== "";
  const expectedCashValue = hasExpectedCash ? Number(expectedCash || 0) : 0;
  const difference = totalCash - expectedCashValue;
  const lines = [
    centerReceiptText("CASH BREAKDOWN"),
    centerReceiptText(branchName),
    receiptLine(),
    receiptPair("Printed", formatReceiptFooterDate(printedAt || new Date())),
    receiptPair("Cashier", normalizeLabelLine(cashierName || "Operator")),
    receiptLine(),
  ];

  SHIFT_DENOMINATIONS.forEach((denom) => {
    const count = Number(denominations?.[denom] || 0);
    if (count > 0) lines.push(receiptPair(`${receiptAmount(denom)} x ${count}`, receiptAmount(denom * count)));
  });

  if (!lines.some((line) => line.includes(" x "))) lines.push(centerReceiptText("No cash count entered"));
  lines.push(receiptLine());
  lines.push(receiptPair("Total cash", receiptAmount(totalCash)));
  if (hasExpectedCash) {
    lines.push(receiptPair("Expected cash", receiptAmount(expectedCashValue)));
    lines.push(receiptPair("Difference", `${difference < 0 ? "-" : ""}${receiptAmount(Math.abs(difference))}`));
  }
  return lines.join("\n");
}

function buildEndDayReportText({ store, cashierName, startingCash, actualCash, denominations, summary, printedAt, shiftDateFallback, title = "END DAY SALES REPORT", interim = false }) {
  const branchName = store?.store_name || store?.name || store?.branch_name || "Store";
  const expectedCash = Number(summary?.expectedCash || 0);
  const actualCashValue = Number(actualCash || 0);
  const difference = actualCashValue - expectedCash;
  const lines = [
    centerReceiptText(title),
    centerReceiptText(branchName),
    receiptLine(),
    receiptPair("Shift day", shiftReportDay(summary, shiftDateFallback || printedAt)),
    receiptPair("Printed", formatReceiptFooterDate(printedAt || new Date())),
    receiptPair("Cashier", normalizeLabelLine(cashierName || "Operator")),
    ...(interim && summary?.shiftStartedAt ? [receiptPair("Shift opened", formatReceiptFooterDate(summary.shiftStartedAt))] : []),
    receiptLine(),
    "CASH DRAWER",
    receiptPair("Starting cash", receiptAmount(startingCash || 0)),
    receiptPair("Cash payments", receiptAmount(summary?.cashPayments || 0)),
    receiptPair("e-GC cash collected", receiptAmount(summary?.gcCashCollected || 0)),
    receiptPair("Reservation QRPH collected", receiptAmount(reservationQrphCollected(summary))),
    receiptPair("Reservation cash collected", receiptAmount(summary?.reservationCashCollected || 0)),
    receiptPair("Cash refunds", receiptAmount(summary?.cashRefunds || 0)),
    receiptPair("Expected cash", receiptAmount(expectedCash)),
  ];

  if (!interim) {
    lines.push(receiptPair("Actual cash", receiptAmount(actualCashValue)));
    lines.push(receiptPair("Difference", `${difference < 0 ? "-" : ""}${receiptAmount(Math.abs(difference))}`));
    lines.push(receiptLine(), "CASH BREAKDOWN");
    SHIFT_DENOMINATIONS.forEach((denom) => {
      const count = Number(denominations?.[denom] || 0);
      if (count > 0) lines.push(receiptPair(`${receiptAmount(denom)} x ${count}`, receiptAmount(denom * count)));
    });
  }

  lines.push(receiptLine());
  lines.push("SALES SUMMARY");
  lines.push(receiptPair("Gross sales", receiptAmount(summary?.grossSales || 0)));
  lines.push(receiptPair("Refunds", receiptAmount(summary?.refunds || 0)));
  lines.push(receiptPair("Discounts", receiptAmount(summary?.discounts || 0)));
  (summary?.discountBreakdown || []).forEach((entry) => {
    if (Number(entry?.amount || 0) > 0) lines.push(receiptPair(`  ${entry.label || "Other"}`, receiptAmount(entry.amount)));
  });
  lines.push(receiptPair("Net sales", receiptAmount(summary?.netSales || 0)));
  lines.push(receiptLine());
  Object.entries(summary?.payments || {}).forEach(([label, value]) => {
    lines.push(receiptPair(label, receiptAmount(value || 0)));
  });
  lines.push("");
  lines.push(centerReceiptText(interim ? "SHIFT REMAINS OPEN" : "END OF DAY"));
  return lines.join("\n");
}

function getLineCategoryId(line) {
  return line?.categoryId || line?.category_id || line?.menu_category_id || line?.category?.id || null;
}

function filterItemsByPrinterGroup(cart, categoryIds = [], categoryNames = []) {
  const groupIds = new Set((categoryIds || []).map((id) => String(id)));
  const groupNames = new Set((categoryNames || []).map((name) => String(name || "").trim().toLowerCase()).filter(Boolean));
  if (groupIds.size === 0 && groupNames.size === 0) return [];

  return (cart || []).filter((line) => {
    const categoryId = getLineCategoryId(line);
    const categoryName = String(line.category || line.categoryName || line.category_name || "").trim().toLowerCase();
    return (categoryId && groupIds.has(String(categoryId))) || (categoryName && groupNames.has(categoryName));
  });
}

function filterItemsByBarPrinterGroup(cart, barCategoryIds = [], barCategoryNames = []) {
  return filterItemsByPrinterGroup(cart, barCategoryIds, barCategoryNames);
}

function isActiveKdsKitchenItem(item) {
  return !(
    item?.voided ||
    item?.isVoided ||
    item?.is_voided ||
    item?.kdsCompleted ||
    item?.kds_completed ||
    item?.kitchenCompleted ||
    item?.kitchen_completed ||
    String(item?.status || "").toLowerCase().includes("void") ||
    String(item?.status || "").toLowerCase().includes("refund")
  );
}

function kitchenPrinterGroup(groups = []) {
  const kitchenGroups = (groups || []).filter((group) =>
    group.is_active !== false && (group.key === "kitchen" || String(group.name || "").toLowerCase().includes("kitchen"))
  );
  if (!kitchenGroups.length) return null;
  return {
    categoryIds: [...new Set(kitchenGroups.flatMap((group) => group.categoryIds || []))],
    categoryNames: [...new Set(kitchenGroups.flatMap((group) => group.categoryNames || []))],
  };
}

function normalizeLabelLine(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function parseReceiptSelectedOptions(value) {
  if (Array.isArray(value)) {
    return value
      .map((option) => (option && typeof option === "object" ? option : { name: option }))
      .filter((option) => normalizeLabelLine(option?.name || option?.label || option?.option_name || option?.value));
  }
  if (!value) return [];
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === "object") return Object.entries(parsed).flatMap(([groupName, options]) => {
        const values = Array.isArray(options) ? options : [options];
        return values.map((option) => (
          typeof option === "object"
            ? { ...option, groupName: option.groupName || option.group_name || groupName }
            : { groupName, name: option }
        ));
      });
    } catch {
      return trimmed.split(",").map((name) => ({ name: normalizeLabelLine(name) })).filter((option) => option.name);
    }
  }
  if (typeof value === "object") {
    return Object.entries(value).flatMap(([groupName, options]) => {
      const values = Array.isArray(options) ? options : [options];
      return values.map((option) => (
        typeof option === "object"
          ? { ...option, groupName: option.groupName || option.group_name || groupName }
          : { groupName, name: option }
      ));
    });
  }
  return [];
}

function selectedOptionReceiptLines(item) {
  const selectedOptions = parseReceiptSelectedOptions(item?.selectedOptions || item?.selected_options || item?.options || item?.modifiers);

  if (selectedOptions.length > 0) {
    const grouped = new Map();
    selectedOptions.forEach((option) => {
      const groupName = normalizeLabelLine(option?.groupName || option?.group_name || option?.group || "Options");
      const optionName = normalizeLabelLine(option?.name || option?.label || option?.option_name || option?.value);
      if (!optionName) return;
      if (!grouped.has(groupName)) grouped.set(groupName, []);
      grouped.get(groupName).push(optionName);
    });

    return Array.from(grouped.entries())
      .map(([groupName, optionNames]) => `${groupName}: ${optionNames.join(", ")}`)
      .filter(Boolean);
  }

  const variantDetails = normalizeLabelLine(item?.variantDetails || item?.variant_details || item?.variant || "");
  return variantDetails ? [variantDetails] : [];
}

function receiptItemDisplayLines(item) {
  const lines = selectedOptionReceiptLines(item);
  const instructions = normalizeLabelLine(item?.instructions || item?.note || item?.specialInstructions || item?.special_instructions || "");
  if (instructions) lines.push(`Note: ${instructions}`);
  return lines;
}

function parseMaybeJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function receiptSourceItems(receipt) {
  const metadata = receipt?.source_metadata && typeof receipt.source_metadata === "object" ? receipt.source_metadata : {};
  const candidates = [
    receipt?.items,
    receipt?.web_items,
    receipt?.order_items,
    metadata.items,
    metadata.cart,
    metadata.web_items,
  ];
  for (const candidate of candidates) {
    const parsed = parseMaybeJsonArray(candidate);
    if (parsed.length) return parsed;
  }
  return [];
}

function normalizeReceiptSourceItems(receipt) {
  return reservationReceiptItems(receipt, receiptSourceItems(receipt)).map((item, idx) => {
    const qty = Math.max(1, Number(item.quantity || item.qty || 1));
    const unitPrice = Number(item.unitPrice ?? item.unit_price ?? item.price ?? item.base_price ?? 0);
    const discountAmount = Number(item.discountAmount ?? item.discount_amount ?? item.discount ?? 0);
    const lineTotal = Math.max(0, qty * unitPrice - discountAmount);
    return {
      ...item,
      id: item.id || item.cartItemId || `${receipt?.receipt_number || receipt?.id || "receipt"}-fallback-${idx}`,
      receipt_number: receipt?.receipt_number || receipt?.order_number || String(receipt?.id || ""),
      item: item.item || item.name || item.item_name || "Menu item",
      name: item.name || item.item || item.item_name || "Menu item",
      quantity: qty,
      qty,
      unitPrice,
      price: unitPrice,
      gross_sales: Number(item.gross_sales ?? item.grossSales ?? qty * unitPrice),
      net_sales: Number(item.net_sales ?? item.netSales ?? item.line_total ?? lineTotal),
      line_total: Number(item.line_total ?? item.net_sales ?? item.netSales ?? lineTotal),
      categoryId: item.categoryId || item.category_id || item.menu_category_id || item.category?.id || null,
      category_id: item.category_id || item.categoryId || item.menu_category_id || item.category?.id || null,
      category: item.category || item.categoryName || item.category_name || "",
      categoryName: item.categoryName || item.category_name || item.category || "",
      variantDetails: item.variantDetails || item.variant_details || item.variant || "",
      selectedOptions: item.selectedOptions || item.selected_options || item.options || item.modifiers || [],
      selected_options: item.selected_options || item.selectedOptions || item.options || item.modifiers || [],
      instructions: item.instructions || item.note || item.specialInstructions || item.special_instructions || "",
      discountAmount,
      discount_amount: discountAmount,
      status: item.status || receipt?.status || "Closed",
    };
  });
}

function buildCupLabels({ orderId, cart, diningOptionName, printedAt, storeName = "Juja Brew & Bites", barCategoryIds = [], barCategoryNames = [] }) {
  const barIds = new Set((barCategoryIds || []).map((id) => String(id)));
  const barNames = new Set((barCategoryNames || []).map((name) => String(name || "").trim().toLowerCase()).filter(Boolean));
  if (barIds.size === 0 && barNames.size === 0) return [];

  const labels = [];
  cart.forEach((x) => {
    const categoryId = getLineCategoryId(x);
    const categoryName = String(x.category || x.categoryName || x.category_name || "").trim().toLowerCase();
    const matchesCategory = (categoryId && barIds.has(String(categoryId))) || (categoryName && barNames.has(categoryName));
    if (!matchesCategory) return;

    const dining = normalizeLabelLine(diningOptionName || "POS ORDER").toUpperCase();
    const storeLine = normalizeLabelLine(storeName || "Juja Brew & Bites");
    const itemName = normalizeLabelLine(x.name || "Item");
    const variantLines = normalizeLabelLine(x.variantDetails || "")
      .split(",")
      .map((value) => normalizeLabelLine(value))
      .filter(Boolean);
    const optionLines = selectedOptionReceiptLines(x)
      .flatMap((line) => {
        const cleanLine = normalizeLabelLine(line);
        const valuePart = cleanLine.includes(":") ? cleanLine.split(":").slice(1).join(":") : cleanLine;
        return valuePart.split(",");
      })
      .map((value) => normalizeLabelLine(value))
      .filter((value) => value && !value.toLowerCase().startsWith("note:"));
    const variants = [...new Set([...variantLines, ...optionLines])];
    const instructions = normalizeLabelLine(x.instructions || x.specialInstructions || x.special_instructions || "");
    const footer = normalizeLabelLine(`${formatCupLabelDateTime(printedAt || new Date())}|${shortReceiptNumber(orderId)}`);

    for (let i = 0; i < x.quantity; i++) {
      const lines = [
        storeLine,
        dining,
        itemName,
        ...variants,
      ];
      if (instructions) lines.push(`Note: ${instructions}`);
      lines.push("");
      lines.push(footer);
      labels.push(lines.join("\n"));
    }
  });
  return labels;
}

const peso0 = (n) => `₱${Number(n || 0).toLocaleString("en-PH", { maximumFractionDigits: 0 })}`;
const peso2 = (n) => `₱${Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function printReceiptText(receiptText, opts = {}) {
  const { title = "Receipt", widthMm = THERMAL_PAPER_WIDTH_MM, fontSize = 11, lineHeight = 1.25 } = opts;

  const html = `
<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    @page { size: ${widthMm}mm auto; margin: 0; }
    @media print {
      html, body { width: ${widthMm}mm; margin: 0; padding: 0; }
    }
    body {
      font-family: Arial, sans-serif;
      font-size: ${fontSize}px;
      line-height: ${lineHeight};
      padding: 7px 8px 10px;
      color: #000;
    }
    .logo { display: block; width: 30mm; max-width: 78%; margin: 4px auto 10px; }
    .receipt { white-space: pre-wrap; word-break: break-word; font-family: "Courier New", ui-monospace, monospace; }
  </style>
</head>
<body>
  <img class="logo" src="${RECEIPT_LOGO_URL}" alt="Juja Brew & Bites" />
  <div class="receipt">${String(receiptText || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")}</div>
</body>
</html>`;

  const frame = document.createElement("iframe");
  frame.style.position = "fixed";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";
  frame.style.opacity = "0";
  frame.setAttribute("aria-hidden", "true");

  const cleanup = () => {
    try {
      frame.contentWindow?.removeEventListener("afterprint", cleanup);
    } catch {}
    if (frame.parentNode) frame.parentNode.removeChild(frame);
  };

  frame.onload = () => {
    try {
      frame.contentWindow?.addEventListener("afterprint", cleanup);
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      cleanup();
    }
  };

  document.body.appendChild(frame);
  const doc = frame.contentDocument || frame.contentWindow?.document;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();
  }
}

// ================= MODALS & SYSTEM UI =================

function ModalShell({ open, onClose, title, subtitle, children, z = 120, wide = false }) {
  if (!open) return null;
  return (
    <div
      style={{ zIndex: z }}
      className="fixed inset-0 bg-slate-950/40 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4 animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className={`w-full ${wide ? "max-w-3xl" : "max-w-md"} bg-white rounded-t-3xl md:rounded-3xl p-5 md:p-6 shadow-2xl max-h-[90vh] overflow-y-auto animate-in slide-in-from-bottom-4 duration-300 md:zoom-in-95`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-widest text-slate-400">{title}</p>
            {subtitle ? (
              <h3 className="text-lg font-bold text-slate-800 mt-0.5 truncate">{subtitle}</h3>
            ) : null}
          </div>
          <button
            onClick={onClose}
            className="w-9 h-9 rounded-full bg-slate-50 hover:bg-slate-100 flex items-center justify-center text-slate-500 font-semibold"
            aria-label="Close"
          >
            ✕
          </button>
        </div>
        <div className="mt-4">{children}</div>
      </div>
    </div>
  );
}

function CustomerAccountDetailsModal({ open, onClose, customer }) {
  const name = customerDisplayName(customer) || "Customer Account";
  const phone = customerDisplayPhone(customer) || "-";
  const code = customerDisplayCode(customer) || "-";
  const address = customerField(customer, ["city", "City", "address", "Address", "city_address", "City Address"], "-");
  const birthday = customerField(customer, ["birthday", "Birthday", "birthdate", "Birthdate", "Note", "note"], "-");
  const firstVisit = customerField(customer, ["First visit", "first_visit", "firstVisit"], "");
  const lastVisit = customerField(customer, ["Last visit", "last_visit", "lastVisit"], "");
  const visits = Number(customerField(customer, ["Total visits", "total_visits", "visits"], 0));
  const totalSpent = Number(customerField(customer, ["Total spent", "total_spent", "spent"], 0));
  const pointsBalance = customerPointsBalance(customer);
  const availablePoints = customerAvailablePoints(customer);

  return (
    <ModalShell open={open} onClose={onClose} title="Customer Account" subtitle={name} z={145}>
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="px-5 py-5 text-slate-900">
          <h3 className="text-center text-xl font-semibold tracking-tight">{name}</h3>
          <div className="mt-5 space-y-4 text-[12px] text-slate-800">
            {[
              { icon: Phone, value: phone },
              { icon: MapPin, value: address },
              { icon: Barcode, value: code },
              { icon: MessageSquare, value: birthday },
            ].map(({ icon: Icon, value }, index) => (
              <div key={`${value}-${index}`} className="grid grid-cols-[20px_1fr] items-center gap-4">
                <Icon className="h-4 w-4 text-slate-500" />
                <span className="leading-snug">{value}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-x-6 gap-y-5 border-t border-slate-200 bg-slate-50 px-5 py-5 text-[12px] text-slate-900">
          {[
            { icon: CalendarDays, value: formatCustomerDate(firstVisit), label: "First visit" },
            { icon: CalendarDays, value: formatCustomerDateTime(lastVisit), label: "Last visit" },
            { icon: ShoppingBasket, value: visits.toLocaleString("en-PH"), label: "Visits" },
            { icon: DollarSign, value: peso2(totalSpent), label: "Total spent" },
            { icon: Star, value: pointsBalance.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }), label: "Points balance" },
            { icon: Star, value: availablePoints.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }), label: "Available points" },
          ].map(({ icon: Icon, value, label }) => (
            <div key={label} className="grid grid-cols-[22px_1fr] gap-3">
              <Icon className="mt-0.5 h-4 w-4 text-slate-500" />
              <div>
                <p className="font-semibold leading-tight text-slate-950">{value}</p>
                <p className="mt-0.5 text-[11px] leading-tight text-slate-500">{label}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </ModalShell>
  );
}

function Toast({ toast, onClose }) {
  if (!toast) return null;
  const tone =
    toast.type === "success"
      ? "bg-green-600"
      : toast.type === "error"
      ? "bg-red-600"
      : toast.type === "warn"
      ? "bg-orange-600"
      : "bg-slate-700";

  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[150] px-4 w-full max-w-md">
      <div className={`${tone} text-white rounded-2xl shadow-2xl px-4 py-3 flex items-start gap-3 w-full animate-in fade-in slide-in-from-top-4`}>
        <div className="text-sm leading-snug flex-1">
          <div className="font-bold">{toast.title || "Notice"}</div>
          {toast.message ? <div className="text-white/90 text-xs mt-0.5">{toast.message}</div> : null}
        </div>
        <button
          onClick={onClose}
          className="w-7 h-7 rounded-lg bg-white/10 hover:bg-white/15 flex items-center justify-center font-bold text-xs"
          aria-label="Close toast"
        >
          ✕
        </button>
      </div>
    </div>
  );
}

const PENDING_WEB_STATUSES = ["pending", "scheduled", "Pending", "Scheduled"];
const READY_WEB_STATUSES = ["accepted", "preparing", "ready", "Accepted", "Preparing", "Ready"];
const TARGET_WEB_STATUSES = [...PENDING_WEB_STATUSES, ...READY_WEB_STATUSES];
const CLOSED_WEB_STATUSES = new Set(["completed", "delivered", "paid", "cancelled", "canceled", "rejected", "refunded", "voided"]);
const ACTIVE_VOUCHER_STATUSES = ["active", "available"];
const calcLoyaltyPoints = (amount) => Number(((Number(amount) || 0) * 0.04).toFixed(2));
const SHIFT_DENOMINATIONS = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
const POS_RECEIPT_HISTORY_DAYS = 15;

const getWebOrderStoreId = (order) => order?.store_id || order?.branch_id || null;
const buildStoreOrderFilter = (storeId) => `store_id.eq.${storeId},branch_id.eq.${storeId}`;
const isClosedOrChargedWebOrder = (order) => {
  if (String(order?.receipt_number || "").trim()) return true;
  return [order?.status, order?.order_status]
    .map((status) => String(status || "").toLowerCase())
    .some((status) => CLOSED_WEB_STATUSES.has(status));
};
const isScheduledWebOrder = (order) => {
  const status = String(order?.status || order?.order_status || "").toLowerCase();
  if (status === "scheduled") return true;
  if (!order?.scheduled_for) return false;
  const scheduledAt = new Date(order.scheduled_for).getTime();
  return Number.isFinite(scheduledAt) && scheduledAt > Date.now() + 30 * 60 * 1000;
};

function playPosAlertSound() {
  if (typeof window === "undefined") return;
  const audio = new Audio("/sound/notification.mp3");
  audio.volume = 0.95;
  audio.play().catch(() => playGeneratedPosTone());
}

function playGeneratedPosTone() {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.22, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.65);
    gain.connect(ctx.destination);

    [740, 988, 740].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      osc.type = "square";
      osc.frequency.setValueAtTime(freq, ctx.currentTime + idx * 0.16);
      osc.connect(gain);
      osc.start(ctx.currentTime + idx * 0.16);
      osc.stop(ctx.currentTime + idx * 0.16 + 0.12);
    });
    setTimeout(() => ctx.close(), 800);
  } catch (err) {
    console.warn("POS alert sound skipped:", err);
  }
}

function ConfirmModal({ open, title, message, confirmText = "Confirm", cancelText = "Cancel", onConfirm, onCancel }) {
  return (
    <ModalShell open={open} onClose={onCancel} title="Confirmation" subtitle={title} z={140}>
      <p className="text-sm font-medium text-slate-600 leading-relaxed">{message}</p>
      <div className="grid grid-cols-2 gap-3 mt-5 pt-4 border-t border-slate-100">
        <button
          onClick={onCancel}
          className="w-full py-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-600 text-xs font-bold active:scale-95 transition"
        >
          {cancelText}
        </button>
        <button
          onClick={onConfirm}
          className="w-full py-3 rounded-xl bg-[#FC687D] text-white text-xs font-bold active:scale-95 transition shadow-sm"
        >
          {confirmText}
        </button>
      </div>
    </ModalShell>
  );
}

function PrinterPermissionModal({ open, roleLabel, onAllow, onCancel }) {
  return (
    <ModalShell open={open} onClose={onCancel} title="Printer Permission" subtitle={`Connect ${roleLabel || "Bluetooth Printer"}`} z={180}>
      <div className="space-y-4">
        <div className="rounded-2xl border border-cyan-100 bg-cyan-50 p-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white text-cyan-700 shadow-sm">
              <Printer size={20} />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-900">Bluetooth permission is required.</p>
              <p className="mt-1 text-xs font-medium leading-relaxed text-slate-600">
                Select the paired thermal printer in the next browser popup, then allow the connection so POS can print to this printer.
              </p>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs font-semibold leading-relaxed text-slate-600">
          Use Chrome or Edge on HTTPS or localhost. Keep the printer powered on and near this device before continuing.
        </div>

        <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-4">
          <button
            type="button"
            onClick={onCancel}
            className="h-12 rounded-xl border border-slate-200 bg-white text-xs font-black uppercase tracking-wider text-slate-700 transition hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onAllow}
            className="h-12 rounded-xl bg-cyan-700 text-xs font-black uppercase tracking-wider text-white shadow-lg shadow-cyan-700/20 transition hover:bg-cyan-800 active:scale-[0.98]"
          >
            Allow & Select
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

async function requestScannerCameraAccess() {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera access is not available in this browser. Use HTTPS or the installed POS app.");
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: "environment" } },
  });
  stream.getTracks().forEach((track) => track.stop());
}

function BarcodeScannerModal({ open, onClose, onResult }) {
  const [step, setStep] = useState("intro");
  const [errMsg, setErrMsg] = useState("");
  const scannerRef = useRef(null);

  function stopScanner() {
    const s = scannerRef.current;
    scannerRef.current = null;
    try {
      if (s?.stop) s.stop().catch?.(() => {});
      if (s?.clear) s.clear();
    } catch {}
    const el = typeof window !== "undefined" ? document.getElementById("pos-scan-area") : null;
    if (el) el.innerHTML = "";
  }

  useEffect(() => {
    if (!open) return;
    const seen = typeof window !== "undefined" && localStorage.getItem("pos_scanner_seen") === "1";
    setStep(seen ? "scanning" : "intro");
    setErrMsg("");
    return () => stopScanner();
  }, [open]);

  async function startScanner() {
    setErrMsg("");
    try {
      if (typeof window !== "undefined") localStorage.setItem("pos_scanner_seen", "1");
      await requestScannerCameraAccess();
      const mod = await import("html5-qrcode");
      const { Html5Qrcode } = mod;

      setStep("scanning");
      setTimeout(() => {
        const el = document.getElementById("pos-scan-area");
        if (!el) return;
        el.innerHTML = "";

        const scanner = new Html5Qrcode("pos-scan-area");
        const config = { fps: 10, qrbox: { width: 240, height: 240 } };
        const onScanSuccess = (decodedText) => {
            stopScanner();
            onResult(decodedText);
            onClose();
        };

        scannerRef.current = scanner;
        scanner
          .start({ facingMode: { exact: "environment" } }, config, onScanSuccess, () => {})
          .catch(() => scanner.start({ facingMode: "environment" }, config, onScanSuccess, () => {}))
          .catch((scanError) => {
            scannerRef.current = null;
            setErrMsg(scanError?.message || "Unable to start the back camera scanner.");
          });
      }, 50);
    } catch (e) {
      setErrMsg(e?.message || "Unable to start camera scanner. Allow camera access, then try again.");
    }
  }

  return (
    <ModalShell open={open} onClose={() => { stopScanner(); onClose(); }} title="Barcode Scanner" subtitle="Scan code" z={145}>
      <p className="text-xs text-slate-500 font-medium">Scan customer code or item SKU. Camera permissions are required.</p>
      {step === "intro" && (
        <div className="mt-4 border border-slate-200 rounded-xl p-4 bg-slate-50">
          <p className="text-sm font-bold text-slate-800">Camera Access Requested</p>
          <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">Tap start below and grant permission to activate the live layout scanning lens window.</p>
          <button
            onClick={startScanner}
            className="w-full mt-4 h-11 rounded-xl bg-[#FC687D] text-white text-xs font-bold uppercase tracking-wider"
          >
            Start Scanner
          </button>
        </div>
      )}
      {step === "scanning" && (
        <div className="mt-4">
          {errMsg && <div className="mb-3 text-xs text-red-600 bg-red-50 border border-red-200 rounded-xl p-3 font-semibold">{errMsg}</div>}
          <div id="pos-scan-area" className="rounded-xl overflow-hidden border border-slate-200 shadow-inner" />
          <button
            onClick={() => { stopScanner(); onClose(); }}
            className="w-full mt-4 h-11 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold uppercase tracking-wider"
          >
            Cancel
          </button>
        </div>
      )}
    </ModalShell>
  );
}

function isVoidedLine(line) {
  const status = String(line?.status || line?.item_status || "").toLowerCase();
  return Boolean(line?.voided || line?.isVoided || line?.is_voided || status.includes("void") || status.includes("refund"));
}

function SavedTicketsModal({
  open,
  onClose,
  tickets,
  bookingRows = [],
  onSelect,
  onRefresh,
  onVoid,
  onVoidItem,
  onReprintOrderSlip,
  onReprintCupLabels,
  reprintingSavedTicket = null,
  auditLogs = [],
  auditLoading = false,
  onRefreshAudit,
  mode = "resume",
}) {
  const [selectedTicketId, setSelectedTicketId] = useState(null);
  const [showAuditHistory, setShowAuditHistory] = useState(false);
  const selectedTicket = useMemo(
    () => tickets.find((ticket) => String(ticket.id) === String(selectedTicketId)) || null,
    [tickets, selectedTicketId]
  );

  useEffect(() => {
    if (!open) {
      setSelectedTicketId(null);
      setShowAuditHistory(false);
    }
  }, [open]);

  const selectedActiveItems = useMemo(
    () => (selectedTicket?.items || []).filter((line) => !isVoidedLine(line)),
    [selectedTicket]
  );

  return (
    <>
      <ModalShell open={open} onClose={onClose} title="Saved Tickets" subtitle={mode === "move" ? "Move Items" : "Resume"} z={145}>
        <div className="flex flex-wrap gap-2 mb-3">
          <button
            onClick={showAuditHistory ? onRefreshAudit : onRefresh}
            className="px-4 h-9 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-100 transition"
          >
            ↻ Refresh {showAuditHistory ? "History" : "List"}
          </button>
          <button
            type="button"
            onClick={async () => {
              const next = !showAuditHistory;
              setShowAuditHistory(next);
              setSelectedTicketId(null);
              if (next) await onRefreshAudit?.();
            }}
            className={`px-4 h-9 rounded-xl border text-xs font-bold transition ${showAuditHistory ? "border-red-200 bg-red-50 text-red-700" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}
          >
            {showAuditHistory ? "Show Active Tickets" : "View Audit History"}
          </button>
        </div>
        {showAuditHistory ? (
          auditLoading ? (
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 text-xs font-medium">Loading POS audit history…</div>
          ) : auditLogs.length === 0 ? (
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 text-xs font-medium">No POS audit history found for this store.</div>
          ) : (
            <div className="space-y-2 max-h-[55vh] overflow-y-auto pr-1">
              {auditLogs.map((log) => {
                const actionLabel = log.action === "item_voided"
                  ? "Item voided"
                  : log.action === "item_added"
                    ? "Cart item added"
                    : log.action === "item_removed"
                      ? "Cart item removed"
                      : log.action === "ticket_voided"
                        ? "Ticket voided"
                        : log.action === "ticket_items_changed"
                          ? "Ticket items changed"
                          : "Ticket deleted";
                const isAddition = log.action === "item_added";
                const isMutation = log.action === "ticket_items_changed";
                return (
                  <div key={log.id} className={`rounded-xl border p-3 ${isAddition ? "border-emerald-100 bg-emerald-50/60" : isMutation ? "border-amber-100 bg-amber-50/60" : "border-red-100 bg-red-50/60"}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className={`text-xs font-black uppercase tracking-wide ${isAddition ? "text-emerald-700" : isMutation ? "text-amber-700" : "text-red-700"}`}>{actionLabel}</p>
                        <p className="mt-1 truncate text-sm font-bold text-slate-800">{bookingDisplayLabel(log.order_type || log.ticket_name || "Saved Ticket", bookingRows, { ...log.ticket_snapshot, ticket_name: log.ticket_name })}</p>
                        {log.item_name && <p className="mt-0.5 text-xs font-semibold text-slate-700">Item: {log.item_name}</p>}
                      </div>
                      <span className="shrink-0 text-[10px] font-semibold text-slate-500">{formatReceiptDateTime(log.created_at)} PHT</span>
                    </div>
                    <p className="mt-2 text-xs text-slate-600"><span className="font-bold">Staff:</span> {log.actor_name || "Unknown staff account"}</p>
                    <p className="mt-1 text-xs text-slate-600"><span className="font-bold">Reason:</span> {log.reason || "No reason supplied; direct mutation captured by audit trigger."}</p>
                    <p className="mt-1 break-all text-[10px] text-slate-400">Ticket ID: {log.ticket_id}</p>
                  </div>
                );
              })}
            </div>
          )
        ) : tickets.length === 0 ? (
          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 text-xs font-medium">No parked orders located.</div>
        ) : (
          <div className="space-y-2 max-h-[45vh] overflow-y-auto pr-1">
            {tickets.map((t) => {
              const activeItems = (t.items || []).filter((line) => !isVoidedLine(line));
              return (
                <div key={t.id} className="p-3.5 border rounded-xl bg-white shadow-sm hover:border-cyan-200 transition">
                  <div className="flex justify-between items-start gap-3">
                    <button
                      type="button"
                      onClick={() => setSelectedTicketId(t.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="font-bold text-slate-800 text-sm truncate">{bookingDisplayLabel(t.order_type || t.ticket_name, bookingRows, t)}</p>
                      <p className="text-xs text-slate-500 mt-0.5">Active lines: {activeItems.length} / {(t.items || []).length} • <span className="font-bold text-slate-700">{peso0(t.total_amount)}</span></p>
                      <p className="text-[11px] font-medium text-slate-500 mt-1 truncate">Client: {t._customerName || "Walk-in"}</p>
                      <div className="mt-2 space-y-0.5 text-[10px] font-medium text-slate-500">
                        <p><span className="font-bold text-slate-600">Created:</span> {formatReceiptDateTime(t.created_at)} PHT</p>
                        <p><span className="font-bold text-slate-600">Last updated:</span> {formatReceiptDateTime(t.updated_at || t.created_at)} PHT</p>
                      </div>
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedTicketId(t.id)}
                    disabled={activeItems.length === 0}
                    className="mt-3 w-full text-center h-9 rounded-lg bg-slate-50 hover:bg-cyan-50 hover:text-cyan-700 text-xs font-bold text-slate-700 transition disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                  >
                    View Order List
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <button
          onClick={onClose}
          className="w-full mt-4 h-11 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold uppercase tracking-wider"
        >
          Close
        </button>
      </ModalShell>

      <ModalShell
        open={Boolean(selectedTicket)}
        onClose={() => setSelectedTicketId(null)}
        title={bookingDisplayLabel(selectedTicket?.order_type || selectedTicket?.ticket_name || "Saved Ticket", bookingRows, selectedTicket || {})}
        subtitle={`${selectedTicket?._customerName || "Walk-in"} • ${peso0(selectedTicket?.total_amount || 0)}`}
        z={155}
      >
        <div className="mb-3 grid grid-cols-1 gap-1 rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] font-medium text-slate-600 sm:grid-cols-2">
          <p><span className="font-bold text-slate-700">Created:</span> {selectedTicket ? formatReceiptDateTime(selectedTicket.created_at) : ""} PHT</p>
          <p><span className="font-bold text-slate-700">Last updated:</span> {selectedTicket ? formatReceiptDateTime(selectedTicket.updated_at || selectedTicket.created_at) : ""} PHT</p>
        </div>
        <div className="space-y-2 max-h-[55vh] overflow-y-auto pr-1">
          {mode === "resume" && <div className="mb-3 grid grid-cols-2 gap-2">
            <button type="button" disabled={Boolean(reprintingSavedTicket) || selectedActiveItems.length === 0}
              onClick={() => onReprintOrderSlip(selectedTicket)} className="min-h-11 rounded-lg border px-2 text-xs font-bold disabled:opacity-40">
              {reprintingSavedTicket === "slip" ? "Printing Slip…" : "Reprint Order Slip"}
            </button>
            <button type="button" disabled={Boolean(reprintingSavedTicket) || selectedActiveItems.length === 0}
              onClick={() => onReprintCupLabels(selectedTicket)} className="min-h-11 rounded-lg border px-2 text-xs font-bold disabled:opacity-40">
              {reprintingSavedTicket === "labels" ? "Printing Labels…" : "Reprint Cup Labels"}
            </button>
          </div>}
          {(selectedTicket?.items || []).map((line, idx) => {
            const voided = isVoidedLine(line);
            const details = receiptItemDisplayLines(line);
            return (
              <div
                key={line.cartItemId || line.id || idx}
                className={`rounded-xl border p-3 text-sm ${voided ? "border-red-200 bg-red-50 text-red-700" : "border-slate-200 bg-white text-slate-800"}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className={`font-bold ${voided ? "line-through decoration-2" : ""}`}>{line.quantity || 1} x {line.name}</p>
                    {details.length > 0 && (
                      <div className="mt-1.5 space-y-0.5">
                        {details.map((detail, detailIndex) => (
                          <p key={`${detail}-${detailIndex}`} className={`text-xs ${voided ? "text-red-600 line-through decoration-2" : "text-slate-500"}`}>
                            {detail}
                          </p>
                        ))}
                      </div>
                    )}
                    <p className={`mt-2 text-xs font-bold ${voided ? "text-red-700 line-through decoration-2" : "text-slate-600"}`}>{peso2(lineNetAmount(line))}</p>
                  </div>
                  {voided ? (
                    <span className="shrink-0 rounded-md bg-red-100 px-2 py-1 text-[10px] font-black uppercase text-red-700">Voided</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onVoidItem(selectedTicket, line, idx)}
                      className="shrink-0 rounded-lg bg-red-50 px-3 py-2 text-[10px] font-black uppercase text-red-600 transition hover:bg-red-100"
                    >
                      Void Item
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="grid grid-cols-3 gap-3 mt-4">
          <button
            type="button"
            onClick={() => setSelectedTicketId(null)}
            className="h-11 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold uppercase tracking-wider"
          >
            Back
          </button>
          <button
            type="button"
            onClick={async () => {
              if (!selectedTicket) return;
              await onVoid(selectedTicket);
              setSelectedTicketId(null);
            }}
            className="h-11 rounded-xl bg-red-50 border border-red-100 text-red-600 text-xs font-bold uppercase tracking-wider transition hover:bg-red-100 hover:text-red-700"
          >
            Void Ticket
          </button>
          <button
            type="button"
            onClick={() => selectedTicket && onSelect(selectedTicket)}
            disabled={selectedActiveItems.length === 0}
            className="h-11 rounded-xl bg-cyan-700 text-white text-xs font-bold uppercase tracking-wider shadow-sm transition hover:bg-cyan-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
          >
            {mode === "move" ? "Move selected lines here" : "Resume This Order"}
          </button>
        </div>
      </ModalShell>
    </>
  );
}

function WebOrdersModal({
  open,
  onClose,
  orders,
  onRefresh,
  onEdit,
  onReady,
  onDelivered,
  onRemoveItem,
  onChangeOrderType,
  changingOrderTypeId,
}) {
  const [selectedOrderId, setSelectedOrderId] = useState(null);
  const [nextOrderType, setNextOrderType] = useState("");
  const [nextDeliveryAddress, setNextDeliveryAddress] = useState("");
  const selectedOrder = useMemo(
    () => orders.find((order) => String(order.id) === String(selectedOrderId)) || null,
    [orders, selectedOrderId]
  );
  useEffect(() => {
    setNextOrderType(webDiningOptionLabel(selectedOrder?.fulfillment_type || selectedOrder?.dining_option).replace("ONLINE: ", ""));
    setNextDeliveryAddress(selectedOrder?.delivery_address || "");
  }, [selectedOrder?.id, selectedOrder?.fulfillment_type, selectedOrder?.dining_option, selectedOrder?.delivery_address]);

  const webOrderPaymentLabel = (order) => {
    const raw =
      order?.payment_method ||
      order?.payment_type ||
      order?.payment_option ||
      order?.paymentOption ||
      order?.payment ||
      order?.source_metadata?.payment_label ||
      "";
    const value = String(raw || "").trim();
    return value || "Not selected";
  };

  useEffect(() => {
    if (!open) setSelectedOrderId(null);
  }, [open]);

  const statusClass = (status) => {
    const s = String(status || "").toLowerCase();
    if (s === "pending") return "bg-amber-50 text-amber-700 border-amber-200";
    if (s === "ready") return "bg-emerald-50 text-emerald-700 border-emerald-200";
    if (s === "completed") return "bg-slate-100 text-slate-600 border-slate-200";
    return "bg-rose-50 text-rose-700 border-rose-200";
  };
  const activeOrders = orders.filter((order) => String(order.status || "").toLowerCase() !== "completed");

  return (
    <>
      <ModalShell open={open} onClose={onClose} title="Web Orders" subtitle="Pending & Accepted" z={145}>
        <div className="flex mb-3">
          <button
            onClick={onRefresh}
            className="px-4 h-9 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-100 transition"
          >
            ↻ Refresh List
          </button>
        </div>
        {activeOrders.length === 0 ? (
          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 text-xs font-medium">
            No pending or accepted web orders located.
          </div>
        ) : (
          <div className="space-y-2 max-h-[52vh] overflow-y-auto pr-1">
            {activeOrders.map((order) => {
              const total = Number(order.total || order.subtotal || 0);

              return (
                <button
                  type="button"
                  key={order.id}
                  onClick={() => setSelectedOrderId(order.id)}
                  className="w-full p-3.5 border rounded-xl bg-white shadow-sm hover:border-cyan-200 hover:bg-cyan-50/30 transition text-left"
                >
                  <div className="flex justify-between items-start gap-3">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-800 text-sm truncate">{order.customer_name || "Web Customer"}</p>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Lines: {(order.items || []).length} • <span className="font-bold text-slate-700">{peso2(total)}</span>
                      </p>
                      <p className="text-[11px] font-medium text-slate-400 mt-1 truncate">
                        {webDiningOptionLabel(order.fulfillment_type || order.dining_option)} {order.fulfillment_time ? `• ${order.fulfillment_time}` : ""}
                      </p>
                      <p className="text-[11px] font-bold text-slate-500 mt-1 truncate">
                        Payment: <span className="text-slate-700">{webOrderPaymentLabel(order)}</span>
                      </p>
                    </div>
                    <span className={`px-2 py-1 rounded-md border text-[10px] font-black uppercase tracking-wider ${statusClass(order.status)}`}>
                      {order.status}
                    </span>
                  </div>
                  <div className="mt-3 h-9 rounded-lg bg-slate-50 text-center text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center justify-center">
                    View Web Order Ticket
                  </div>
                </button>
              );
            })}
          </div>
        )}
        <button
          onClick={onClose}
          className="w-full mt-4 h-11 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold uppercase tracking-wider"
        >
          Close
        </button>
      </ModalShell>

      <ModalShell
        open={Boolean(selectedOrder)}
        onClose={() => setSelectedOrderId(null)}
        title={selectedOrder?.customer_name || "Web Customer"}
        subtitle={`${webDiningOptionLabel(selectedOrder?.fulfillment_type || selectedOrder?.dining_option)} • ${peso2(selectedOrder?.total || selectedOrder?.subtotal || 0)}`}
        z={155}
      >
        {selectedOrder && (() => {
          const status = String(selectedOrder.status || "accepted").toLowerCase();
          const readyDisabled = status === "ready" || status === "completed";
          const deliveredDisabled = status === "completed";
          const orderItems = Array.isArray(selectedOrder.items) ? selectedOrder.items : [];
          const orderTypeLabel = webDiningOptionLabel(selectedOrder.fulfillment_type || selectedOrder.dining_option);
          const isDeliveryOrder = orderTypeLabel === "ONLINE: DELIVERY";
          const contactNumber =
            selectedOrder.customer_contact ||
            selectedOrder.contact_number ||
            selectedOrder.phone ||
            selectedOrder.mobile ||
            "";
          const deliveryAddress = selectedOrder.delivery_address || selectedOrder.address || "";
          return (
            <>
              <div className="mb-4 grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Order Type</p>
                  <p className="mt-1 text-xs font-bold text-slate-800">{orderTypeLabel}</p>
                  {["accepted", "preparing", "ready", ...(selectedOrder.accepted_at ? ["scheduled"] : [])].includes(status) && <div className="mt-2 space-y-2">
                    <select aria-label="Change accepted web order type" value={nextOrderType}
                      disabled={Boolean(changingOrderTypeId)} onChange={event => setNextOrderType(event.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs text-slate-800">
                      <option value="DINE-IN">Dine-in</option>
                      <option value="TAKEOUT">Takeout</option>
                      <option value="DELIVERY">Delivery</option>
                    </select>
                    {nextOrderType === "DELIVERY" && <textarea aria-label="Delivery address" value={nextDeliveryAddress}
                      disabled={Boolean(changingOrderTypeId)} onChange={event => setNextDeliveryAddress(event.target.value)}
                      placeholder="Enter delivery address" rows={3} className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs text-slate-800" />}
                    <p className="text-[10px] text-slate-600">Order total and recorded delivery fees stay unchanged.</p>
                    <button type="button" disabled={Boolean(changingOrderTypeId) || (nextOrderType === "DELIVERY" && !nextDeliveryAddress.trim()) || (`ONLINE: ${nextOrderType}` === orderTypeLabel && (nextOrderType !== "DELIVERY" || nextDeliveryAddress.trim() === (selectedOrder.delivery_address || "")))}
                      onClick={() => onChangeOrderType(selectedOrder, nextOrderType, nextDeliveryAddress)}
                      className="w-full rounded-lg bg-slate-800 px-2 py-2 text-xs font-bold text-white disabled:opacity-40">
                      {changingOrderTypeId === selectedOrder.id ? "Saving…" : "Save order type"}
                    </button>
                  </div>}
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Payment Type</p>
                  <p className="mt-1 text-xs font-bold text-slate-800">{webOrderPaymentLabel(selectedOrder)}</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Total</p>
                  <p className="mt-1 text-xs font-bold text-slate-800">{peso2(selectedOrder.total || selectedOrder.subtotal || 0)}</p>
                </div>
              </div>
              {(contactNumber || (isDeliveryOrder && deliveryAddress)) && (
                <div className="mb-4 grid grid-cols-1 gap-2">
                  {contactNumber && (
                    <div className="rounded-xl border border-cyan-100 bg-cyan-50/70 px-3 py-2">
                      <p className="text-[9px] font-black uppercase tracking-widest text-cyan-700">Contact Number</p>
                      <p className="mt-1 text-xs font-bold text-slate-800">{contactNumber}</p>
                    </div>
                  )}
                  {isDeliveryOrder && deliveryAddress && (
                    <div className="rounded-xl border border-cyan-100 bg-cyan-50/70 px-3 py-2">
                      <p className="text-[9px] font-black uppercase tracking-widest text-cyan-700">Delivery Address</p>
                      <p className="mt-1 text-xs font-bold leading-relaxed text-slate-800">{deliveryAddress}</p>
                    </div>
                  )}
                </div>
              )}
              <div className="grid grid-cols-3 gap-2 mb-4">
                <button
                  type="button"
                  onClick={() => onEdit(selectedOrder)}
                  className="h-10 rounded-lg bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-700 transition"
                >
                  Edit
                </button>
                <button
                  type="button"
                  disabled={readyDisabled}
                  onClick={() => onReady(selectedOrder)}
                  className="h-10 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-xs font-bold text-emerald-700 transition disabled:opacity-40"
                >
                  Ready
                </button>
                <button
                  type="button"
                  disabled={deliveredDisabled}
                  onClick={() => onDelivered(selectedOrder)}
                  className="h-10 rounded-lg bg-[#FC687D] hover:bg-rose-500 text-xs font-bold text-white transition disabled:opacity-40"
                >
                  Delivered
                </button>
              </div>
              <div className="space-y-2 max-h-[52vh] overflow-y-auto pr-1">
                {orderItems.length === 0 ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-700">
                    No items are left in this web order.
                  </div>
                ) : (
                  orderItems.map((line, idx) => {
                    const details = receiptItemDisplayLines(line);
                    return (
                      <div key={line.cartItemId || line.id || idx} className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-800">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-bold">{line.quantity || 1} x {line.name}</p>
                            {details.length > 0 && (
                              <div className="mt-1.5 space-y-0.5">
                                {details.map((detail, detailIndex) => (
                                  <p key={`${detail}-${detailIndex}`} className="text-xs text-slate-500">
                                    {detail}
                                  </p>
                                ))}
                              </div>
                            )}
                            <p className="mt-2 text-xs font-bold text-slate-600">{peso2(lineNetAmount(line))}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => onRemoveItem(selectedOrder, idx)}
                            className="shrink-0 rounded-lg bg-red-50 px-3 py-2 text-[10px] font-black uppercase text-red-600 transition hover:bg-red-100"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrderId(null)}
                className="w-full mt-4 h-11 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold uppercase tracking-wider"
              >
                Back to Web Orders
              </button>
            </>
          );
        })()}
      </ModalShell>
    </>
  );
}

function DiningOptionModal({ open, onClose, options, onPick, occupiedOptionIds }) {
  if (!open) return null;
  return (
    <ModalShell open={open} onClose={onClose} title="New Ticket" subtitle="Select Dining Option" z={145}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {(options || []).map((opt) => {
          const occupied = occupiedOptionIds?.has?.(String(opt.id));
          return (
            <button
              key={opt.id || opt.name}
              onClick={() => {
                if (!occupied) onPick(opt.name);
              }}
              disabled={occupied}
              className={`w-full text-left p-3.5 rounded-xl border font-bold transition ${
                occupied
                  ? "border-amber-200 bg-amber-50 text-amber-800 cursor-not-allowed opacity-75"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <span className="block">{opt.name}</span>
              {occupied && <span className="mt-1 block text-[10px] uppercase tracking-widest">Occupied</span>}
            </button>
          );
        })}
      </div>
      <button onClick={onClose} className="w-full mt-4 h-11 bg-rose-950 text-white rounded-xl font-bold text-xs uppercase tracking-wider">Close</button>
    </ModalShell>
  );
}

function VouchersModal({ open, onClose, vouchers, appliedVoucher, selectedCartItem, cart, onApply, onRemove }) {
  return (
    <ModalShell open={open} onClose={onClose} title="Vouchers" subtitle="Apply Voucher" z={145}>
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 mb-3">
        <p className="text-xs text-slate-500 font-medium">Target selected line: <span className="font-bold text-slate-800">{selectedCartItem ? selectedCartItem.name : "None selected (tap a line item first)"}</span></p>
      </div>
      {appliedVoucher && (
        <div className="mb-3 p-3.5 rounded-xl border border-rose-200 bg-rose-50/50">
          <p className="text-[10px] font-bold uppercase tracking-widest text-rose-600">Active Coupon</p>
          <p className="text-sm font-bold text-slate-800 mt-0.5">{appliedVoucher.code}</p>
          <button
            onClick={onRemove}
            className="mt-2.5 w-full h-9 rounded-lg bg-white border border-slate-200 text-slate-700 text-xs font-bold"
          >
            Remove Voucher discount
          </button>
        </div>
      )}
      <div className="space-y-2 max-h-[40vh] overflow-y-auto pr-1">
        {vouchers.length === 0 ? (
          <div className="p-4 rounded-xl border border-slate-200 bg-white text-slate-500 text-xs font-medium text-center">No active vouchers available for this customer.</div>
        ) : (
          vouchers.map((v) => {
            const welcomeError = isWelcomeVoucher(v) ? welcomeVoucherSelectionError(cart, selectedCartItem?.cartItemId) : "";
            const disabled = !selectedCartItem || Boolean(welcomeError);
            return (
              <button
                key={v.id}
                disabled={disabled}
                onClick={() => onApply(v)}
                className="w-full text-left p-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 transition disabled:opacity-40"
              >
                <p className="text-sm font-bold text-slate-800">{v.code}</p>
                <p className="text-xs text-slate-500 mt-0.5 font-medium">{v.reward_text}</p>
                {welcomeError && <p className="mt-2 text-xs text-amber-800">{welcomeError}</p>}
                <p className="text-[10px] text-slate-400 mt-2 font-semibold">
                  {v.reward_type === "birthday" ? "Birthday Special" : v.reward_type === "welcome" ? "Welcome Voucher" : "Points Voucher"}
                  {v.expires_at ? ` • Exp: ${formatDate(v.expires_at)}` : ""}
                </p>
              </button>
            );
          })
        )}
      </div>
      <button
        onClick={onClose}
        className="w-full mt-4 h-11 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold uppercase tracking-wider"
      >
        Close
      </button>
    </ModalShell>
  );
}

/* ──────────────────────────────────────────────────────────────
    AddToCartModal Configuration Component
────────────────────────────────────────────────────────────── */
function optionGroupMaxSelection(group) {
  const value = Number(group?.maxSelection ?? group?.max_selection ?? group?.maxSelections ?? group?.max_selections);
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : null;
}

function AddToCartModal({ item, onClose, onAddToCart, discountRules = [], categories = [], onRequestDiscountBeneficiary }) {
  const [quantity, setQuantity] = useState(1);
  const [selections, setSelections] = useState({});
  const [instructions, setInstructions] = useState("");
  const [itemDiscountRuleId, setItemDiscountRuleId] = useState("");
  const [itemDiscountOverride, setItemDiscountOverride] = useState(null);
  const [itemDiscountBeneficiary, setItemDiscountBeneficiary] = useState(null);
  const [collapsed, setCollapsed] = useState({});

  useEffect(() => {
    if (!item) return;
    const source = item.editData || item;

    setQuantity(source.quantity || 1);
    setInstructions(source.instructions || "");
    setItemDiscountRuleId(source.discountRuleId || source.discount_rule_id || "");
    setItemDiscountOverride(null);
    setItemDiscountBeneficiary(source.discountBeneficiary || (source.discountBeneficiaryId ? {
      id: source.discountBeneficiaryId,
      beneficiary_type: source.discountBeneficiaryType,
      full_name: source.discountBeneficiaryName,
      id_number: source.discountBeneficiaryIdNumber,
      residency_status: source.discountBeneficiaryResidency,
    } : null));

    setSelections(initialItemSelections(item));

    const c = {};
    (item.variants || []).filter((g) => isOptionGroupVisibleOn(g, "pos")).forEach((g) => (c[g.id] = !g.isRequired));
    setCollapsed(c);
  }, [item]);

  if (!item) return null;

  const toggleOption = (group, opt) => {
    const current = selections[group.id] || [];
    if (!group.isMultiSelect) {
      setSelections({ ...selections, [group.id]: [opt] });
    } else {
      const exists = current.find((o) => o.id === opt.id);
      const maxSelection = optionGroupMaxSelection(group);
      if (!exists && maxSelection && current.length >= maxSelection) return;
      setSelections({
        ...selections,
        [group.id]: exists ? current.filter((o) => o.id !== opt.id) : [...current, opt],
      });
    }
  };

  const variantPrice = Object.values(selections)
    .flat()
    .reduce((sum, o) => sum + (Number(o.price) || 0), 0);

  const basePrice = Number(item.price) || 0;
  const unitPrice = basePrice + variantPrice;
  const itemCategory = categories.find((category) =>
    String(category.id) === String(item.category_id || item.menu_category_id || "") ||
    String(category.name || "").toLowerCase() === String(item.category || item.category_name || "").toLowerCase()
  );
  const discountEntitlementGroup = String(itemCategory?.discount_entitlement_group || item.discount_entitlement_group || "").toLowerCase();
  const availableVariantGroups = (item.variants || []).filter((g) => isOptionGroupVisibleOn(g, "pos"));
  const variantDetails = Object.values(selections)
    .flat()
    .map((o) => o.name)
    .join(", ");
  const selectedOptions = Object.entries(selections).flatMap(([groupId, options]) => {
    const group = availableVariantGroups.find((entry) => String(entry.id) === String(groupId)) || {};
    return (options || []).map((option) => ({
      id: option.id,
      name: option.name,
      price: Number(option.price) || 0,
      basePrice: option.basePrice ?? option.base_price ?? option.price ?? 0,
      priceChannel: option.priceChannel || item.priceChannel || item.price_channel || null,
      groupId,
      groupName: group.name || group.label || group.id || "Options",
    }));
  });
  const eligibleDiscountRules = discountRules.filter((rule) => posDiscountRuleAppliesToItem(rule, {
    entitlementGroup: discountEntitlementGroup,
    selectedOptions,
  }));
  const itemDiscountBaseRule = eligibleDiscountRules.find((rule) => String(rule.id) === String(itemDiscountRuleId));
  const itemDiscountRule =
    itemDiscountOverride && itemDiscountBaseRule && String(itemDiscountOverride.id) === String(itemDiscountRuleId)
      ? itemDiscountOverride
      : itemDiscountBaseRule;
  const requiresDiscountBeneficiary = Boolean(itemDiscountRule?.requires_discount_beneficiary);
  const discountBase = unitPrice;
  const discountValue = Math.max(0, Math.min(unitPrice, discountAmountFromRule(itemDiscountRule, discountBase)));
  const canAdd = availableVariantGroups.every((g) => !g.isRequired || (selections[g.id] || []).length > 0) &&
    (!requiresDiscountBeneficiary || (itemDiscountBeneficiary?.id && discountEntitlementGroup));

  const totalLine = Math.max(0, unitPrice * quantity - discountValue).toFixed(0);
  const submitLine = () =>
    onAddToCart({
      id: item.id,
      name: item.name,
      category: item.category || item.category_name || null,
      categoryId: item.category_id || item.menu_category_id || null,
      priceChannel: item.priceChannel || item.price_channel || null,
      basePrice: item.basePrice ?? item.base_price ?? item.price ?? null,
      unitPrice,
      quantity,
      discountAmount: discountValue,
      discountRuleId: itemDiscountRule?.id || null,
      discountName: itemDiscountRule?.name || itemDiscountRule?.discount_name || null,
      discountManualValue: itemDiscountRule?.manual_value ?? null,
      discountManualLabel: itemDiscountRule?.manual_label ?? null,
      requiresDiscountBeneficiary,
      discountEntitlementGroup: requiresDiscountBeneficiary ? discountEntitlementGroup : null,
      discountBeneficiary: requiresDiscountBeneficiary ? itemDiscountBeneficiary : null,
      discountBeneficiaryId: requiresDiscountBeneficiary ? itemDiscountBeneficiary?.id : null,
      discountBeneficiaryType: requiresDiscountBeneficiary ? itemDiscountBeneficiary?.beneficiary_type : null,
      discountBeneficiaryName: requiresDiscountBeneficiary ? itemDiscountBeneficiary?.full_name : null,
      discountBeneficiaryIdNumber: requiresDiscountBeneficiary ? itemDiscountBeneficiary?.id_number : null,
      discountBeneficiaryResidency: requiresDiscountBeneficiary ? itemDiscountBeneficiary?.residency_status : null,
      discountRegularSize: requiresDiscountBeneficiary && discountEntitlementGroup === "drink"
        ? isRegularDrinkSelection(selectedOptions)
        : null,
      variantDetails,
      selectedOptions,
      instructions,
      cartItemId: item.editData?.cartItemId || Date.now(),
    });

  return (
    <ModalShell open={!!item} onClose={onClose} title={item.editData ? "Modify Line Item" : "Configure Item Add"} subtitle={item.name} z={145}>
      <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
        <p className="text-[16px] font-semibold text-slate-600">
          {peso0(basePrice)}{variantPrice > 0 ? ` • Modifiers: +${peso0(variantPrice)}` : ""}
        </p>
        <button
          disabled={!canAdd}
          onClick={submitLine}
          className="h-9 px-3 rounded-lg bg-slate-200 text-white text-[12px] font-semibold uppercase tracking-wider shadow-sm transition disabled:opacity-50 shrink-0"
        >
          {item.editData ? `Save • ₱${totalLine}` : `Add • ₱${totalLine}`}
        </button>
      </div>
      
      <div className="mt-4">
        <label className="block text-[10px] uppercase tracking-widest font-bold text-slate-400 mb-1">Quantity Selection</label>
        <div className="flex h-11 overflow-hidden rounded-xl border border-slate-200 bg-white focus-within:border-slate-500 focus-within:ring-2 focus-within:ring-slate-200">
          <button
            type="button"
            onClick={() => setQuantity((current) => Math.max(1, Number(current || 1) - 1))}
            className="flex h-full w-12 items-center justify-center border-r border-slate-200 text-xl font-semibold text-slate-800 transition hover:bg-slate-100 active:bg-slate-200"
            aria-label="Decrease quantity"
          >
            -
          </button>
          <input
            type="number"
            min="1"
            value={quantity}
            onChange={(e) => {
              const val = e.target.value;
              if (val === "") { setQuantity(""); return; }
              const num = Number(val);
              if (!isNaN(num) && num >= 1) setQuantity(Math.floor(num));
            }}
            onBlur={() => { if (!quantity || quantity < 1) setQuantity(1); }}
            className="h-full min-w-0 flex-1 border-0 bg-transparent text-center text-base font-bold text-slate-800 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
          <button
            type="button"
            onClick={() => setQuantity((current) => Number(current || 0) + 1)}
            className="flex h-full w-12 items-center justify-center border-l border-slate-200 text-xl font-semibold text-slate-800 transition hover:bg-slate-100 active:bg-slate-200"
            aria-label="Increase quantity"
          >
            +
          </button>
        </div>
      </div>

      {eligibleDiscountRules.length > 0 && (
        <div className="mt-4">
          <label className="block text-[10px] uppercase tracking-widest font-bold text-slate-400 mb-1">Item Discount</label>
          <select
            value={itemDiscountRuleId}
            onChange={async (e) => {
              const selectedId = e.target.value;
              if (!selectedId) {
                setItemDiscountRuleId("");
                setItemDiscountOverride(null);
                setItemDiscountBeneficiary(null);
                return;
              }
              const selectedRule = eligibleDiscountRules.find((rule) => String(rule.id) === String(selectedId));
              const resolvedRule = promptForVariableDiscount(selectedRule, unitPrice);
              if (!resolvedRule) return;
              let selectedBeneficiary = null;
              if (selectedRule?.requires_discount_beneficiary) {
                if (!discountEntitlementGroup) {
                  window.alert("This item's category must be classified as Drink, Food, or Dessert in Admin Menu before applying this discount.");
                  return;
                }
                selectedBeneficiary = await onRequestDiscountBeneficiary?.({ rule: selectedRule, entitlementGroup: discountEntitlementGroup, item });
                if (!selectedBeneficiary?.id) return;
              }
              setItemDiscountRuleId(selectedId);
              setItemDiscountOverride(isVariableDiscountRule(selectedRule) ? resolvedRule : null);
              setItemDiscountBeneficiary(selectedBeneficiary);
            }}
            className="w-full h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-800 outline-none focus:border-[#FC687D]"
          >
            <option value="">No item discount</option>
            {eligibleDiscountRules.map((rule) => (
              <option key={rule.id} value={rule.id}>
                {rule.name || rule.discount_name || "Discount"}{isVariableDiscountRule(rule) ? " (Manual)" : ""}
              </option>
            ))}
          </select>
          {itemDiscountRule && Number(quantity) > 1 && (
            <p className="mt-2 text-xs text-slate-600">
              On save, this item will split into 1 discounted unit and {Number(quantity) - 1} regular-price unit{Number(quantity) > 2 ? "s" : ""}.
            </p>
          )}
          {discountValue > 0 && (
            <p className="mt-1 text-[10px] font-semibold text-slate-500">
              Discount: -{peso2(discountValue)}
            </p>
          )}
          {requiresDiscountBeneficiary && itemDiscountBeneficiary?.id && (
            <div className="mt-2 rounded-xl border border-cyan-100 bg-cyan-50 px-3 py-2 text-xs text-slate-700">
              <span className="font-semibold">{itemDiscountBeneficiary.full_name}</span>
              <span className="ml-2 text-slate-500">
                {beneficiaryTypeLabel(itemDiscountBeneficiary.beneficiary_type)} · {itemDiscountBeneficiary.id_number}
                {itemDiscountBeneficiary.residency_status ? ` · ${beneficiaryResidencyLabel(itemDiscountBeneficiary.residency_status)}` : ""}
              </span>
              <span className="block mt-1 text-[10px] uppercase tracking-wider text-cyan-800">Daily entitlement: 1 {discountEntitlementGroup}</span>
              <button
                type="button"
                onClick={async () => {
                  const beneficiary = await onRequestDiscountBeneficiary?.({ rule: itemDiscountRule, entitlementGroup: discountEntitlementGroup, item });
                  if (beneficiary?.id) setItemDiscountBeneficiary(beneficiary);
                }}
                className="mt-2 rounded-lg border border-cyan-200 bg-white px-3 py-2 font-semibold text-cyan-800"
              >
                Change discount ID
              </button>
              <p className="mt-2 text-xs text-cyan-900">
                For group orders, add each person&apos;s item separately and select their discount ID. Each ID stays on its own ticket line.
                {Number(quantity) > 1 ? " Only 1 unit on this line receives this ID's discount; the remaining units are regular price." : ""}
              </p>
            </div>
          )}
        </div>
      )}

      {availableVariantGroups.length > 0 && (
        <div className="mt-4 space-y-4 max-h-[30vh] overflow-y-auto pr-1">
          {availableVariantGroups.map((g) => {
            const isCollapsed = !!collapsed[g.id];
            const selectedCount = (selections[g.id] || []).length;

            return (
              <div key={g.id} className="space-y-2 border-b border-slate-50 pb-2">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs font-bold text-slate-700">{g.name} {g.isRequired ? <span className="text-rose-500">*</span> : null}</p>
                    <p className="text-[10px] text-slate-400 font-normal italic">
                      {g.isMultiSelect ? `Multi-select${optionGroupMaxSelection(g) ? ` up to ${optionGroupMaxSelection(g)}` : ""}` : "Single-select"}
                      {selectedCount > 0 ? ` • Active: ${selectedCount}` : ""}
                    </p>
                  </div>
                  {!g.isRequired && (
                    <button
                      type="button"
                      onClick={() => setCollapsed((p) => ({ ...p, [g.id]: !p[g.id] }))}
                      className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-lg border border-slate-200 text-slate-500 bg-white"
                    >
                      {isCollapsed ? "Expand" : "Collapse"}
                    </button>
                  )}
                </div>
                {!isCollapsed && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {(g.options || []).filter((o) => o.isAvailable !== false && o.is_available !== false).map((o) => {
                      const sel = (selections[g.id] || []).find((x) => x.id === o.id);
                      const maxSelection = optionGroupMaxSelection(g);
                      const blocked = !!(g.isMultiSelect && !sel && maxSelection && (selections[g.id] || []).length >= maxSelection);
                      return (
                        <button
                          key={o.id}
                          type="button"
                          onClick={() => toggleOption(g, o)}
                          className={`w-full flex items-center justify-between p-2.5 rounded-xl border text-xs font-semibold transition-all text-left ${
                            sel ? "border-rose-400 bg-rose-50 text-rose-900" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                          } ${blocked ? "opacity-45" : ""}`}
                        >
                          <span>{o.name}</span>
                          <span className="text-slate-400 text-[11px]">{Number(o.price) > 0 ? `+₱${Number(o.price).toFixed(0)}` : "FREE"}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-4">
        <label className="block text-[10px] uppercase tracking-widest font-bold text-slate-400 mb-1">Special Instructions</label>
        <textarea
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="Less sweetener, separate packing, modifiers info..."
          className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none h-16 resize-none font-medium text-slate-700"
        />
      </div>

    </ModalShell>
  );
}

function DiscountBeneficiaryModal({ open, loading, beneficiaries = [], ruleName, requiredBeneficiaryType = null, onClose, onSelect, onSave }) {
  const [search, setSearch] = useState("");
  const [beneficiaryType, setBeneficiaryType] = useState("senior_citizen");
  const [residencyStatus, setResidencyStatus] = useState("resident");
  const [fullName, setFullName] = useState("");
  const [idNumber, setIdNumber] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  useEffect(() => {
    if (!open) return;
    setSearch("");
    setBeneficiaryType(
      requiredBeneficiaryType === "qcid"
        ? "qcid"
        : requiredBeneficiaryType === "teacher"
          ? "teacher"
          : requiredBeneficiaryType === "pwd"
            ? "pwd"
            : "senior_citizen"
    );
    setResidencyStatus("resident");
    setFullName("");
    setIdNumber("");
    setSaveError("");
  }, [open, requiredBeneficiaryType]);

  const normalizedSearch = search.trim().toLowerCase();
  const duplicateBeneficiaries = findBeneficiaryDuplicates(beneficiaries, fullName, idNumber, beneficiaryType);
  const filtered = beneficiaries.filter((entry) => {
    if (!beneficiaryMatchesRule(entry.beneficiary_type, requiredBeneficiaryType)) return false;
    if (!normalizedSearch) return true;
    return [entry.full_name, entry.id_number, entry.beneficiary_type, entry.residency_status]
      .some((value) => String(value || "").toLowerCase().includes(normalizedSearch));
  });

  const saveNew = async () => {
    if (saving || !fullName.trim() || !idNumber.trim()) return;
    if (["pwd", "senior_citizen"].includes(beneficiaryType) && !/^[0-9]{5}$/.test(idNumber.trim())) {
      setSaveError("SC/PWD ID must contain exactly 5 digits, including leading zeros.");
      return;
    }
    if (duplicateBeneficiaries.length) return;
    setSaving(true);
    setSaveError("");
    try {
      const saved = await onSave?.({
        beneficiaryType,
        residencyStatus: beneficiaryType === "qcid" ? residencyStatus : null,
        fullName: fullName.trim(),
        idNumber: idNumber.trim(),
      });
      if (saved) {
        setFullName("");
        setIdNumber("");
      }
    } catch (error) {
      setSaveError(error?.message || "Could not save beneficiary. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title={requiredBeneficiaryType === "qcid" ? "QCID Promo" : requiredBeneficiaryType === "teacher" ? "Teacher's Promo" : "SC / PWD Discount"}
      subtitle={ruleName || "Select beneficiary"}
      z={165}
    >
      <div className="rounded-xl border border-cyan-100 bg-cyan-50 px-3 py-2 text-xs text-slate-700">
        Select an existing beneficiary or save a new name and ID number. Daily limits are checked when the order is charged.
      </div>

      <div className="mt-4">
        <label className="block mb-1 text-[10px] font-bold uppercase tracking-widest text-slate-500">Saved beneficiaries</label>
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search name or ID number"
          className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-100"
        />
        <div className="mt-2 max-h-48 space-y-2 overflow-y-auto pr-1">
          {loading ? (
            <p className="py-5 text-center text-xs text-slate-500">Loading saved beneficiaries...</p>
          ) : filtered.length === 0 ? (
            <p className="py-5 text-center text-xs text-slate-500">No saved beneficiary found.</p>
          ) : filtered.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => onSelect?.(entry)}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-left transition hover:border-cyan-400 hover:bg-cyan-50"
            >
              <span>
                <span className="block text-sm font-semibold text-slate-800">{entry.full_name}</span>
                <span className="block text-[10px] uppercase tracking-wider text-slate-500">
                  {beneficiaryTypeLabel(entry.beneficiary_type)} · {entry.id_number}
                  {entry.residency_status ? ` · ${beneficiaryResidencyLabel(entry.residency_status)}` : ""}
                </span>
              </span>
              <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-700">Select</span>
            </button>
          ))}
        </div>
      </div>

      <div className="my-4 border-t border-slate-200" />
      <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Save new beneficiary</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {requiredBeneficiaryType === "qcid" ? (
          <select
            aria-label="QCID residency"
            value={residencyStatus}
            onChange={(event) => setResidencyStatus(event.target.value)}
            disabled={saving}
            className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-800 outline-none focus:border-cyan-500"
          >
            <option value="resident">Quezon City resident</option>
            <option value="non_resident">Non-resident</option>
          </select>
        ) : requiredBeneficiaryType === "teacher" ? (
          <div className="flex h-11 items-center rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-800">
            Teacher
          </div>
        ) : (
          <select
            aria-label="New beneficiary type"
            value={beneficiaryType}
            onChange={(event) => setBeneficiaryType(event.target.value)}
            disabled={saving}
            className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-800 outline-none focus:border-cyan-500"
          >
            <option value="senior_citizen">SC (Senior Citizen)</option>
            <option value="pwd">PWD</option>
          </select>
        )}
        <input
          value={idNumber}
          onChange={(event) => setIdNumber(event.target.value)}
          placeholder={["pwd", "senior_citizen"].includes(beneficiaryType) ? "ID number (exactly 5 digits)" : "ID number"}
          inputMode={["pwd", "senior_citizen"].includes(beneficiaryType) ? "numeric" : "text"}
          maxLength={["pwd", "senior_citizen"].includes(beneficiaryType) ? 5 : 100}
          className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-cyan-500"
        />
        <input
          value={fullName}
          onChange={(event) => setFullName(event.target.value)}
          placeholder="Full name"
          className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-cyan-500 sm:col-span-2"
        />
      </div>
      {requiredBeneficiaryType !== "qcid" && !beneficiaryMatchesRule(beneficiaryType, requiredBeneficiaryType) && (
        <p className="mt-2 text-xs text-slate-600">
          This saves the beneficiary as {beneficiaryType === "pwd" ? "PWD" : "SC"}. Choose the matching item discount to apply this ID.
        </p>
      )}
      {duplicateBeneficiaries.length > 0 && (
        <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3" role="status">
          <p className="text-xs font-semibold text-slate-800">Possible duplicate found. Select the saved beneficiary or ask Admin to review the details.</p>
          {duplicateBeneficiaries.map((entry) => (
            <button key={entry.id} type="button" disabled={saving || !beneficiaryMatchesRule(entry.beneficiary_type, requiredBeneficiaryType)}
              onClick={() => onSelect?.(entry)} className="mt-2 block w-full rounded-lg border border-slate-200 bg-white p-2 text-left text-xs text-slate-800 disabled:opacity-60">
              {entry.full_name} · {beneficiaryTypeLabel(entry.beneficiary_type)} · ID {entry.id_number}
              {beneficiaryMatchesRule(entry.beneficiary_type, requiredBeneficiaryType) ? " — Select existing" : " — Choose the matching discount or contact Admin"}
            </button>
          ))}
        </div>
      )}
      {saveError && <p role="alert" className="mt-2 rounded-lg bg-red-50 p-3 text-xs text-red-700">{saveError}</p>}
      <button
        type="button"
        disabled={saving || loading || duplicateBeneficiaries.length > 0 || !fullName.trim() || !idNumber.trim()}
        onClick={saveNew}
        className="mt-3 h-11 w-full rounded-xl bg-slate-700 text-xs font-semibold uppercase tracking-wider text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
      >
        {saving ? "Saving..." : beneficiaryMatchesRule(beneficiaryType, requiredBeneficiaryType) ? "Save and select" : "Save beneficiary"}
      </button>
    </ModalShell>
  );
}

function PaymentModal({ open, onClose, paymentTypes, selectedPayment, onSelect, onConfirm, total, paymentAmount, setPaymentAmount, storeId, charging, webCertificates = [], reservationCredit = 0, bookingPayment = false, bookingBill = 0 }) {
  const [certificates, setCertificates] = useState([]);
  const [checkingGc, setCheckingGc] = useState(false);
  const [gcDialogOpen, setGcDialogOpen] = useState(false);
  const gcKeyRef = useRef(null);
  const gcTotal = certificates.length * 100;
  const legacyGc = certificates.some(gc => gc.legacy);
  function openGcDialog(legacy = false) {
    if (certificates.length && legacy !== legacyGc) return alert("Remove applied GCs before switching between e-GCs and legacy physical GCs.");
    setGcDialogOpen(legacy ? "legacy" : "digital");
  }
  function changeCertificates(next) {
    setCertificates(next);
    gcKeyRef.current = crypto.randomUUID();
    setPaymentAmount(String(Math.max(0, Number(total) - next.length * 100).toFixed(2)));
  }
  const splitDraftInitializedRef = useRef(false);
  const [useSplitPayment, setUseSplitPayment] = useState(false);
  const [splitPayments, setSplitPayments] = useState([]);
  const isCash = normalizePaymentMethodName(selectedPayment) === "Cash";
  const amt = Number(paymentAmount || 0);
  const due = Math.max(0, Number(total || 0) - gcTotal);
  const availableTypes = (paymentTypes || []).filter(type => (!bookingPayment || bookingPaymentMethod(type.name)) && !["giftcertificate", "jujaegc", "legacyphysicalgc"].includes(String(type.name).toLowerCase().replace(/[^a-z]/g, "")));

  useEffect(() => {
    if (!open) {
      splitDraftInitializedRef.current = false;
      setGcDialogOpen(false);
      setCheckingGc(false);
      return;
    }
    if (splitDraftInitializedRef.current) return;
    splitDraftInitializedRef.current = true;
    setUseSplitPayment(false);
    setCertificates(webCertificates.map(code => ({ code, amount: 100, locked: true })));
    setPaymentAmount(String(Math.max(0, Number(total) - webCertificates.length * 100).toFixed(2)));
    gcKeyRef.current = crypto.randomUUID();
    setSplitPayments([
      { id: "split-1", method: availableTypes[0]?.name || selectedPayment || "", amount: "" },
      { id: "split-2", method: availableTypes[1]?.name || availableTypes[0]?.name || selectedPayment || "", amount: "" },
    ]);
  }, [open, selectedPayment, paymentTypes, webCertificates, total, setPaymentAmount]);

  const change = isCash ? Math.max(0, amt - due) : 0;
  const remaining = Math.max(0, due - amt);
  const splitTotal = splitPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const splitRemaining = Math.max(0, due - splitTotal);
  const splitChange = Math.max(0, splitTotal - due);
  const splitReady = splitPayments.length > 1 && splitPayments.every((p) => p.method && Number(p.amount || 0) > 0) && splitTotal >= due;
  const isZeroDue = due <= 0;
  const dueCentavos = Math.round(due * 100);
  const cashTenderSuggestions = dueCentavos > 0
    ? Array.from(new Set([5, 10, 20, 50, 100, 500, 1000].map(denomination =>
      Math.ceil(dueCentavos / (denomination * 100)) * denomination,
    ))).sort((a, b) => a - b)
    : [];

  const disableConfirm = charging || checkingGc || gcDialogOpen || certificates.length > Math.ceil(Number(total) / 100) || (gcTotal > 0 && !useSplitPayment && !isCash && amt < due) || (
    isZeroDue
      ? false
      : useSplitPayment
      ? !splitReady
      : !selectedPayment || (bookingPayment && !bookingPaymentMethod(selectedPayment)) ||
        !paymentAmount ||
        isNaN(amt) ||
        amt <= 0 ||
        (isCash && amt < due));

  function finalizePayment() {
    const payload = useSplitPayment
      ? { payments: splitPayments.map((p) => ({ method: p.method, amount: Number(p.amount || 0) })), amountPaid: splitTotal, changeDue: splitChange }
      : { amountPaid: isZeroDue ? 0 : amt, changeDue: isZeroDue ? 0 : change };
    if (gcTotal > 0) {
      const otherPayments = isZeroDue ? [] : useSplitPayment ? payload.payments : [{ method: selectedPayment, amount: amt }];
      try { Object.assign(payload, gcPaymentBreakdown(total, certificates.length, otherPayments, legacyGc ? "Legacy Physical GC" : "JUJA e-GC")); }
      catch (error) { return alert(error.message); }
      if (legacyGc) payload.legacyGcSerials = certificates.map(gc => gc.code);
      else payload.gcCodes = certificates.map((gc) => gc.code);
      payload.gcCheckoutKey = gcKeyRef.current;
    }
    onConfirm(payload);
  }

  const updateSplitPayment = (idx, patch) => {
    setSplitPayments((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };

  const addSplitRow = () => {
    setSplitPayments((prev) => [
      ...prev,
      { id: `split-${Date.now()}`, method: availableTypes[0]?.name || "", amount: "" },
    ]);
  };

  const removeSplitRow = (idx) => {
    setSplitPayments((prev) => (prev.length <= 2 ? prev : prev.filter((_, i) => i !== idx)));
  };

  return (
    <ModalShell open={open} onClose={() => !charging && !checkingGc && !gcDialogOpen && onClose()} title="Payment" subtitle="Select Payment Type" z={150} wide>
      <fieldset disabled={charging} className="space-y-4">
        {bookingPayment && <p className="rounded-xl bg-slate-100 p-3 text-sm text-slate-800">Final bill: {peso2(bookingBill)} · Advance payment: {peso2(reservationCredit)} · Remaining to collect: {peso2(total)}{reservationCredit > bookingBill && <strong className="mt-2 block text-red-700">Return cash to customer: {peso2(reservationCredit - bookingBill)}. This will be deducted from this shift’s sales and cash.</strong>}</p>}
        {open && gcDialogOpen && <GiftCertificatePaymentDialog legacy={gcDialogOpen === "legacy"} onClose={() => setGcDialogOpen(false)} checking={checkingGc} certificates={certificates} onChange={changeCertificates} total={total} storeId={storeId} disabled={charging} onChecking={setCheckingGc} />}
        <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
        <div className="space-y-4">
        <div className="flex items-center justify-between rounded-xl border border-rose-100 bg-rose-50/60 px-3 py-2">
          <div>
            <p className="text-sm font-black text-slate-800">Split Payment</p>
            <p className="text-sm font-semibold text-slate-500">Use two or more payment methods.</p>
          </div>
          <button
            type="button"
            onClick={() => setUseSplitPayment((v) => !v)}
            className={`h-7 w-12 rounded-full p-1 transition ${useSplitPayment ? "bg-[#FC687D]" : "bg-slate-200"}`}
            aria-label="Toggle split payment"
          >
            <span className={`block h-5 w-5 rounded-full bg-white shadow-sm transition ${useSplitPayment ? "translate-x-5" : ""}`} />
          </button>
        </div>

        {useSplitPayment ? (
          <div className="space-y-2">
            {splitPayments.map((row, idx) => (
              <div key={row.id} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center rounded-xl border border-slate-200 bg-white p-2">
                <select
                  value={row.method}
                  onChange={(e) => { if (e.target.value === "__gift_certificate") openGcDialog(); else if (e.target.value === "__legacy_gc") openGcDialog(true); else updateSplitPayment(idx, { method: e.target.value }); }}
                  className="h-10 rounded-lg border border-slate-200 bg-slate-50 px-2 text-sm font-bold text-slate-700 outline-none"
                >
                  {availableTypes.map((p) => <option key={p.id || p.name} value={p.name}>{p.name}</option>)}
                  {!bookingPayment && <option value="__gift_certificate">Gift Certificate</option>}
                  {!bookingPayment && <option value="__legacy_gc">Legacy Physical GC</option>}
                </select>
                <div className="flex items-center gap-1 h-10 rounded-lg border border-slate-200 bg-slate-50 px-2">
                  <span className="text-slate-400 font-bold text-sm">₱</span>
                  <input
                    inputMode="decimal"
                    value={row.amount}
                    onChange={(e) => updateSplitPayment(idx, { amount: e.target.value.replace(/[^\d.]/g, "") })}
                    className="w-full bg-transparent text-sm font-bold text-slate-800 outline-none"
                    placeholder="0.00"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => removeSplitRow(idx)}
                  disabled={splitPayments.length <= 2}
                  className="h-10 w-10 rounded-lg border border-slate-200 text-slate-400 font-black disabled:opacity-30"
                >
                  x
                </button>
              </div>
            ))}
            <button type="button" onClick={addSplitRow} className="w-full h-9 rounded-xl border border-dashed border-rose-200 bg-rose-50 text-sm font-black uppercase tracking-wider text-[#FC687D]">
              Add Payment Line
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {availableTypes.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  onSelect(p.name);
                  setPaymentAmount(String(Number(due || 0).toFixed(2)));
                }}
                className={`h-11 rounded-xl border text-sm font-bold uppercase tracking-wider transition ${
                  selectedPayment === p.name
                    ? "border-rose-300 bg-rose-50 text-[#FC687D]"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                {p.name}
              </button>
            ))}
            {!bookingPayment && <button type="button" onClick={() => openGcDialog()}
              className={`h-11 rounded-xl border text-sm font-bold uppercase tracking-wider transition ${gcTotal > 0 ? "border-rose-300 bg-rose-50 text-[#FC687D]" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
              Gift Certificate
            </button>}
            {!bookingPayment && <button type="button" onClick={() => openGcDialog(true)} className="h-11 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-700">Legacy Physical GC</button>}
          </div>
        )}
        {gcTotal > 0 && <p className="text-sm text-green-800">{certificates.length} {legacyGc ? "legacy physical GCs" : "e-GCs"} applied · {peso2(Math.min(gcTotal, Number(total)))}. {gcTotal > Number(total) ? `Unused ${peso2(gcTotal - Number(total))} is forfeited; no cash change. ` : ""}Remaining payment: {peso2(due)}. {due > 0 ? "Select another payment method for the balance." : "The bill is fully covered by GCs."}</p>}

        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3 shadow-inner">
          <div>
            <p className="text-sm uppercase tracking-widest font-extrabold text-slate-400">{isCash ? "Cash tendered" : "Processing Value"}</p>
            <div className="mt-1.5 flex items-center gap-2 bg-white px-3 h-11 border border-slate-200 rounded-lg">
              <span className="text-slate-400 font-bold text-sm">₱</span>
              <input
                inputMode="decimal"
                value={paymentAmount}
                onChange={(e) => {
                  const v = e.target.value.replace(/[^\d.]/g, "");
                  setPaymentAmount(v);
                }}
                placeholder={String(Number(total || 0).toFixed(2))}
                className="w-full bg-transparent font-bold text-slate-800 text-xl outline-none"
              />
            </div>
            {!useSplitPayment && isCash && (
              <div className="mt-2 grid grid-cols-3 gap-1.5">
                {cashTenderSuggestions.map((suggestion, idx) => (
                  <button
                    key={`${suggestion}-${idx}`}
                    type="button"
                    onClick={() => setPaymentAmount(Number(suggestion).toFixed(2))}
                    className="min-h-11 px-1 rounded-lg border border-rose-100 bg-white text-sm font-black text-[#FC687D] hover:bg-rose-50"
                  >
                    {idx === 0 && Number(suggestion) === due ? "Exact" : peso2(suggestion)}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="text-sm space-y-1.5 pt-2 border-t border-slate-200/60 font-semibold text-slate-600">
            <div className="flex justify-between"><span>Bill Total Due</span><span className="text-slate-900 font-bold">{peso2(due)}</span></div>
            <div className="flex justify-between"><span>Tendered</span><span>{peso2(useSplitPayment ? splitTotal : amt)}</span></div>
            {useSplitPayment ? (
              <>
                {splitRemaining > 0 ? <div className="flex justify-between text-orange-600"><span>Remaining</span><span className="font-bold">{peso2(splitRemaining)}</span></div> : null}
                {splitChange > 0 ? <div className="flex justify-between text-emerald-600"><span>Over Tender</span><span className="font-bold">{peso2(splitChange)}</span></div> : null}
              </>
            ) : isCash ? (
              <div className="flex justify-between text-emerald-600 font-bold border-t border-dashed border-slate-200 pt-1.5 mt-1">
                <span>Change Allocation</span>
                <span className="text-xl font-extrabold">{peso2(change)}</span>
              </div>
            ) : remaining > 0 ? (
              <div className="flex justify-between text-orange-600"><span>Unsettled Margin</span><span className="font-bold">{peso2(remaining)}</span></div>
            ) : null}
            {!useSplitPayment && isCash && amt < due ? <p className="text-sm text-red-500 font-bold mt-1">Warning: Tendered value lower than order subtotal due.</p> : null}
          </div>
        </div>

        </div>

        <button
          disabled={disableConfirm}
          onClick={finalizePayment}
          className="w-full h-12 rounded-xl bg-[#FC687D] text-white text-sm font-bold uppercase tracking-wider shadow-sm transition disabled:opacity-40"
        >
          Finalize Transaction • {peso2(total)}
        </button>
      </fieldset>
    </ModalShell>
  );
}

function ReceiptPreviewModal({ open, onClose, receiptText }) {
  return (
    <ModalShell open={open} onClose={onClose} title="Receipt Printout" z={160}>
      <pre className="whitespace-pre-wrap text-xs bg-rose-950 text-rose-50 font-mono rounded-xl p-4 shadow-inner max-h-[40vh] overflow-y-auto">{receiptText || "No active buffer logged."}</pre>
      <div className="grid grid-cols-2 gap-3 mt-4">
        <button
          onClick={onClose}
          className="w-full h-11 rounded-xl bg-slate-50 border border-slate-200 text-slate-500 text-xs font-bold uppercase tracking-wider"
        >
          Dismiss
        </button>
        <button
          onClick={() => printReceiptText(receiptText, { widthMm: THERMAL_PAPER_WIDTH_MM })}
          className="w-full h-11 rounded-xl bg-rose-950 text-white text-xs font-bold uppercase tracking-wider shadow-sm"
        >
          Print Thermal
        </button>
      </div>
    </ModalShell>
  );
}

function PrinterEditField({ label, children }) {
  return (
    <label className="block">
      <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500">{label}</span>
      <div className="mt-1 rounded-xl border border-slate-200 bg-white px-3 shadow-sm transition focus-within:border-cyan-300 focus-within:ring-2 focus-within:ring-cyan-100">{children}</div>
    </label>
  );
}

function PrinterSwitch({ label, checked, onChange, disabled = false }) {
  const hasLabel = Boolean(label);
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`flex items-center gap-4 text-left disabled:cursor-not-allowed disabled:opacity-50 ${hasLabel ? "w-full justify-between py-3" : "shrink-0 justify-center"}`}
      aria-label={hasLabel ? label : "Toggle printer"}
    >
      {hasLabel ? <span className="text-sm font-semibold text-slate-800">{label}</span> : null}
      <span className={`relative h-7 w-12 rounded-full border transition ${checked ? "border-cyan-500 bg-cyan-600 shadow-lg shadow-cyan-500/20" : "border-slate-200 bg-slate-200"}`}>
        <span className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow-sm transition ${checked ? "left-6" : "left-1"}`} />
      </span>
    </button>
  );
}

function PrinterStatusPill({ children, active = false, tone = "slate" }) {
  const tones = {
    cyan: active ? "border-cyan-200 bg-cyan-50 text-cyan-800" : "border-slate-200 bg-slate-50 text-slate-500",
    emerald: active ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-slate-200 bg-slate-50 text-slate-500",
    amber: active ? "border-amber-200 bg-amber-50 text-amber-700" : "border-slate-200 bg-slate-50 text-slate-500",
    slate: active ? "border-slate-300 bg-slate-100 text-slate-800" : "border-slate-200 bg-slate-50 text-slate-500",
  };
  return (
    <span className={`inline-flex h-7 items-center rounded-full border px-2.5 text-[10px] font-black uppercase tracking-wider ${tones[tone] || tones.slate}`}>
      {children}
    </span>
  );
}

function ShiftCashModal({ open, mode, counts, expectedCash = null, onChange, onClose, onSave, onPrint }) {
  if (!open) return null;
  const isBreakdown = mode === "breakdown";
  const showsExpectedCash = mode === "close" || mode === "end_day";
  const title = mode === "open" ? "Open Shift" : mode === "end_day" ? "End Day" : isBreakdown ? "Cash Breakdown" : "Close Shift";
  const total = SHIFT_DENOMINATIONS.reduce((sum, denom) => sum + denom * Number(counts[denom] || 0), 0);
  const expectedCashValue = Number(expectedCash || 0);
  const difference = total - expectedCashValue;

  return (
    <ModalShell open={open} onClose={onClose} title={title} subtitle={isBreakdown ? "Quick cash count calculator" : "Cash denomination count"} z={170}>
      <div className="space-y-2 max-h-[52vh] overflow-y-auto pr-1">
        {SHIFT_DENOMINATIONS.map((denom) => {
          const count = Number(counts[denom] || 0);
          return (
            <div key={denom} className="grid grid-cols-[58px_minmax(70px,1fr)_minmax(126px,auto)] gap-1.5 sm:gap-2 items-center rounded-xl border border-slate-100 bg-slate-50 p-2">
              <span className="text-xs font-black text-slate-700">₱{denom}</span>
              <input
                type="number"
                min="0"
                value={counts[denom] || ""}
                onChange={(e) => onChange(denom, e.target.value)}
                className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm font-bold outline-none"
                placeholder="0"
              />
              <span className="whitespace-nowrap text-right text-[11px] sm:text-xs font-black text-[#FC687D]">{peso2(denom * count)}</span>
            </div>
          );
        })}
      </div>
      <div className="mt-4 rounded-xl border border-rose-100 bg-rose-50 p-3 flex items-center justify-between">
        <span className="text-xs font-bold uppercase tracking-wider text-rose-500">Overall Total</span>
        <span className="shrink-0 whitespace-nowrap text-lg font-black text-slate-900">{peso2(total)}</span>
      </div>
      {showsExpectedCash && (
        <div className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-white p-3">
          <div className="flex items-center justify-between gap-4 text-xs font-bold">
            <span className="uppercase tracking-wider text-slate-500">Expected Cash Amount</span>
            <span className="shrink-0 whitespace-nowrap text-slate-900">{peso2(expectedCashValue)}</span>
          </div>
          <div className="flex items-center justify-between gap-4 text-xs font-bold">
            <span className="uppercase tracking-wider text-slate-500">Difference</span>
            <span className={`shrink-0 whitespace-nowrap ${difference < 0 ? "text-red-600" : difference > 0 ? "text-emerald-700" : "text-slate-900"}`}>
              {difference < 0 ? "-" : ""}{peso2(Math.abs(difference))}
            </span>
          </div>
        </div>
      )}
      <div className={`mt-4 grid gap-3 ${isBreakdown || showsExpectedCash ? "grid-cols-2" : "grid-cols-1"}`}>
        {isBreakdown || showsExpectedCash ? (
          <button type="button" onClick={() => onPrint?.(total, { expectedCash: showsExpectedCash ? expectedCashValue : null })} className="h-11 rounded-xl border border-cyan-100 bg-cyan-50 text-xs font-bold uppercase tracking-wider text-cyan-800 transition hover:bg-cyan-100">
            Print
          </button>
        ) : null}
        <button type="button" onClick={() => (isBreakdown ? onClose() : onSave(total))} className="h-11 rounded-xl bg-blue-300/50 text-xs font-bold uppercase tracking-wider text-white transition hover:bg-blue-400/50">
          {isBreakdown ? "Close" : `Save ${title}`}
        </button>
      </div>
    </ModalShell>
  );
}

/* ──────────────────────────────────────────────────────────────
    NEW MODULE: Interactive Incoming Order Intercept overlay
────────────────────────────────────────────────────────────── */
function IncomingOrderModal({ open, order, onAccept, onReject }) {
  const [reviewItems, setReviewItems] = useState([]);

  useEffect(() => {
    if (open && order) setReviewItems(Array.isArray(order.items) ? order.items : []);
  }, [open, order]);

  if (!open || !order) return null;

  const reviewedTotal = reviewItems.reduce((sum, line) => {
    const qty = Number(line.quantity || 1);
    const unit = Number(line.unitPrice || line.price || 0);
    const discount = Number(line.discountAmount || line.discount_amount || 0);
    return sum + Math.max(0, unit * qty - discount);
  }, 0);

  const removeReviewItem = (idx) => {
    setReviewItems((current) => current.filter((_, itemIndex) => itemIndex !== idx));
  };

  return (
    <div className="fixed inset-0 z-[200] bg-rose-950/60 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200">
      <div className="w-full max-w-lg bg-white rounded-[2rem] p-6 shadow-2xl animate-in zoom-in-95 duration-300 border border-rose-100 flex flex-col max-h-[90vh]">
        
        {/* Urgent Header */}
        <div className="flex items-center gap-3 border-b border-rose-50 pb-4">
          <div className="w-12 h-12 bg-rose-50 text-2xl flex items-center justify-center rounded-2xl animate-bounce shrink-0">
            🛎️
          </div>
          <div>
            <span className="text-[10px] font-extrabold tracking-[0.2em] text-[#FC687D] uppercase block animate-pulse">High Priority Transaction</span>
            <h3 className="text-xl font-black text-slate-800 warmth-tight">Incoming Remote Order</h3>
          </div>
        </div>

        {/* Customer Profiles Breakdown metadata block */}
        <div className="mt-4 bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2.5 text-xs text-slate-600 font-semibold shadow-inner">
          <p className="text-[10px] uppercase tracking-widest text-slate-400 font-extrabold mb-1">Customer Overview</p>
          <div className="flex justify-between"><span>Name Reference</span><span className="text-slate-900 font-bold">{order.customer_name || "Web Guest"}</span></div>
          <div className="flex justify-between"><span>System User ID</span><span className="font-mono text-slate-700">{order.user_id?.slice(0,12)}...</span></div>
          <div className="flex justify-between border-t border-slate-200/60 pt-2 text-slate-900 text-sm">
            <span>Subtotal Calculated</span>
            <span className="font-black text-[#FC687D]">{peso0(reviewedTotal)}</span>
          </div>
        </div>

        {/* Item Configurations Sublist */}
        <div className="mt-4 flex-1 overflow-y-auto border border-slate-100 rounded-2xl p-3 bg-white space-y-2">
          <p className="text-[10px] uppercase tracking-widest text-slate-400 font-extrabold px-1 mb-1">Items Summary</p>
          {reviewItems.length === 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-700">
              No items left to accept. Reject this web order or keep at least one item.
            </div>
          )}
          {reviewItems.map((line, idx) => (
            <div key={line.cartItemId || idx} className="p-3 border border-slate-100 rounded-xl bg-[#FFF9FA]/40 flex flex-col gap-1">
              <div className="flex items-start justify-between gap-3 text-xs font-bold text-slate-800">
                <span className="min-w-0 flex-1">{line.name} <span className="text-[#FC687D]">x{line.quantity}</span></span>
                <div className="flex shrink-0 items-center gap-2">
                  <span>{peso0(Number(line.unitPrice || line.price || 0) * Number(line.quantity || 0))}</span>
                  <button
                    type="button"
                    onClick={() => removeReviewItem(idx)}
                    className="rounded-lg border border-red-100 bg-red-50 px-2 py-1 text-[10px] font-black uppercase tracking-wider text-red-600 transition hover:bg-red-100"
                  >
                    Remove
                  </button>
                </div>
              </div>
              {line.variantDetails && <p className="text-[11px] text-slate-400 font-medium italic">Modifiers: {line.variantDetails}</p>}
              {line.instructions && <p className="text-[11px] text-[#FC687D] font-bold mt-0.5">Note: {line.instructions}</p>}
            </div>
          ))}
        </div>

        {/* Trigger Controls Dashboard */}
        <div className="grid grid-cols-2 gap-3 mt-6 pt-4 border-t border-slate-100">
          <button
            onClick={onReject}
            className="h-12 rounded-xl bg-red-50 border border-red-100 text-red-600 font-black text-xs uppercase tracking-wider active:scale-95 transition"
          >
            Reject ✕
          </button>
          <button
            disabled={reviewItems.length === 0}
            onClick={() => onAccept(reviewItems)}
            className="h-12 rounded-xl bg-[#FC687D] hover:bg-rose-500 text-white font-black text-xs uppercase tracking-wider active:scale-95 transition shadow-sm disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
          >
            Accept ✓
          </button>
        </div>
      </div>
    </div>
  );
}

function discountAmountFromRule(rule, subtotal) {
  if (!rule) return 0;
  const type = String(rule.type || "").toLowerCase();
  const value = Number(rule.value || 0);

  if (type === "percent") return subtotal * (value / 100);
  if (type === "fixed") return value;
  if (type === "comp") return subtotal;
  return 0;
}

function isVariableDiscountRule(rule) {
  return Boolean(rule?.is_variable || rule?.isVariable || rule?.variable);
}

function formatManualDiscountValue(rule, value) {
  const type = String(rule?.type || "").toLowerCase();
  if (type === "percent") return `${Number(value || 0).toFixed(2).replace(/\.00$/, "")}%`;
  return peso2(Number(value || 0));
}

function promptForVariableDiscount(rule, subtotal) {
  if (!rule || !isVariableDiscountRule(rule)) return rule || null;
  if (typeof window === "undefined") return null;

  const type = String(rule.type || "").toLowerCase();
  if (type === "comp") return rule;

  const name = rule.name || rule.discount_name || "Discount";
  const inputLabel = type === "percent" ? "discount percent" : "discount amount";
  const raw = window.prompt(`Enter ${inputLabel} for ${name}`, "");
  if (raw == null) return null;

  const cleaned = Number(String(raw).replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(cleaned) || cleaned < 0) {
    window.alert("Please enter a valid discount value.");
    return null;
  }

  const value = type === "percent" ? Math.min(100, cleaned) : Math.min(Number(subtotal || 0), cleaned);
  const roundedValue = Number(value.toFixed(2));
  return {
    ...rule,
    value: roundedValue,
    manual_value: roundedValue,
    is_variable_applied: true,
    manual_label: formatManualDiscountValue(rule, roundedValue),
  };
}

function lineGrossAmount(line) {
  return Number(line?.unitPrice || line?.price || 0) * Number(line?.quantity || line?.qty || 0);
}

function lineDiscountAmount(line) {
  return Math.max(0, Math.min(lineGrossAmount(line), Number(line?.discountAmount || line?.discount_amount || 0)));
}

function collectPosDiscountClaims(lines = []) {
  const claims = [];
  const seen = new Set();

  (Array.isArray(lines) ? lines : []).forEach((line) => {
    const isVoided = line?.voided || line?.isVoided || String(line?.status || "").toLowerCase() === "voided";
    if (isVoided || !line?.requiresDiscountBeneficiary || lineDiscountAmount(line) <= 0) return;

    const beneficiaryId = String(line.discountBeneficiaryId || line.discountBeneficiary?.id || "").trim();
    const discountId = String(line.discountRuleId || line.discount_rule_id || "").trim();
    const entitlementGroup = String(line.discountEntitlementGroup || "").trim().toLowerCase();
    const beneficiaryName = String(line.discountBeneficiaryName || line.discountBeneficiary?.full_name || "This beneficiary").trim();

    if (!beneficiaryId || !discountId) {
      throw new Error("Select or register the discount beneficiary before adding the discounted item.");
    }
    if (!["drink", "food", "dessert"].includes(entitlementGroup)) {
      throw new Error(`${line.name || "This item"} must have a Drink, Food, or Dessert discount classification in Admin Menu.`);
    }

    const dailyKey = `${beneficiaryId}:${entitlementGroup}`;
    if (seen.has(dailyKey)) {
      throw new Error(`${beneficiaryName} can redeem only one ${entitlementGroup} item per day.`);
    }
    seen.add(dailyKey);
    claims.push({
      beneficiary_id: beneficiaryId,
      discount_id: discountId,
      entitlement_group: entitlementGroup,
      regular_size: line.discountRegularSize === true || isRegularDrinkSelection(line.selectedOptions || []),
    });
  });

  return claims;
}

function lineNetAmount(line) {
  return Math.max(0, lineGrossAmount(line) - lineDiscountAmount(line));
}

function voucherDiscountRate(voucher) {
  return isWelcomeVoucher(voucher) ? 0.5 : 1;
}

function displayVoucherRewardText(voucher) {
  return isWelcomeVoucher(voucher) ? WELCOME_VOUCHER_REWARD_TEXT : voucher?.reward_text;
}

function getAppliedCartVouchers(lines = []) {
  const byId = new Map();
  (Array.isArray(lines) ? lines : []).forEach((line) => {
    const voucher = line?.appliedVoucher || line?.applied_voucher || null;
    if (!voucher?.id) return;
    const key = String(voucher.id);
    if (!byId.has(key)) byId.set(key, voucher);
  });
  return Array.from(byId.values());
}

function restoreVoucherLine(line) {
  const next = { ...line };
  if (typeof next._origUnitPrice === "number") next.unitPrice = next._origUnitPrice;
  if (typeof next._origDiscountAmount === "number") next.discountAmount = next._origDiscountAmount;
  else delete next.discountAmount;
  delete next._origUnitPrice;
  delete next._origDiscountAmount;
  delete next.appliedVoucher;
  delete next.applied_voucher;
  return next;
}

function cartLoyaltyEligibleTotal(lines = []) {
  const exclusions = welcomeVoucherPaidPartnerExclusions(lines || []);
  return (lines || []).reduce((sum, line) => sum + loyaltyEligibleLineTotal(line,
    Math.max(0, lineNetAmount(line) - (exclusions.get(line.cartItemId)?.amount || 0))), 0);
}

function jsonSafeValue(value) {
  return JSON.parse(JSON.stringify(value, (_key, current) => {
    if (typeof current === "number" && !Number.isFinite(current)) return 0;
    if (typeof current === "undefined" || typeof current === "function" || typeof current === "symbol") return null;
    return current;
  }));
}

function shiftStorageKey(storeId, cashierId, key) {
  return `pos_shift_${key}_${storeId || "no-store"}_${cashierId || "no-cashier"}`;
}

function getLatestShiftRecord(records, storeId, cashierId) {
  const rows = Array.isArray(records) ? records : [];
  const scoped = rows.filter((row) => {
    if (storeId && String(row.store_id || "") !== String(storeId)) return false;
    const mode = getShiftRecordMode(row);
    const isStoreEndDay = mode.includes("end_day") || mode.includes("end day");
    if (cashierId && String(row.cashier_id || "") !== String(cashierId) && !isStoreEndDay) return false;
    return true;
  });
  return [...scoped].sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())[0] || null;
}

function getShiftRecordMode(record) {
  return String(record?.mode || record?.shift_type || record?.type || record?.action || "").toLowerCase();
}

function parseShiftJsonValue(value, fallback = {}) {
  if (!value) return fallback;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
  return typeof value === "object" ? value : fallback;
}

function getShiftStatusFromRecords(records, storeId, cashierId) {
  const latest = getLatestShiftRecord(records, storeId, cashierId);
  const mode = getShiftRecordMode(latest);
  if (mode.includes("end_day") || mode.includes("end day")) return "closed";
  return getShiftRecordMode(latest).includes("open") ? "open" : "closed";
}

function tableDiningKey(value) {
  const label = String(value || "").trim();
  const match = label.match(/^table\s*[-#:]?\s*(\d+)\b/i);
  return match ? `TABLE ${match[1]}` : "";
}

function isTableDiningOption(value) {
  return Boolean(tableDiningKey(value));
}

function isVipRoomDiningOptionName(value) {
  return /^vip\s*room\b/i.test(String(value || "").trim());
}

// ================= MAIN TERMINAL SCREEN =================

export default function POSPage() {
  const supabase = getSupabaseClient();
  useEffect(() => maintainPortalSession(supabase, window, document), [supabase]);
  const [storeId, setStoreId] = useState(null);
  const [assignedAvailabilityStoreId, setAssignedAvailabilityStoreId] = useState(null);
  const [currentStore, setCurrentStore] = useState(null);
  const [storeOrderingStatusSaving, setStoreOrderingStatusSaving] = useState(false);
  const [currentUserId, setCurrentUserId] = useState(null);
  const [canBackdateBooking, setCanBackdateBooking] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [isMounted, setIsMounted] = useState(false);
  const cashierName = isMounted && typeof window !== "undefined" ? (localStorage.getItem("cashier_name") || "Operator") : "Operator";

  // PWA Add To Home Screen Hook States
  const [installPrompt, setInstallPrompt] = useState(null);
  const [showInstallBanner, setShowInstallBanner] = useState(false);

  // Incoming Order Realtime states
  const [incomingOrder, setIncomingOrder] = useState(null);
  const [incomingOrderModalOpen, setIncomingOrderModalOpen] = useState(false);
  const incomingRingtoneRef = useRef(null);
  const seenIncomingOrderIds = useRef(new Set());
  const autoRefreshInFlightRef = useRef(false);
  const catalogSyncsRef = useRef(new Map());
  const catalogAvailabilityRevision = useRef(0);
  const menuAvailabilitySaving = useRef(false);
  const catalogCacheWork = useRef(Promise.resolve());
  async function serializeCatalogCache(work) {
    const result = catalogCacheWork.current.then(work, work);
    catalogCacheWork.current = result.catch(() => {});
    return result;
  }

  const [printerConfig, setPrinterConfig] = useState({ receipt: null, order_slip: null, cup_label: null });
  const [barPrinterCategoryIds, setBarPrinterCategoryIds] = useState([]);
  const [barPrinterCategoryNames, setBarPrinterCategoryNames] = useState([]);
  const [orderSlipPrinterGroups, setOrderSlipPrinterGroups] = useState([]);
  const [items, setItems] = useState([]);
  const [categories, setCategories] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [diningOptions, setDiningOptions] = useState([]);
  const [confirmedBookings, setConfirmedBookings] = useState([]);
  const [bookingTicket, setBookingTicket] = useState(null);
  const [bookingsLoading, setBookingsLoading] = useState(false);
  const bookingFetchVersionRef = useRef(0);
  const [reservationCollections, setReservationCollections] = useState([]);
  const [bookingBusy, setBookingBusy] = useState(false);
  const [bookingError, setBookingError] = useState("");
  const bookingCheckoutKeyRef = useRef(null);
  const [recipeRows, setRecipeRows] = useState([]);
  const [recipeInventoryItems, setRecipeInventoryItems] = useState([]);
  const [recipeCategoryFilter, setRecipeCategoryFilter] = useState("all");
  const [recipeMenuSearch, setRecipeMenuSearch] = useState("");

  const [paymentTypes, setPaymentTypes] = useState([]);
  const [, setTicketTemplates] = useState([]);
  const [discountRules, setDiscountRules] = useState([]);
  const [receiptSettings, setReceiptSettings] = useState(null);

  const [cart, setCart] = useState([]);
  const [loading, setLoading] = useState(true);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [activeCategory, setActiveCategory] = useState("");
  const [menuSearch, setMenuSearch] = useState("");

  const [customerSearch, setCustomerSearch] = useState("");
  const [isCustListOpen, setIsCustListOpen] = useState(false);
  const [attachedCustomer, setAttachedCustomer] = useState(null);
  const [customerDetailsOpen, setCustomerDetailsOpen] = useState(false);
  const [selectedItemForModal, setSelectedItemForModal] = useState(null);
  const [discountBeneficiaryModalOpen, setDiscountBeneficiaryModalOpen] = useState(false);
  const [discountBeneficiaries, setDiscountBeneficiaries] = useState([]);
  const [discountBeneficiariesLoading, setDiscountBeneficiariesLoading] = useState(false);
  const [pendingBeneficiaryRuleName, setPendingBeneficiaryRuleName] = useState("");
  const [pendingBeneficiaryType, setPendingBeneficiaryType] = useState("senior_citizen");
  const discountBeneficiaryResolverRef = useRef(null);
  const [diningOption, setDiningOption] = useState("");
  const [grabOrderNumber, setGrabOrderNumber] = useState("");
  const hasInitializedDining = useRef(false);

  const [voucherModalOpen, setVoucherModalOpen] = useState(false);
  const [availableVouchers, setAvailableVouchers] = useState([]);
  const [appliedVoucher, setAppliedVoucher] = useState(null);
  const [voucherTargetCartItemId, setVoucherTargetCartItemId] = useState(null);
  const [appliedDiscount, setAppliedDiscount] = useState(null);

  const [paymentOpen, setPaymentOpen] = useState(false);
  const [selectedPayment, setSelectedPayment] = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptText, setReceiptText] = useState("");

  const [ticketDrawerOpen, setTicketDrawerOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [savedOpen, setSavedOpen] = useState(false);
  const [originalTicketId, setOriginalTicketId] = useState(null);
  const diningSelectionVersionRef = useRef(0);
  const [savedTickets, setSavedTickets] = useState([]);
  const [savedTicketAuditLogs, setSavedTicketAuditLogs] = useState([]);
  const [savedTicketAuditLoading, setSavedTicketAuditLoading] = useState(false);
  const [activeKitchenTables, setActiveKitchenTables] = useState([]);
  const [savedMode, setSavedMode] = useState("resume");
  const [webOrdersOpen, setWebOrdersOpen] = useState(false);
  const [webOrders, setWebOrders] = useState([]);
  const [changingWebOrderTypeId, setChangingWebOrderTypeId] = useState(null);
  const [splitMode, setSplitMode] = useState(false);
  const [splitSelected, setSplitSelected] = useState([]);
  const [diningOptionPickOpen, setDiningOptionPickOpen] = useState(false);
  const [posMenuOpen, setPosMenuOpen] = useState(false);
  const [gcPurchaseOpen, setGcPurchaseOpen] = useState(false);
  const [gcPurchaseBusy, setGcPurchaseBusy] = useState(false);
  const [gcCashCollected, setGcCashCollected] = useState(0);
  const [manualBookingOpen, setManualBookingOpen] = useState(false);
  const [bookingCalendarOpen, setBookingCalendarOpen] = useState(false);
  const [quotationCalendarOnly, setQuotationCalendarOnly] = useState(false);
  const [managementOpen, setManagementOpen] = useState(false);
  const [managementView, setManagementView] = useState("receipts");
  const [itemsManagementTab, setItemsManagementTab] = useState("items");
  const [itemsManagementSearch, setItemsManagementSearch] = useState("");
  const [itemsUnavailableOnly, setItemsUnavailableOnly] = useState(false);
  const [itemsManagementCategory, setItemsManagementCategory] = useState(null);
  const [optionsManagementGroup, setOptionsManagementGroup] = useState(null);
  const [receiptRows, setReceiptRows] = useState([]);
  const [receiptItemRows, setReceiptItemRows] = useState([]);
  const [receiptRefunds, setReceiptRefunds] = useState({});
  const [chargedDiningReceipt, setChargedDiningReceipt] = useState(null);
  const [selectedReceiptNumber, setSelectedReceiptNumber] = useState("");
  const [reprintingReceipt, setReprintingReceipt] = useState(false);
  const [reprintingOrderSlip, setReprintingOrderSlip] = useState(false);
  const [reprintingCupLabel, setReprintingCupLabel] = useState(false);
  const [reprintingSavedTicket, setReprintingSavedTicket] = useState(null);
  const savedTicketPrintBusy = useRef(false);
  const [startingCash, setStartingCash] = useState("");
  const [shiftCashOpen, setShiftCashOpen] = useState(false);
  const [shiftCashMode, setShiftCashMode] = useState("open");
  const shiftCashSavingRef = useRef(false);
  const [shiftDenominations, setShiftDenominations] = useState({});
  const [shiftRecords, setShiftRecords] = useState([]);
  const [shiftStatus, setShiftStatus] = useState("loading");
  const [xReadingBusy, setXReadingBusy] = useState(false);
  const [xReadingRequest, setXReadingRequest] = useState(null);
  const xReadingBusyRef = useRef(false);
  const xReadingPrintStartedRef = useRef(false);
  const [selectedShiftReportId, setSelectedShiftReportId] = useState("");
  const [printerForm, setPrinterForm] = useState(() => createPrinterProfiles());

  const [toast, setToast] = useState(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [printerPermissionRole, setPrinterPermissionRole] = useState(null);
  const pendingPrinterReconnectRef = useRef(null);
  const [charging, setCharging] = useState(false);
  const [savingTicket, setSavingTicket] = useState(false);
  const [moving, setMoving] = useState(false);
  const [isOfflineMode, setIsOfflineMode] = useState(false);
  const [offlineQueueCount, setOfflineQueueCount] = useState(0);
  const [localDataReady, setLocalDataReady] = useState(false);
  const [offlineSyncing, setOfflineSyncing] = useState(false);
  const [offlineSyncError, setOfflineSyncError] = useState("");
  const [kdsSyncError, setKdsSyncError] = useState("");
  async function appendKdsTicketItems(client, args) {
    const result = await queueKdsAdditions(client, args);
    setKdsSyncError(result.error?.message || "");
    return result;
  }
  const offlineSyncRunningRef = useRef(false);
  const syncOfflineChargesRef = useRef(null);
  const cartAuditSyncRunningRef = useRef(false);
  const syncCartAuditsRef = useRef(null);
  const cartAuditSessionRef = useRef(null);

  // New persistent pointer reference state to bind edited web orders back cleanly
  const [activeWebOrderId, setActiveWebOrderId] = useState(null);
  const [activeWebGcCodes, setActiveWebGcCodes] = useState([]);
  const [activeWebOrderBranchId, setActiveWebOrderBranchId] = useState(null);
  const [activeWebOrderFulfillmentType, setActiveWebOrderFulfillmentType] = useState("");

  const selectedDining = useMemo(
    () => (diningOptions || []).find((d) => String(d.id) === String(diningOption)) || null,
    [diningOptions, diningOption]
  );

  const diningOptionName = selectedDining?.name || "";
  const isGrabDiningOption = /grab/i.test(diningOptionName || "");
  const isShopeeDiningOption = /shopee/i.test(diningOptionName || "");
  const isPandaDiningOption = /panda|foodpanda/i.test(diningOptionName || "");
  const isVipBooking = diningOptionName === "VIP Booking";
  const isVipRoomDiningOption = isVipRoomDiningOptionName(diningOptionName);
  const activeMenuChannel = (isGrabDiningOption || isShopeeDiningOption) ? "grab" : isPandaDiningOption ? "panda" : "standard";
  const trimmedGrabOrderNumber = String(grabOrderNumber || "")
    .trim()
    .replace(isGrabDiningOption ? /^grab[\s-]*/i : isShopeeDiningOption ? /^shopee(?:\s*food)?[\s-]*/i : isVipBooking ? /^vip\s*booking[\s-]*/i : isVipRoomDiningOption ? /^vip\s*room[\s-]*/i : "", "");
  const requiresDiningReference = isGrabDiningOption || isShopeeDiningOption || isVipRoomDiningOption || isVipBooking;
  const diningReferenceLabel = isGrabDiningOption ? "GRAB Order Number" : isShopeeDiningOption ? "ShopeeFood Order Number" : isVipRoomDiningOption ? "VIP Room Reference" : "";
  const diningReferencePrefix = isGrabDiningOption ? "GRAB" : isShopeeDiningOption ? "SHOPEEFOOD" : isVipRoomDiningOption ? "VIP ROOM" : "";
  const diningReferencePlaceholder = (isGrabDiningOption || isShopeeDiningOption) ? "335" : "A1 / Private Event";
  const ticketDiningLabel = requiresDiningReference && trimmedGrabOrderNumber ? `${diningOptionName} ${trimmedGrabOrderNumber}` : diningOptionName;
  const selectedBooking = isVipBooking ? confirmedBookings.find(row => row.id === trimmedGrabOrderNumber) : null;
  const bookingSelectionLocked = Boolean(originalTicketId)
    && (bookingTicket?.id !== originalTicketId || savedTicketBookingLocked(bookingTicket));
  const bookingLabelMetadata = { ...(savedTickets || []).find(row => row.id === originalTicketId), reservation_booking_name: selectedBooking?.customer_name };
  const reservationCredit = Number(selectedBooking?.voucher?.amount || 0);
  const reservationSummary = useMemo(() => reservationCollectionSummary(reservationCollections), [reservationCollections]);
  const reservationExtra = useMemo(() => reservationCollectionSummary(reservationCollections.filter(row => !row.collection_order_id)), [reservationCollections]);
  const itemPriceForChannel = (item, channel = activeMenuChannel) => priceForMenuChannel(item, channel);
  const optionPriceForChannel = (option, channel = activeMenuChannel) => priceForMenuChannel(option, channel);
  const itemAvailableForChannel = (item, channel = activeMenuChannel) => {
    if (channel === "grab") return item?.grab_available !== false;
    if (channel === "panda") return item?.panda_available !== false;
    return true;
  };
  const isItemOrderable = (item) =>
    isMenuItemAvailableAtBranch(item) && itemAvailableForChannel(item);
  const itemForActiveChannel = (item) => {
    const price = itemPriceForChannel(item);
    const variants = Array.isArray(item?.variants)
      ? item.variants.map((group) => ({
          ...group,
          options: Array.isArray(group.options)
            ? group.options.map((option) => ({
                ...option,
                basePrice: Number(option?.price || 0),
                price: optionPriceForChannel(option),
                priceChannel: activeMenuChannel,
              }))
            : [],
        }))
      : [];
    return {
      ...item,
      basePrice: Number(item?.price || 0),
      price,
      variants,
      priceChannel: activeMenuChannel,
      channel_price_label: isShopeeDiningOption ? "SHOPEEFOOD" : activeMenuChannel === "grab" ? "GRAB" : activeMenuChannel === "panda" ? "PANDA" : "",
    };
  };
  const getResolvedBranchId = () => {
    if (activeWebOrderBranchId) return activeWebOrderBranchId;
    if (storeId) return storeId;
    if (typeof window !== "undefined") return localStorage.getItem("pos_store_id") || null;
    return null;
  };
  const getTicketStoreId = (ticket) => ticket?.store_id || ticket?.branch_id || ticket?.storeId || ticket?.branchId || null;
  const isTicketInStore = (ticket, sid) => {
    const ticketStoreId = getTicketStoreId(ticket);
    return Boolean(sid && ticketStoreId && String(ticketStoreId) === String(sid));
  };
  const isTicketInCurrentStore = (ticket, sid = storeId) => isTicketInStore(ticket, sid);
  const assertTicketInCurrentStore = (ticket, actionLabel = "use this saved ticket") => {
    if (isTicketInCurrentStore(ticket)) return;
    throw new Error(`This saved ticket belongs to another store. Sign in to the correct POS branch to ${actionLabel}.`);
  };

  const enrichOrderItemsForKds = (orderItems = []) => {
    const menuItemsById = new Map((items || []).map((item) => [String(item.id), item]));
    return (Array.isArray(orderItems) ? orderItems : []).map((line) => {
      const menuItemId = line?.menuItemId || line?.menu_item_id || line?.id || null;
      const menuItem = menuItemId ? menuItemsById.get(String(menuItemId)) : null;
      return {
        ...line,
        menuItemId,
        menu_item_id: menuItemId,
        category: line?.category || line?.categoryName || line?.category_name || menuItem?.category || menuItem?.category_name || null,
        categoryId: line?.categoryId || line?.category_id || line?.menu_category_id || menuItem?.category_id || menuItem?.menu_category_id || null,
      };
    });
  };

  const buildWebOrderForKds = (order, overrides = {}) => ({
    ...order,
    ...overrides,
    dining_option: webDiningOptionLabel(overrides.fulfillment_type || order?.fulfillment_type || order?.dining_option || order?.order_type),
    fulfillment_type: overrides.fulfillment_type || order?.fulfillment_type || order?.dining_option || null,
    store_id: overrides.store_id || getWebOrderStoreId(order) || activeWebOrderBranchId || storeId || null,
    branch_id: overrides.branch_id || getWebOrderStoreId(order) || activeWebOrderBranchId || storeId || null,
    items: enrichOrderItemsForKds(overrides.items || order?.items || []),
  });

  const fetchOpenTicketLineItems = async (ticketIds = [], sid = storeId) => {
    const ids = [...new Set((ticketIds || []).filter(Boolean).map(String))];
    const grouped = new Map();
    if (ids.length === 0 || !sid) return grouped;

    const { data: parentTickets, error: parentError } = await supabase
      .from("open_tickets")
      .select("id, store_id")
      .in("id", ids)
      .eq("store_id", sid);

    if (parentError) {
      console.warn("Open ticket parent validation skipped:", parentError);
      return grouped;
    }

    const allowedIds = [...new Set((parentTickets || []).filter((ticket) => isTicketInStore(ticket, sid)).map((ticket) => String(ticket.id)))];
    if (allowedIds.length === 0) return grouped;

    const { data, error } = await supabase
      .from("open_ticket_items")
      .select("ticket_id, line_index, item_data")
      .in("ticket_id", allowedIds)
      .order("line_index", { ascending: true });

    if (error) {
      console.warn("Open ticket line-item load skipped:", error);
      return grouped;
    }

    (data || []).forEach((row) => {
      const key = String(row.ticket_id);
      const lines = grouped.get(key) || [];
      lines.push(row.item_data);
      grouped.set(key, lines);
    });
    return grouped;
  };

  const syncOpenTicketLineItems = async (ticketId, ticketItems = [], sid = storeId) => {
    if (!ticketId || !sid) return;

    const { data: parentTicket, error: parentError } = await supabase
      .from("open_tickets")
      .select("id, store_id")
      .eq("id", ticketId)
      .eq("store_id", sid)
      .maybeSingle();

    if (parentError) throw parentError;
    if (!parentTicket?.id || !isTicketInStore(parentTicket, sid)) {
      throw new Error("Saved ticket item sync blocked because this ticket is not assigned to the active POS store.");
    }

    const safeItems = jsonSafeValue(enrichOrderItemsForKds(ticketItems));

    const { error: deleteError } = await supabase
      .from("open_ticket_items")
      .delete()
      .eq("ticket_id", ticketId);

    if (deleteError) {
      console.warn("Open ticket line-item delete skipped:", deleteError);
      return;
    }

    if (safeItems.length === 0) return;

    const rows = safeItems.map((item, index) => ({
      ticket_id: ticketId,
      line_index: index,
      item_data: item,
    }));

    const { error: insertError } = await supabase.from("open_ticket_items").insert(rows);
    if (insertError) throw insertError;
  };

  const stableTicketLineKey = (line) => {
    if (line?.kdsSourceCartItemId) return `cart:${line.kdsSourceCartItemId}`;
    if (line?.cartItemId) return `cart:${line.cartItemId}`;
    const selectedOptions = Array.isArray(line?.selectedOptions)
      ? line.selectedOptions
      : Array.isArray(line?.selected_options)
        ? line.selected_options
        : [];
    return JSON.stringify({
      menuItemId: line?.menuItemId || line?.menu_item_id || line?.id || null,
      name: normalizeLabelLine(line?.name || line?.item_name || ""),
      unitPrice: Number(line?.unitPrice ?? line?.price ?? line?.unit_price ?? 0),
      variantDetails: normalizeLabelLine(line?.variantDetails || line?.variant_details || ""),
      instructions: normalizeLabelLine(line?.instructions || line?.specialInstructions || line?.special_instructions || ""),
      selectedOptions,
      voucherId: line?.appliedVoucher?.id || line?.applied_voucher?.id || null,
      voided: Boolean(line?.voided || line?.isVoided),
    });
  };

  const getAddedTicketLines = (previousItems = [], nextItems = []) => {
    const previousQuantities = new Map();
    (Array.isArray(previousItems) ? previousItems : []).forEach((line) => {
      const key = stableTicketLineKey(line);
      previousQuantities.set(key, (previousQuantities.get(key) || 0) + Number(line?.quantity || line?.qty || 1));
    });

    return (Array.isArray(nextItems) ? nextItems : [])
      .map((line, index) => {
        const key = stableTicketLineKey(line);
        const nextQty = Number(line?.quantity || line?.qty || 1);
        const prevQty = Number(previousQuantities.get(key) || 0);
        previousQuantities.set(key, Math.max(0, prevQty - nextQty));
        const addedQty = Math.max(0, nextQty - prevQty);
        if (addedQty <= 0) return null;
        return {
          ...line,
          quantity: addedQty,
          qty: addedQty,
          kdsSourceCartItemId: line?.kdsSourceCartItemId || line?.cartItemId || line?.id || null,
          cartItemId: `${line?.cartItemId || line?.id || "line"}-add-${Date.now()}-${index}`,
        };
      })
      .filter(Boolean);
  };

  const getKitchenPrinterGroupItems = (lines = []) => {
    const kitchenGroup = kitchenPrinterGroup(orderSlipPrinterGroups);
    if (!kitchenGroup) return [];
    return filterItemsByPrinterGroup(lines, kitchenGroup.categoryIds, kitchenGroup.categoryNames);
  };

  const clearActiveWebOrderContext = () => {
    setActiveWebOrderId(null);
    setActiveWebGcCodes([]);
    setActiveWebOrderBranchId(null);
    setActiveWebOrderFulfillmentType("");
  };

  const showToast = (type, title, message) => {
    setToast({ type, title, message });
    setTimeout(() => setToast(null), 3500);
  };
  const requireOpenTicketShift = () => {
    if (shiftStatus === "open") return true;
    showToast("warn", "Shift Closed", "Open a shift before editing, saving, or charging a ticket.");
    return false;
  };
  useEffect(() => {
    if (shiftStatus !== "closed") return;
    setPaymentOpen(false);
    setSelectedItemForModal(null);
    setScannerOpen(false);
    setVoucherModalOpen(false);
    setDiningOptionPickOpen(false);
  }, [shiftStatus]);

  const loadDiscountBeneficiaries = async () => {
    setDiscountBeneficiariesLoading(true);
    try {
      await ensurePosBeneficiarySession(supabase, currentUserId);
      const beneficiaries = [];
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase
          .from("pos_discount_beneficiaries")
          .select("id, beneficiary_type, full_name, id_number, residency_status, is_active")
          .eq("is_active", true)
          .order("full_name", { ascending: true })
          .order("id", { ascending: true })
          .range(offset, offset + pageSize - 1);
        if (error) throw error;
        beneficiaries.push(...(data || []));
        if ((data || []).length < pageSize) break;
      }
      setDiscountBeneficiaries(beneficiaries);
      return beneficiaries;
    } catch (error) {
      showToast("error", "Beneficiary List Failed", error.message || "Could not load saved discount beneficiaries.");
      return [];
    } finally {
      setDiscountBeneficiariesLoading(false);
    }
  };

  const requestDiscountBeneficiary = ({ rule } = {}) => {
    const ruleName = rule?.name || rule?.discount_name || "Discount beneficiary";
    setPendingBeneficiaryRuleName(ruleName);
    setPendingBeneficiaryType(requiredBeneficiaryTypeForRule(rule));
    setDiscountBeneficiaryModalOpen(true);
    void loadDiscountBeneficiaries();
    return new Promise((resolve) => {
      discountBeneficiaryResolverRef.current = resolve;
    });
  };

  const closeDiscountBeneficiaryModal = () => {
    discountBeneficiaryResolverRef.current?.(null);
    discountBeneficiaryResolverRef.current = null;
    setDiscountBeneficiaryModalOpen(false);
  };

  const selectDiscountBeneficiary = (entry) => {
    discountBeneficiaryResolverRef.current?.(entry || null);
    discountBeneficiaryResolverRef.current = null;
    setDiscountBeneficiaryModalOpen(false);
  };

  const saveDiscountBeneficiary = async ({ beneficiaryType, residencyStatus, fullName, idNumber }) => {
    await ensurePosBeneficiarySession(supabase, currentUserId);
    const { data, error } = await supabase.rpc("save_pos_discount_beneficiary", {
      p_beneficiary_type: beneficiaryType,
      p_full_name: fullName,
      p_id_number: idNumber,
      p_residency_status: residencyStatus,
    });
    if (error) {
      showToast("error", "Beneficiary Save Failed", error.message);
      throw new Error(error.message);
    }

    const saved = Array.isArray(data) ? data[0] : data;
    await loadDiscountBeneficiaries();
    if (saved?.id) {
      if (beneficiaryMatchesRule(saved.beneficiary_type, pendingBeneficiaryType)) {
        selectDiscountBeneficiary(saved);
      } else {
        showToast("success", "Beneficiary Saved", `Saved as ${beneficiaryTypeLabel(saved.beneficiary_type)}. Choose the matching item discount to apply this ID.`);
      }
    }
    if (!saved?.id) throw new Error("No saved beneficiary was returned. Please try again.");
    return true;
  };

  const refreshOfflineQueueCount = async () => {
    const pending = await listPendingOutbox({ entityType: "pos_sale", limit: 10000 });
    setOfflineQueueCount(pending.length);
    setOfflineSyncError(pending.find((entry) => entry.last_error)?.last_error || "");
    return pending.length;
  };

  const getCartAuditSessionId = () => {
    if (!cartAuditSessionRef.current) cartAuditSessionRef.current = crypto.randomUUID();
    return cartAuditSessionRef.current;
  };

  const replayCartAuditEvent = async (event) => {
    const { error } = await supabase.rpc("log_pos_cart_event", {
      p_client_event_id: event.client_event_id,
      p_cart_session_id: event.cart_session_id,
      p_store_id: event.store_id,
      p_action: event.action,
      p_item_data: event.item_data,
      p_cart_context: event.cart_context || {},
    });
    if (error) throw new Error(`Saving POS cart audit: ${error.message}`);
  };

  const recordCartAuditEvent = async (action, line, context = {}) => {
    const resolvedStoreId = getResolvedBranchId();
    if (!resolvedStoreId || !currentUserId || !line) return;

    const event = {
      client_event_id: crypto.randomUUID(),
      cart_session_id: getCartAuditSessionId(),
      store_id: resolvedStoreId,
      action,
      item_data: jsonSafeValue(line),
      cart_context: jsonSafeValue({
        dining_option: ticketDiningLabel || diningOptionName || null,
        saved_ticket_id: originalTicketId || null,
        web_order_id: activeWebOrderId || null,
        shift_id: activeShiftRecord?.id || null,
        ...context,
      }),
    };

    try {
      const queued = await enqueueOutbox({
        operation: "create",
        entityType: "pos_cart_audit",
        payload: event,
        storeId: resolvedStoreId,
        userId: currentUserId,
        idempotencyKey: event.client_event_id,
      });
      try {
        await replayCartAuditEvent(event);
        await markOutboxSynced(queued.id);
      } catch (error) {
        await markOutboxFailed(queued.id, error);
        console.warn("POS cart audit queued for retry:", error);
      }
    } catch (error) {
      console.error("POS cart audit could not be queued:", error);
    }
  };

  async function syncOfflineCartAudits() {
    if (!localDataReady || !currentUserId || !storeId || cartAuditSyncRunningRef.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    cartAuditSyncRunningRef.current = true;
    try {
      const queue = await listPendingOutbox({ entityType: "pos_cart_audit", limit: 200 });
      for (const queued of queue) {
        try {
          await replayCartAuditEvent(queued.payload);
          await markOutboxSynced(queued.id);
        } catch (error) {
          await markOutboxFailed(queued.id, error);
          console.warn("POS cart audit retry failed:", error);
          if (isProbablyOfflineError(error)) break;
        }
      }
    } finally {
      cartAuditSyncRunningRef.current = false;
    }
  }

  const queueOfflineCharge = async (draft) => {
    const idempotencyKey = draft?.idempotency_key || draft?.offline_id || `pos-${crypto.randomUUID()}`;
    await enqueueOutbox({
      operation: "create",
      entityType: "pos_sale",
      payload: { ...draft, idempotency_key: idempotencyKey, offline_id: idempotencyKey },
      storeId: draft?.store_id || draft?.branch_id || getResolvedBranchId(),
      userId: draft?.cashier_id || currentUserId || "",
      idempotencyKey,
    });
    await refreshOfflineQueueCount();
  };

  async function replayOfflineCharge(draft) {
    const resolvedBranchId = draft?.store_id || draft?.branch_id || getResolvedBranchId();
    const draftCart = Array.isArray(draft?.cart) ? draft.cart : [];
    if (!resolvedBranchId || draftCart.length === 0) {
      throw new Error("Offline sale is missing branch or item details.");
    }

    const offlineIdempotencyKey = draft?.idempotency_key || draft?.offline_id;
    if (offlineIdempotencyKey) {
      const { data: existingOrder, error: existingError } = await supabase
        .from("orders")
        .select("id, order_number, receipt_number")
        .eq("client_idempotency_key", offlineIdempotencyKey)
        .maybeSingle();
      if (existingError) throw new Error(`Checking previously uploaded sale: ${existingError.message}`);
      if (existingOrder) return { orderRow: existingOrder, generatedReceiptNumber: existingOrder.receipt_number || existingOrder.order_number };
    }

    const { data: receiptData, error: receiptErr } = await supabase.rpc("generate_receipt_number", {
      p_store_id: resolvedBranchId,
    });
    if (receiptErr) throw new Error(`Generating receipt number: ${receiptErr.message}`);
    const receiptRow = Array.isArray(receiptData) ? receiptData[0] : receiptData;
    const generatedReceiptNumber = receiptRow?.receipt_number;
    if (!generatedReceiptNumber) throw new Error("No receipt number was returned by the database.");

    const replayPaymentSplits = paymentSplitEntries(draft.payment_splits, draft.payment, Number(draft.total || 0));
    const { data: orderRow, error: orderErr } = await supabase
      .from("orders")
      .insert([{
        order_number: generatedReceiptNumber,
        receipt_number: generatedReceiptNumber,
        receipt_sequence: receiptRow.receipt_sequence || null,
        receipt_date: receiptRow.receipt_date || null,
        client_idempotency_key: offlineIdempotencyKey || null,
        store_id: resolvedBranchId,
        branch_id: resolvedBranchId,
        customer_id: draft.customer?.id || null,
        loyalty_member_id: draft.customer?.id || null,
        customer_name: draft.customer?.name || null,
        items: enrichOrderItemsForKds(draftCart),
        subtotal: Number(draft.grossTotal || 0),
        total: Number(draft.total || 0),
        discount: Number(draft.discount || 0),
        gross_amount: Number(draft.grossTotal || 0),
        discount_amount: Number(draft.discount || 0),
        net_amount: Number(draft.total || 0),
        order_type: draft.diningOption || "POS ORDER",
        cashier_id: draft.cashier_id || currentUserId || null,
        paid_at: draft.created_at || new Date().toISOString(),
        status: "paid",
        payment_method: draft.payment || "Offline Sync",
        source_metadata: {
          ...(draft.source_metadata || {}),
          offline_idempotency_key: offlineIdempotencyKey || null,
          payment_splits: replayPaymentSplits,
          payment_label: draft.payment || "Offline Sync",
        },
        dining_option: draft.diningOption || "POS ORDER",
      }])
      .select("*")
      .single();
    if (orderErr) throw new Error(`Saving offline sale: ${orderErr.message}`);

    const itemRows = draftCart.map((line) => ({
      source_metadata: receiptLineMetadata(line),
      order_id: orderRow.id,
      menu_item_id: line.id,
      name: line.name,
      category_name: line.category || line.categoryName || null,
      quantity: line.quantity,
      unit_price: line.unitPrice,
      line_total: lineNetAmount(line),
      gross_amount: lineGrossAmount(line),
      discount_amount: lineDiscountAmount(line),
      net_amount: lineNetAmount(line),
    }));
    const { error: itemsErr } = await supabase.from("order_items").insert(itemRows);
    if (itemsErr) throw new Error(`Saving offline sale items: ${itemsErr.message}`);

    try {
      await deductInventoryForOrder(supabase, orderRow.id, draftCart, draft.cashier_id || currentUserId);
    } catch (inventoryError) {
      console.warn("Offline synced sale inventory deduction skipped:", inventoryError);
    }

    if (draft.customer?.id) {
      try {
        const draftLoyaltyEligibleTotal = excludesFunctionRoomLoyalty(orderRow) ? 0 : cartLoyaltyEligibleTotal(draftCart);
        await awardMemberLoyaltyPoints(draft.customer.id, calcLoyaltyPoints(draftLoyaltyEligibleTotal), draft.total, orderRow.id);
      } catch (loyaltyError) {
        console.warn("Offline synced sale loyalty update skipped:", loyaltyError);
      }
    }

    if (draft.sendToKds !== false) {
      const { error: kdsErr } = await upsertKdsTicket(supabase, {
        sourceType: "pos",
        order: { ...orderRow, items: enrichOrderItemsForKds(draftCart) },
        status: "preparing",
      });
      if (kdsErr) console.warn("Offline synced sale KDS update skipped:", kdsErr);
    }

    await cacheCompletedReceipt({ ...orderRow, receipt_number: generatedReceiptNumber }, draftCart, draft.customer, resolvedBranchId)
      .catch(error => console.warn("Synced receipt cache write failed", error));
    return { orderRow, generatedReceiptNumber };
  }

  async function syncOfflineCharges({ silent = false } = {}) {
    if (!localDataReady || !currentUserId || !storeId || offlineSyncRunningRef.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    offlineSyncRunningRef.current = true;
    setOfflineSyncing(true);
    try {
      await syncOfflineCartAudits();
      const queue = await listPendingOutbox({ entityType: "pos_sale", limit: 100 });
      if (queue.length === 0) {
        setOfflineQueueCount(0);
        setOfflineSyncError("");
        setIsOfflineMode(false);
        return;
      }
      const { session, error: sessionError } = await getStableSession(supabase);
      if (sessionError || !session || session.user.id !== currentUserId) {
        throw new Error("POS session is unavailable. Sign in again on this device to sync its saved sales.");
      }

      let synced = 0;
      let failed = 0;
      for (const queued of queue) {
        try {
          await replayOfflineCharge(queued.payload);
          await markOutboxSynced(queued.id);
          synced += 1;
        } catch (error) {
          failed += 1;
          await markOutboxFailed(queued.id, error?.message || String(error));
          console.warn("Offline sale sync failed:", error);
          if (isProbablyOfflineError(error)) break;
        }
      }

      await refreshOfflineQueueCount();
      setIsOfflineMode(navigator.onLine === false);
      if (synced > 0) {
        fetchReceiptLogs().catch((error) => console.warn("Receipt refresh after offline sync failed:", error));
        if (!silent) showToast("success", "Offline Sales Synced", `${synced} queued sale${synced === 1 ? "" : "s"} uploaded.`);
      }
      if (failed > 0 && !silent) showToast("warn", "Sales Still Pending", "See the sync error above the ticket. Your queued sales remain on this device.");
    } catch (error) {
      setOfflineSyncError(error?.message || String(error));
      console.warn("Offline charge sync failed:", error);
    } finally {
      offlineSyncRunningRef.current = false;
      setOfflineSyncing(false);
    }
  }

  useEffect(() => {
    syncOfflineChargesRef.current = syncOfflineCharges;
    syncCartAuditsRef.current = syncOfflineCartAudits;
  });

  const calcTotal = (lines) =>
    (lines || []).reduce((sum, i) => {
      if (isVoidedLine(i)) return sum;
      return sum + lineNetAmount(i);
    }, 0);

  const subtotal = useMemo(() => calcTotal(cart), [cart]);
  const activeDiscountRules = useMemo(
    () => (discountRules || []).filter((rule) => isPosDiscountRuleCurrentlyActive(rule)),
    [discountRules]
  );
  const itemDiscountRules = useMemo(
    () => activeDiscountRules.filter((rule) => String(rule.scope || "").toLowerCase() === "item"),
    [activeDiscountRules]
  );
  const orderDiscountRules = useMemo(
    () => activeDiscountRules.filter((rule) => isWholeOrderDiscountRule(rule)),
    [activeDiscountRules]
  );

  useEffect(() => {
    if (!appliedDiscount) return;
    const stillAllowed = orderDiscountRules.some((rule) => String(rule.id) === String(appliedDiscount.id));
    if (!stillAllowed) setAppliedDiscount(null);
  }, [appliedDiscount, orderDiscountRules]);

  const removeCartItemAt = (index) => {
    const removedLine = cart[index];
    setCart((prev) => prev.filter((_, idx) => idx !== index));
    setVoucherTargetCartItemId(null);
    if (removedLine) {
      void recordCartAuditEvent("item_removed", removedLine, {
        operation: "remove_button",
        cart_line_count_before: cart.length,
        cart_line_count_after: Math.max(0, cart.length - 1),
      });
    }
    showToast("info", "Item Removed", "The item was removed from the active ticket.");
  };

  const handleApplyOrderDiscount = (rule) => {
    if (!rule) {
      setAppliedDiscount(null);
      return;
    }

    const resolvedRule = promptForVariableDiscount(rule, subtotal);
    if (!resolvedRule) return;
    setAppliedDiscount(resolvedRule);
  };

  const discountAmount = useMemo(() => {
    const amt = discountAmountFromRule(appliedDiscount, subtotal);
    return Math.max(0, Math.min(subtotal, amt));
  }, [appliedDiscount, subtotal]);

  const totalDue = useMemo(() => Math.max(0, subtotal - discountAmount), [subtotal, discountAmount]);
  const itemCount = useMemo(() => cart.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0), [cart]);

  const selectedCartItem = useMemo(() => cart.find((x) => x.cartItemId === voucherTargetCartItemId) || null, [cart, voucherTargetCartItemId]);
  const ticketTitle = isVipBooking ? bookingDisplayLabel(ticketDiningLabel, confirmedBookings, bookingLabelMetadata) : activeWebOrderId ? `Web Order: #${activeWebOrderId.slice(0,8).toUpperCase()}` : (ticketDiningLabel || "Select Dining Option");
  const ticketSubtitle = attachedCustomer?.name ? `Loyalty Member: ${attachedCustomer.name}` : "Walk-in Customer";
  const activeShiftRecord = useMemo(() => {
    if (shiftStatus !== "open") return null;
    const latest = getLatestShiftRecord(shiftRecords, storeId, currentUserId);
    return getShiftRecordMode(latest).includes("open") ? latest : null;
  }, [shiftRecords, storeId, currentUserId, shiftStatus]);
  const activeShiftStartMs = useMemo(() => {
    const stamp = activeShiftRecord?.created_at;
    if (!stamp) return null;
    const parsed = coerceReceiptTimestamp(stamp);
    return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
  }, [activeShiftRecord]);
  const fetchConfirmedBookings = useCallback(async () => {
    if (!storeId) return;
    const version = ++bookingFetchVersionRef.current;
    setBookingsLoading(true);
    try {
      const [listResult, ticketResult, savedTicketResult] = await Promise.all([
        supabase.rpc("list_pos_confirmed_bookings", { p_store_id: storeId }),
        originalTicketId ? supabase.rpc("get_pos_saved_ticket_booking", { p_store_id: storeId, p_ticket_id: originalTicketId }) : Promise.resolve({ data: null }),
        originalTicketId ? supabase.from("open_tickets").select("id, order_type")
          .eq("id", originalTicketId).eq("store_id", storeId).maybeSingle() : Promise.resolve({ data: null }),
      ]);
      if (version !== bookingFetchVersionRef.current) return;
      if (listResult.error || ticketResult.error || savedTicketResult.error) throw listResult.error || ticketResult.error || savedTicketResult.error;
      setBookingTicket(savedTicketResult.data);
      setConfirmedBookings(bookingsForSavedTicket(listResult.data || [], ticketResult.data,
        Boolean(originalTicketId) && savedTicketBookingLocked(savedTicketResult.data)));
      setBookingError("");
    } catch (error) {
      if (version === bookingFetchVersionRef.current) setBookingError(error.message || "Unable to load bookings. Tap Refresh to retry.");
      throw error;
    } finally {
      if (version === bookingFetchVersionRef.current) setBookingsLoading(false);
    }
  }, [storeId, supabase, originalTicketId]);
  useEffect(() => {
    if (isVipBooking) fetchConfirmedBookings().catch(() => {});
  }, [isVipBooking, originalTicketId, fetchConfirmedBookings]);
  const fetchReservationCollections = useCallback(async () => {
    if (!storeId) return [];
    const from = activeShiftStartMs ? new Date(activeShiftStartMs).toISOString() : new Date().toISOString();
    const { data, error } = await supabase.rpc("list_pos_reservation_collections", { p_store_id: storeId, p_from: from });
    if (error) throw error;
    setReservationCollections(data || []);
    return data || [];
  }, [storeId, activeShiftStartMs, supabase]);
  useEffect(() => {
    setConfirmedBookings([]);
    setReservationCollections([]);
    fetchConfirmedBookings().catch(() => {});
    fetchReservationCollections().catch(error => setBookingError(error.message));
  }, [fetchConfirmedBookings, fetchReservationCollections]);
  useEffect(() => {
    if (!storeId) return;
    const channel = supabase.channel(`pos-reservation-receipts-${storeId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "orders", filter: `store_id=eq.${storeId}` }, event => {
        if (event.new?.source_metadata?.transaction_kind !== "booking_reservation_fee") return;
        fetchConfirmedBookings().catch(error => setBookingError(error.message));
        fetchReceiptLogs({ force: true }).catch(error => setBookingError(error.message));
      }).subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [storeId, supabase, fetchConfirmedBookings]);
  const bookingControl = isVipBooking ? <BookingReservationSelector
    bookings={confirmedBookings} selectedId={trimmedGrabOrderNumber} busy={bookingBusy || charging} loading={bookingsLoading} selectionLocked={bookingSelectionLocked}
    error={bookingError} onRefresh={() => fetchConfirmedBookings().catch(() => {})}
    onSelect={id => { setGrabOrderNumber(id); bookingCheckoutKeyRef.current = crypto.randomUUID(); }}
    onCollect={async (id, method) => {
      if (!confirm("Record this reservation fee as received/verified in the current shift? Do not record money already included in an earlier shift.")) return;
      setBookingBusy(true);
      try {
        const { data, error } = await supabase.rpc("collect_booking_reservation_fee", { p_booking_id: id, p_store_id: storeId, p_method: method });
        if (error) throw error;
        await Promise.all([fetchConfirmedBookings(), fetchReservationCollections(), fetchReceiptLogs({ force: true })]);
        if (data.collection_order_id) {
          const result = await supabase.from("orders").select("*").eq("id", data.collection_order_id).eq("store_id", storeId).single();
          if (result.error) throw result.error;
          const order = result.data;
          setReceiptText(buildReceiptText({ receiptSettings, order, cart: order.items || [],
            diningOptionName: "Reservation Fee", payment: order.payment_method, customer: null,
            subtotal: Number(order.subtotal), discount: 0, total: Number(order.total), store: currentStore, cashierName }));
          setReceiptOpen(true);
        }
        showToast("success", "Reservation Fee Recorded", data.code);
      } catch (error) { setBookingError(error.message); }
      finally { setBookingBusy(false); }
    }} /> : null;
  const selectedReceipt = useMemo(
    () => receiptRows.find((row) => row.receipt_number === selectedReceiptNumber) || receiptRows[0] || null,
    [receiptRows, selectedReceiptNumber]
  );
  const receiptRowsWithDaySeparators = useMemo(() => {
    const entries = [];
    let currentDay = "";
    (receiptRows || []).forEach((row) => {
      const day = formatReceiptDayLabel(receiptDisplayTimestamp(row));
      if (day !== currentDay) {
        currentDay = day;
        entries.push({ type: "day", key: `day-${day}`, label: day });
      }
      entries.push({ type: "receipt", key: `receipt-${row.receipt_number}`, row });
    });
    return entries;
  }, [receiptRows]);
  const selectedReceiptItems = useMemo(
    () => {
      const rows = receiptItemRows.filter((row) => row.receipt_number === selectedReceipt?.receipt_number);
      if (rows.length || !selectedReceipt?.receipt_number) return reservationReceiptItems(selectedReceipt, rows);
      return normalizeReceiptSourceItems(selectedReceipt);
    },
    [receiptItemRows, selectedReceipt]
  );
  const shiftSummary = useMemo(() => {
    const todayKey = formatDate(new Date());
    const rows = (receiptRows || []).filter((row) => {
      const stamp = receiptDisplayTimestamp(row);
      if (!stamp) return true;
      if (activeShiftStartMs) {
        const parsed = coerceReceiptTimestamp(stamp);
        if (!Number.isNaN(parsed.getTime())) return parsed.getTime() >= activeShiftStartMs;
      }
      return formatDate(stamp) === todayKey;
    });
    const itemRefundsByReceipt = new Map();
    (receiptItemRows || []).forEach((item) => {
      const itemStatus = String(item?.status || "").toLowerCase();
      if (!item?.receipt_number || (!item.refunded_at && !itemStatus.includes("refund"))) return;
      const current = itemRefundsByReceipt.get(String(item.receipt_number)) || 0;
      itemRefundsByReceipt.set(String(item.receipt_number), current + Math.abs(Number(item.refund_amount || item.net_sales || item.gross_sales || 0)));
    });
    const rowStatus = (r) => String(r.status || "").toLowerCase();
    const isPartialRefund = (r) => rowStatus(r).includes("partial");
    const isFullRefund = (r) => rowStatus(r).includes("refund") && !isPartialRefund(r);
    const rowRefundAmount = (r) => {
      const itemRefund = itemRefundsByReceipt.get(String(r.receipt_number)) || 0;
      if (isPartialRefund(r)) return itemRefund || Math.abs(Number(r.refund_amount || 0));
      return Math.abs(Number(r.refund_amount || itemRefund || (isFullRefund(r) ? (r.net_sales || r.total_collected || 0) : 0)));
    };
    const refundRows = rows.filter((r) => rowRefundAmount(r) > 0);
    const normalizePaymentKey = (value) => String(value || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
    const paymentMatches = (value, keys) => keys.map(normalizePaymentKey).includes(normalizePaymentKey(value));
    const rowPaymentEntries = (row) =>
      paymentSplitEntries(
        row?.payment_splits || row?.source_metadata?.payment_splits,
        row?.payment_type,
        Number(row?.total_collected || row?.net_sales || 0)
      );
    const paymentGrossTotal = (...keys) =>
      rows
        .reduce(
          (sum, r) =>
            sum +
            rowPaymentEntries(r)
              .filter((entry) => paymentMatches(entry.method, keys))
              .reduce((entrySum, entry) => entrySum + Number(entry.amount || 0), 0),
          0
        );
    const paymentNetTotal = (...keys) =>
      rows.reduce((sum, r) => {
        const entries = rowPaymentEntries(r);
        const paidTotal = entries.reduce((entrySum, entry) => entrySum + Number(entry.amount || 0), 0) || Number(r.total_collected || r.net_sales || 0) || 1;
        const refundAmount = r.source_metadata?.reservation_excess_refund ? 0 : rowRefundAmount(r);
        return (
          sum +
          entries
            .filter((entry) => paymentMatches(entry.method, keys))
            .reduce((entrySum, entry) => {
              const amount = Number(entry.amount || 0);
              const refundShare = refundAmount * (amount / paidTotal);
              return entrySum + Math.max(0, amount - refundShare);
            }, 0)
        );
      }, 0);
    const paymentCount = (...keys) =>
      rows.reduce((sum, r) => {
        const entries = rowPaymentEntries(r);
        return sum + (entries.some((entry) => paymentMatches(entry.method, keys)) ? 1 : 0);
      }, 0);
    const paymentRefundTotal = (...keys) =>
      rows.reduce((sum, r) => {
        const refundAmount = rowRefundAmount(r);
        if (!refundAmount) return sum;
        const entries = rowPaymentEntries(r);
        const paidTotal = entries.reduce((entrySum, entry) => entrySum + Number(entry.amount || 0), 0) || Number(r.total_collected || r.net_sales || 0) || 1;
        return (
          sum +
          entries
            .filter((entry) => paymentMatches(entry.method, keys))
            .reduce((entrySum, entry) => entrySum + refundAmount * (Number(entry.amount || 0) / paidTotal), 0)
        );
      }, 0);
    const knownPaymentKeys = ["cash", "gcash", "qrph", "grabfood", "grab dine out", "grabdineout", "card", "panda", "foodpanda", "no payment required", "nopaymentrequired"];
    const additionalMethods = [...new Set(rows.flatMap(rowPaymentEntries).map((entry) => entry.method))].filter((method) => !paymentMatches(method, knownPaymentKeys));
    const cashPayments = paymentGrossTotal("cash") + reservationExtra.cash;
    const excessAdvanceRefunds = rows.reduce((sum, row) => sum + Number(row.source_metadata?.reservation_excess_refund || 0), 0);
    const cashRefunds = paymentRefundTotal("cash") + excessAdvanceRefunds;
    const grossSales = rows.reduce((sum, r) => sum + Number(r.gross_sales || r.total_collected || r.net_sales || 0), 0);
    const discounts = rows.reduce((sum, r) => sum + Number(r.discounts || r.discount || 0), 0);
    const discountBreakdown = buildShiftDiscountBreakdown(rows, receiptItemRows);
    const refunds = refundRows.reduce((sum, r) => sum + rowRefundAmount(r), 0);
    const collectedSales = rows.reduce((sum, r) => sum + Number(r.total_collected || r.net_sales || 0), 0);
    const netSales = collectedSales - refunds;
    return {
      grossSales,
      refunds,
      discounts,
      discountBreakdown,
      netSales,
      cashPayments,
      gcCashCollected,
      reservationFeeCollected: reservationSummary.total,
      reservationQrphCollected: reservationSummary.payments.QRPH,
      reservationCashCollected: reservationSummary.cash,
      reservationCollectionPayments: reservationExtra.payments,
      reservationCashAdjustment: reservationExtra.cash,
      reservationCollections,
      cashRefunds,
      expectedCash: Number(startingCash || 0) + cashPayments + gcCashCollected - cashRefunds,
      payments: {
        ...Object.fromEntries(additionalMethods.map((method) => [method, paymentNetTotal(method)])),
        Cash: paymentNetTotal("cash") + reservationExtra.payments.Cash - excessAdvanceRefunds,
        Gcash: paymentNetTotal("gcash"),
        QRPH: paymentNetTotal("qrph") + reservationExtra.payments.QRPH,
        GrabFood: paymentNetTotal("grabfood"),
        "Grab Dine Out": paymentNetTotal("grab dine out", "grabdineout"),
        Card: paymentNetTotal("card") + reservationExtra.payments.Card,
        Panda: paymentNetTotal("panda", "foodpanda"),
        "No Payment Required": paymentNetTotal("no payment required", "nopaymentrequired"),
      },
      paymentTransactions: {
        ...Object.fromEntries(additionalMethods.map((method) => [method, paymentCount(method)])),
        Cash: paymentCount("cash"),
        Gcash: paymentCount("gcash"),
        QRPH: paymentCount("qrph"),
        GrabFood: paymentCount("grabfood"),
        "Grab Dine Out": paymentCount("grab dine out", "grabdineout"),
        Card: paymentCount("card"),
        Panda: paymentCount("panda", "foodpanda"),
        "No Payment Required": paymentCount("no payment required", "nopaymentrequired"),
      },
    };
  }, [receiptRows, receiptItemRows, startingCash, activeShiftStartMs, gcCashCollected, reservationCollections, reservationSummary, reservationExtra]);
  useEffect(() => {
    if (!xReadingRequest || xReadingPrintStartedRef.current) return;
    xReadingPrintStartedRef.current = true;
    const print = async () => {
      try {
        if (shiftStatus !== "open" || storeId !== xReadingRequest.storeId || activeShiftRecord?.id !== xReadingRequest.shiftId) {
          throw new Error("The active shift changed. Open Shift and print the X-reading again.");
        }
        const reportText = buildEndDayReportText({
          store: currentStore, cashierName, startingCash, interim: true, title: "X-READING REPORT",
          summary: { ...shiftSummary, shiftStartedAt: activeShiftRecord.created_at }, printedAt: new Date(),
        });
        setReceiptText(reportText);
        setReceiptOpen(true);
        await printByRoleWhenReady("receipt", reportText);
        showToast("success", "X-Reading Printed", "Current totals printed. The shift remains open.");
      } catch (error) {
        showToast("error", "X-Reading Not Printed", error.message || "Check the receipt printer and try again.");
      } finally {
        setXReadingRequest(null);
        setXReadingBusy(false);
        xReadingBusyRef.current = false;
        xReadingPrintStartedRef.current = false;
      }
    };
    void print();
  }, [xReadingRequest, shiftSummary, shiftStatus, storeId, activeShiftRecord, currentStore, cashierName, startingCash]);
  const shiftSalesRows = useMemo(() => {
    const todayKey = formatDate(new Date());
    const todaysRows = (receiptRows || []).filter((row) => {
      const stamp = receiptDisplayTimestamp(row);
      if (!stamp) return true;
      if (activeShiftStartMs) {
        const parsed = coerceReceiptTimestamp(stamp);
        if (!Number.isNaN(parsed.getTime())) return parsed.getTime() >= activeShiftStartMs;
      }
      return formatDate(stamp) === todayKey;
    });
    return [...reservationCollections.filter(row => !row.collection_order_id).map(row => ({ receipt: row.code, time: formatReceiptTime(row.collected_at), payment: row.payment_method, dining: `Reservation Fee Collected · ${row.customer_name}`, status: "Collected", total: Number(row.amount) })), ...todaysRows.map((row) => ({
      receipt: row.receipt_number,
      time: receiptDisplayTimestamp(row) ? formatReceiptTime(receiptDisplayTimestamp(row)) : row.date,
      payment: row.payment_type || "Other",
      dining: bookingReceiptLabel(row),
      status: row.status || "Closed",
      total: Number(row.total_collected || row.net_sales || 0),
    }))];
  }, [receiptRows, activeShiftStartMs, reservationCollections]);
  const closedShiftReportRecords = useMemo(() => {
    return (shiftRecords || [])
      .filter((record) => {
        const mode = getShiftRecordMode(record);
        if (!(mode.includes("close") || mode.includes("end_day"))) return false;
        if (storeId && String(record.store_id || "") !== String(storeId)) return false;
        if (mode.includes("end_day")) return true;
        if (!record.cashier_id || !currentUserId) return true;
        return String(record.cashier_id) === String(currentUserId);
      })
      .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
  }, [shiftRecords, storeId, currentUserId]);
  const selectedShiftReportRecord = useMemo(() => {
    return closedShiftReportRecords.find((record) => String(record.id) === String(selectedShiftReportId)) || closedShiftReportRecords[0] || null;
  }, [closedShiftReportRecords, selectedShiftReportId]);
  const itemsByManagementCategory = useMemo(() => {
    const map = new Map();
    const search = itemsManagementSearch.trim().toLowerCase();
    const categoryNames = (categories || []).map((cat) => cat?.name || cat?.label || cat).filter(Boolean);
    categoryNames.forEach((name) => map.set(name, []));
    (items || [])
      .filter((item) => !itemsUnavailableOnly || item.item_stock_is_available === false)
      .filter((item) => !search || `${item.name || ""} ${item.category || ""}`.toLowerCase().includes(search))
      .forEach((item) => {
        const key = item.category || "Uncategorized";
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(item);
      });
    return Array.from(map.entries())
      .map(([name, rows]) => ({ name, rows: rows.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))) }))
      .filter((group) => group.rows.length > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [categories, items, itemsManagementSearch, itemsUnavailableOnly]);
  const activeItemsManagementCategory = itemsByManagementCategory.some(group => group.name === itemsManagementCategory) ? itemsManagementCategory : null;
  const displayedManagementCategories = activeItemsManagementCategory === null ? itemsByManagementCategory
    : itemsByManagementCategory.filter(group => group.name === activeItemsManagementCategory);

  const visibleMenuItems = useMemo(() => {
    const search = menuSearch.trim().toLowerCase();
    return (items || [])
      .filter((item) => isMenuVisibleOn(item, "pos") && !categories.some((category) => category.name === item.category && !isMenuVisibleOn(category, "pos")))
      .filter((item) => {
        if (search) return true;
        return activeCategory ? item.category === activeCategory : item.is_featured === true;
      })
      .filter((item) => !search || `${item.name || ""} ${item.category || ""}`.toLowerCase().includes(search))
      .map((item) => itemForActiveChannel(item));
  }, [items, categories, activeCategory, menuSearch, activeMenuChannel]);

  const recipeCategoryOptions = useMemo(() => {
    return Array.from(new Set((items || []).map((item) => item.category || "Uncategorized")))
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  }, [items]);

  const recipesByMenuItem = useMemo(() => {
    const map = new Map();
    (recipeRows || []).forEach((row) => {
      const key = String(row.menu_item_id || "");
      if (!key) return;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(row);
    });
    return map;
  }, [recipeRows]);

  const recipeMenuItemsByCategory = useMemo(() => {
    const search = recipeMenuSearch.trim().toLowerCase();
    const grouped = new Map();
    (items || [])
      .filter((item) => {
        const category = item.category || "Uncategorized";
        if (recipeCategoryFilter !== "all" && category !== recipeCategoryFilter) return false;
        if (!search) return true;
        return `${item.name || ""} ${category}`.toLowerCase().includes(search);
      })
      .sort((a, b) => String(a.category || "").localeCompare(String(b.category || "")) || String(a.name || "").localeCompare(String(b.name || "")))
      .forEach((item) => {
        const category = item.category || "Uncategorized";
        if (!grouped.has(category)) grouped.set(category, []);
        grouped.get(category).push(item);
      });
    return Array.from(grouped.entries()).map(([name, rows]) => ({ name, rows }));
  }, [items, recipeCategoryFilter, recipeMenuSearch]);

  const getRecipeIngredientName = (row) =>
    row?.common_inventory_names?.common_name ||
    row?.inventory_items?.common_inventory_names?.common_name ||
    row?.inventory_items?.common_name ||
    row?.common_name ||
    row?.ingredient_name ||
    "Ingredient";

  const getRecipeIngredientStock = (row) => {
    const commonId = row?.common_name_id || row?.inventory_items?.common_name_id || null;
    const commonName = getRecipeIngredientName(row);
    const normalizedName = String(commonName || "").trim().toLowerCase().replace(/\s+/g, " ");
    const matches = (recipeInventoryItems || []).filter((item) => {
      if (commonId && String(item.common_name_id || "") === String(commonId)) return true;
      const itemCommonName = item?.common_inventory_names?.common_name || item?.common_name || item?.item_name || "";
      return String(itemCommonName).trim().toLowerCase().replace(/\s+/g, " ") === normalizedName;
    });
    const unit = normalizeUnit(matches[0]?.unit || row?.unit || row?.inventory_items?.unit || "");
    const total = matches.reduce((sum, item) => sum + Number(item.current_stock || 0), 0);
    return `${total.toLocaleString("en-PH", { maximumFractionDigits: 3 })}${unit ? ` ${unit}` : ""}`;
  };

  const optionSelectionGroups = useMemo(() => {
    const map = new Map();
    (items || []).forEach((item) => {
      (Array.isArray(item.variants) ? item.variants : []).forEach((group) => {
        const groupName = String(group.name || group.id || "").trim();
        if (!groupName) return;
        (Array.isArray(group.options) ? group.options : []).forEach((option) => {
          const optionName = String(option.name || option.label || option.id || "").trim();
          if (!optionName) return;
          const key = `${groupName}::${optionName}`;
          const enabled = (option.isAvailable ?? option.is_available ?? true) !== false;
          if (!map.has(key)) {
            map.set(key, { key, groupName, optionName, count: 0, enabledCount: 0 });
          }
          const row = map.get(key);
          row.count += 1;
          if (enabled) row.enabledCount += 1;
        });
      });
    });
    const byGroup = new Map();
    Array.from(map.values())
      .map((row) => ({ ...row, enabled: row.enabledCount > 0 }))
      .sort((a, b) => a.groupName.localeCompare(b.groupName) || a.optionName.localeCompare(b.optionName))
      .forEach((row) => {
        if (!byGroup.has(row.groupName)) byGroup.set(row.groupName, []);
        byGroup.get(row.groupName).push(row);
      });
    return Array.from(byGroup.entries()).map(([groupName, options]) => ({ groupName, options }));
  }, [items]);
  const displayedOptionSelectionGroups = useMemo(() => {
    const search = itemsManagementSearch.trim().toLowerCase();
    return optionSelectionGroups
      .map(group => ({ ...group, options: group.options.filter(option =>
        (!itemsUnavailableOnly || !option.enabled)
        && (!search || `${group.groupName} ${option.optionName}`.toLowerCase().includes(search))) }))
      .filter(group => group.options.length > 0);
  }, [optionSelectionGroups, itemsUnavailableOnly, itemsManagementSearch]);
  const activeOptionsManagementGroup = displayedOptionSelectionGroups.some(group => group.groupName === optionsManagementGroup) ? optionsManagementGroup : null;
  const displayedManagementOptions = activeOptionsManagementGroup === null ? displayedOptionSelectionGroups
    : displayedOptionSelectionGroups.filter(group => group.groupName === activeOptionsManagementGroup);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      setReceiptRefunds(JSON.parse(localStorage.getItem("pos_receipt_refunds") || "{}"));
    } catch {
      setReceiptRefunds({});
    }
    try {
      setShiftRecords([]);
      setStartingCash("");
    } catch {
      setShiftRecords([]);
    }
  }, []);

  const saveReceiptRefunds = (next) => {
    setReceiptRefunds(next);
    if (typeof window !== "undefined") {
      localStorage.setItem("pos_receipt_refunds", JSON.stringify(next));
    }
  };

  useEffect(() => {
    setIsMounted(true);
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const previousBodyOverscroll = document.body.style.overscrollBehaviorY;
    const previousHtmlOverscroll = document.documentElement.style.overscrollBehaviorY;

    document.body.style.overscrollBehaviorY = "none";
    document.documentElement.style.overscrollBehaviorY = "none";

    return () => {
      document.body.style.overscrollBehaviorY = previousBodyOverscroll;
      document.documentElement.style.overscrollBehaviorY = previousHtmlOverscroll;
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;

    setIsOfflineMode(navigator.onLine === false);

    initializeLocalData()
      .then(async () => {
        await migrateLegacyLocalStorage({
          queues: [{
            localStorageKey: POS_OFFLINE_CHARGE_QUEUE_KEY,
            operation: "create",
            entityType: "pos_sale",
          }],
        });
        localStorage.removeItem(POS_OFFLINE_CHARGE_QUEUE_KEY);
        await refreshOfflineQueueCount();
        setLocalDataReady(true);
      })
      .catch((error) => {
        setOfflineSyncError(error?.message || "Unable to open the local sales queue.");
        console.warn("Local POS database initialization failed:", error);
      });

    const handleOnline = () => {
      setIsOfflineMode(false);
      void syncCartAuditsRef.current?.();
      void syncOfflineChargesRef.current?.();
    };
    const handleOffline = () => setIsOfflineMode(true);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!localDataReady || !currentUserId || !storeId) return;
    const retry = () => {
      if (navigator.onLine !== false) {
        void syncCartAuditsRef.current?.();
        void syncOfflineChargesRef.current?.({ silent: true });
        void retryKdsAdditions(supabase, storeId)
          .then(({ error }) => setKdsSyncError(error?.message || ""))
          .catch((error) => setKdsSyncError(error?.message || "Kitchen items could not be synchronized."));
      }
    };
    const onVisible = () => { if (document.visibilityState === "visible") retry(); };
    retry();
    const timer = window.setInterval(retry, 30000);
    window.addEventListener("focus", retry);
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", retry);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [localDataReady, currentUserId, storeId, supabase]);

  useEffect(() => {
    if (isNativeApp()) {
      ensureNativeNotificationPermission();
      return;
    }
    if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }
  }, []);

  async function fetchPendingCount(sid) {
    if (!sid) return;
    const { count, error } = await supabase
      .from("web_orders")
      .select('*', { count: 'exact', head: true })
      .in("status", ["pending", "Pending"])
      .or(buildStoreOrderFilter(sid));

    if (!error) {
      setPendingCount(count || 0);
    }
  }

  function applyShiftState(records, sid, cashierId) {
    const rows = Array.isArray(records) ? records : [];
    const nextStatus = getShiftStatusFromRecords(rows, sid, cashierId);
    const latest = getLatestShiftRecord(rows, sid, cashierId);
    const latestStartingCash = latest?.cash_total ?? latest?.starting_cash ?? 0;

    setShiftRecords(rows);
    setShiftStatus(nextStatus);

    if (typeof window !== "undefined") {
      localStorage.setItem(shiftStorageKey(sid, cashierId, "records"), JSON.stringify(rows.slice(0, 20)));
      if (nextStatus === "open") {
        localStorage.setItem(shiftStorageKey(sid, cashierId, "starting_cash"), String(latestStartingCash || 0));
      } else {
        localStorage.removeItem(shiftStorageKey(sid, cashierId, "starting_cash"));
      }
    }

    setStartingCash(nextStatus === "open" ? String(latestStartingCash || 0) : "");
  }

  async function loadShiftState(sid, cashierId = currentUserId) {
    if (!sid || !cashierId) {
      setShiftStatus("closed");
      return;
    }

    let localRows = (await getLocalSnapshot("pos_shift", { storeId: sid, userId: cashierId }))?.data || [];
    if (typeof window !== "undefined") {
      try {
        if (!localRows.length) {
          const parsed = JSON.parse(localStorage.getItem(shiftStorageKey(sid, cashierId, "records")) || "[]");
          localRows = Array.isArray(parsed) ? parsed : [];
        }
      } catch {
        localRows = localRows || [];
      }
    }
    if (localRows.length) applyShiftState(localRows, sid, cashierId);

    const { data, error } = await supabase
      .from("cashier_pos")
      .select("*")
      .eq("store_id", sid)
      .order("created_at", { ascending: false })
      .limit(20);

    if (error) {
      applyShiftState(localRows, sid, cashierId);
      return;
    }

    const remoteRows = data || [];
    applyShiftState(remoteRows, sid, cashierId);
    await setLocalSnapshot("pos_shift", remoteRows, { storeId: sid, userId: cashierId });
  }

  // ================= PWA INSTALLATION EVENT HANDLER =================
  useEffect(() => {
    const handleBeforeInstallPrompt = (e) => {
      e.preventDefault();
      setInstallPrompt(e);
      setShowInstallBanner(true);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);

    if (window.matchMedia("(display-mode: standalone)").matches) {
      setShowInstallBanner(false);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    };
  }, []);

  const handleExecuteInstall = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    console.log(`PWA native setup user decision: ${outcome}`);
    setInstallPrompt(null);
    setShowInstallBanner(false);
  };

  // ================= CONTINUOUS LOOP AUDIO NOTIFICATION SYSTEM CONTROLLER =================
  const startContinuousAlertChime = () => {
    if (!incomingRingtoneRef.current) {
      incomingRingtoneRef.current = createIncomingRingtone(
        new Audio("/sound/incoming-web-order.mp3"), window
      );
    }
    incomingRingtoneRef.current.start();
  };

  const stopContinuousAlertChime = () => {
    incomingRingtoneRef.current?.stop();
  };

  useEffect(() => {
    return () => stopContinuousAlertChime();
  }, []);

  // ================= DYNAMIC REALTIME CUSTOMER ORDER EVENT LISTENER =================
  useEffect(() => {
    if (!storeId || shiftStatus !== "open") return;

    console.log(`📡 Connecting web order alerts for store ${storeId}`);

    const showIncomingOrder = async (orderLike) => {
      const incomingId = orderLike?.id || orderLike?.order_id;
      if (!incomingId) return;
      if (seenIncomingOrderIds.current.has(incomingId)) return;

      let order = orderLike;
      if (!order.items) {
        const { data } = await supabase
          .from("web_orders")
          .select("*")
          .eq("id", incomingId)
          .maybeSingle();
        if (data) order = data;
      }

      if (isClosedOrChargedWebOrder(order) || order?.accepted_at) return;
      const currentStatus = String(order?.status || "pending").toLowerCase();
      if (!["pending", "scheduled"].includes(currentStatus)) return;

      seenIncomingOrderIds.current.add(incomingId);
      setIncomingOrder(order);
      setIncomingOrderModalOpen(true);
      fetchPendingCount(storeId);
      fetchAcceptedWebOrders();
      startContinuousAlertChime();
      const notificationBody = `${order.customer_name || "Customer"} - ${peso2(order.total || order.subtotal || 0)}`;
      const nativeShown = await showNativeNotification({
        title: "New Web Order",
        body: notificationBody,
        tag: `web-order:${incomingId}`,
        channelId: "pos-web-orders-audible",
        channelName: "POS Web Orders",
      });
      if (nativeShown) return;
      if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
        new Notification("New Web Order", {
          body: notificationBody,
          icon: "/images/juja-logo.png",
          badge: "/images/juja-logo.png",
          tag: String(incomingId),
          requireInteraction: true,
        });
      }
    };

    const dbChannel = supabase
      .channel(`web-orders-db:${storeId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "web_orders",
        },
        (payload) => {
          const incomingStore = getWebOrderStoreId(payload.new);
          const nextStatus = String(payload.new?.status || payload.new?.order_status || "").toLowerCase();
          const isNewOrder = payload.eventType === "INSERT";
          // Supabase does not always include old row values for UPDATE events.
          // The seen-order guard in showIncomingOrder prevents repeat alerts.
          const isReleasedOrder = payload.eventType === "UPDATE";
          if (
            String(incomingStore) === String(storeId) &&
            ["pending", "scheduled"].includes(nextStatus) &&
            (isNewOrder || isReleasedOrder)
          ) {
            showIncomingOrder(payload.new || {});
          }
        }
      )
      .subscribe();

    const branchAlertIds = [storeId].filter(Boolean);

    const broadcastChannels = branchAlertIds.map((branchId) =>
      supabase
        .channel(`store-alerts:${branchId}`)
        .on("broadcast", { event: "NEW_CUSTOMER_ORDER" }, (response) => {
          showIncomingOrder(response.payload || {});
        })
        .subscribe()
    );

    let pollInFlight = false;
    const pollIncomingOrders = async () => {
      if (pollInFlight) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      pollInFlight = true;
      try {
        const { data, error } = await supabase
          .from("web_orders")
          .select("*")
          .in("status", ["pending", "Pending", "scheduled", "Scheduled"])
          .or(buildStoreOrderFilter(storeId))
          .order("created_at", { ascending: true })
          .limit(10);

        if (error) throw error;
        // The shared POS repair refresh already updates the pending count.
        for (const order of data || []) {
          await showIncomingOrder(order);
        }
      } catch (err) {
        console.warn("POS web order polling fallback failed:", err);
      } finally {
        pollInFlight = false;
      }
    };

    pollIncomingOrders();
    const pollTimer = window.setInterval(pollIncomingOrders, POS_WEB_ORDER_FALLBACK_MS);

    return () => {
      window.clearInterval(pollTimer);
      supabase.removeChannel(dbChannel);
      broadcastChannels.forEach((channel) => supabase.removeChannel(channel));
    };
  }, [storeId, shiftStatus, supabase]);

  // ================= INTERCEPT OVERLAY lifecycle actions dashboards =================
  const acceptIncomingWebOrder = async (reviewItems = null) => {
    if (!incomingOrder) return;
    stopContinuousAlertChime();

    try {
      const incomingStoreId = getWebOrderStoreId(incomingOrder) || storeId;
      if (String(incomingStoreId || "") !== String(storeId || "")) {
        throw new Error("This web order belongs to another store.");
      }
      const { data: liveOrder, error: liveOrderError } = await supabase
        .from("web_orders")
        .select("*")
        .eq("id", incomingOrder.id)
        .or(buildStoreOrderFilter(incomingStoreId))
        .maybeSingle();
      if (liveOrderError) throw liveOrderError;
      const liveStatus = String(liveOrder?.status || liveOrder?.order_status || "").toLowerCase();
      if (!liveOrder?.id || liveOrder.accepted_at || isClosedOrChargedWebOrder(liveOrder) || !["pending", "scheduled"].includes(liveStatus)) {
        await fetchPendingCount(storeId);
        await fetchAcceptedWebOrders();
        throw new Error("This web order was already accepted, charged, or closed on another POS device.");
      }
      const acceptedAt = new Date().toISOString();
      const scheduledOrder = isScheduledWebOrder(liveOrder);
      const acceptedStatus = scheduledOrder ? "scheduled" : "accepted";
      const acceptedItems = Array.isArray(reviewItems) ? enrichOrderItemsForKds(reviewItems) : enrichOrderItemsForKds(liveOrder.items || []);
      if (acceptedItems.length === 0) {
        throw new Error("Remove unavailable items or reject the web order. At least one item is required to accept.");
      }
      const acceptedTotal = Number(calcTotal(acceptedItems).toFixed(2));
      const acceptedOrder = {
        ...liveOrder,
        items: acceptedItems,
        subtotal: acceptedTotal,
        total: acceptedTotal,
        status: acceptedStatus,
        order_status: acceptedStatus,
        accepted_at: acceptedAt,
      };
      const { data: acceptedRow, error: updateErr } = await supabase
        .from("web_orders")
        .update({
          status: acceptedStatus,
          order_status: acceptedStatus,
          accepted_at: acceptedAt,
          items: acceptedItems,
          subtotal: acceptedTotal,
          total: acceptedTotal,
        })
        .eq("id", incomingOrder.id)
        .or(buildStoreOrderFilter(incomingStoreId))
        .in("status", PENDING_WEB_STATUSES)
        .is("receipt_number", null)
        .is("accepted_at", null)
        .select("id")
        .maybeSingle();
      if (updateErr) throw updateErr;
      if (!acceptedRow?.id) throw new Error("This web order changed on another POS device and was not accepted again.");
      if (!scheduledOrder) await sendCustomerOrderPush(incomingOrder.id, "accepted");

      const { error: kdsErr } = await upsertKdsTicket(supabase, {
        sourceType: "web",
        order: buildWebOrderForKds(acceptedOrder),
        status: acceptedStatus,
      });
      if (kdsErr) showToast("warn", "KDS Sync Warning", kdsErr.message);
      if (!scheduledOrder) {
        window.setTimeout(() => {
          markKdsTicketStatus(supabase, { sourceType: "web", sourceId: incomingOrder.id, status: "preparing" });
        }, 5000);
      }

      await fetchPendingCount(storeId);
      await fetchAcceptedWebOrders();
      setIncomingOrderModalOpen(false);
      setIncomingOrder(null);
      showToast("success", "Order Accepted", "Web order moved to accepted web orders.");

      try {
        await autoPrintOrderSlip({
          orderId: acceptedOrder.id,
          slipCart: acceptedItems,
          slipDining: webDiningOptionLabel(acceptedOrder.fulfillment_type || acceptedOrder.dining_option),
          slipCustomer: acceptedOrder.customer_name || "Web Customer",
          slipTotal: acceptedTotal,
          printedAt: acceptedAt,
          onlineBarOnly: true,
        });
      } catch (printError) {
        showToast("warn", "Order Slip Not Printed", printError?.message || "Reconnect the order-slip printer, then print manually if needed.");
      }

      try {
        await autoPrintBarCupLabels({
          orderId: acceptedOrder.id,
          labelCart: acceptedItems,
          labelDining: webDiningOptionLabel(acceptedOrder.fulfillment_type || acceptedOrder.dining_option),
          printedAt: acceptedAt,
        });
      } catch (labelError) {
        showToast("warn", "Cup Label Not Printed", labelError?.message || "Reconnect the cup-label printer, then reprint if needed.");
      }
    } catch (err) {
      console.error("Incoming web order acceptance failed:", err);
      showToast("error", "Acceptance Failed", err.message);
    } finally {
      setIncomingOrderModalOpen(false);
      setIncomingOrder(null);
    }
  };

  const rejectIncomingWebOrder = async () => {
    if (!incomingOrder) return;
    const confirmCancel = confirm("Are you completely certain you want to REJECT and scrub this customer order entry?");
    if (!confirmCancel) return;

    stopContinuousAlertChime();

    try {
      const incomingStoreId = getWebOrderStoreId(incomingOrder) || storeId;
      if (String(incomingStoreId || "") !== String(storeId || "")) {
        throw new Error("This web order belongs to another store.");
      }
      const { data: rejectedRow, error } = await supabase
        .from("web_orders")
        .update({ status: "rejected", order_status: "rejected", rejected_at: new Date().toISOString() })
        .eq("id", incomingOrder.id)
        .or(buildStoreOrderFilter(incomingStoreId))
        .in("status", PENDING_WEB_STATUSES)
        .is("receipt_number", null)
        .select("id")
        .maybeSingle();

      if (error) throw error;
      if (!rejectedRow?.id) throw new Error("This web order was already accepted, charged, or closed on another POS device.");
      await fetchPendingCount(storeId);
      showToast("warn", "Order Refused", "Remote order cancelled and updated flags inside log tracking rows.");
    } catch (err) {
      showToast("error", "Reject Sync Failed", err.message);
    } finally {
      setIncomingOrderModalOpen(false);
      setIncomingOrder(null);
    }
  };

  // ================= CORE BACKGROUND LOGISTICS FUNCTIONS =================
  useEffect(() => {
    if (!storeId) {
      setSavedTickets([]);
      return;
    }
    const refreshTickets = createCoalescedRefresh(() => fetchSavedTickets(storeId));
    const channel = supabase
      .channel(`open_tickets_changes:${storeId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'open_tickets', filter: `store_id=eq.${storeId}` }, () => {
        refreshTickets();
      })
      .subscribe();

    return () => { refreshTickets.dispose(); supabase.removeChannel(channel); };
  }, [storeId]);

  useEffect(() => {
    if (!storeId) return;
    const refreshTables = createCoalescedRefresh(() => fetchActiveKitchenTables());
    const channel = supabase
      .channel("pos-kds-table-occupancy")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "kds_tickets" },
        (payload) => {
          const row = payload.new || payload.old || {};
          if (row.store_id && String(row.store_id) !== String(storeId)) return;
          refreshTables();
        }
      )
      .subscribe();

    return () => { refreshTables.dispose(); supabase.removeChannel(channel); };
  }, [storeId]);

  useEffect(() => {
    if (!ticketDrawerOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [ticketDrawerOpen]);

  useEffect(() => {
    if (!attachedCustomer?.id) return;
    let isActive = true;

    (async () => {
      const v = await fetchActiveVouchers(attachedCustomer.id);
      if (v.length > 0 && isActive) setVoucherModalOpen(true);
    })();

    return () => { isActive = false; };
  }, [attachedCustomer?.id]);

  useEffect(() => {
    const query = normalizeLoyaltySearch(customerSearch);
    if (query.length < 2 || attachedCustomer?.id) return undefined;

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const matches = await searchCustomersRemote(query, 8);
        if (!cancelled) mergeCustomerMatches(matches);
      } catch (error) {
        console.warn("Customer lookup failed", error);
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [customerSearch, attachedCustomer?.id]);

  useEffect(() => {
    const init = async () => {
      const { session, error: sessionError } = await getStableSession(supabase);

      if (sessionError) {
        showToast("warn", "Session Connection", "Unable to restore your session. Check the connection and reopen POS.");
        return;
      }
      if (!session) {
        window.location.replace("/pos/login");
        return;
      }

      const { data: profile, error: pErr } = await supabase
        .from("profiles")
        .select("id, role, store_id, full_name")
        .eq("id", session.user.id)
        .single();

      if (pErr || !profile) {
        console.error("Profile Trace Error:", pErr);
        showToast("error", "Profile Error", "Failed to resolve terminal footprint.");
        return;
      }

      const role = String(profile?.role || "").toLowerCase();
      if (!POS_ALLOWED_ROLES.has(role)) {
        window.location.replace("/pos/login");
        return;
      }

      let activeStoreId = null;
      try {
        activeStoreId = await resolvePosStoreIdForProfile(profile, supabase);
      } catch (storeError) {
        console.error("POS store resolve error:", storeError);
        showToast("error", "Store Error", storeError?.message || "Failed to resolve POS store.");
        window.location.replace("/pos/login");
        return;
      }
      setCurrentUserId(session.user.id);
      setCanBackdateBooking(role === "super_admin");
      setSavedTickets([]);
      setOriginalTicketId(null);
      localStorage.setItem("pos_store_id", activeStoreId);
      if (profile?.full_name) localStorage.setItem("cashier_name", profile.full_name);
      setStoreId(activeStoreId);
      if (String(profile.store_id) === String(activeStoreId)) setAssignedAvailabilityStoreId(activeStoreId);

      await Promise.allSettled([loadPrinters(activeStoreId), loadBarPrinterCategories(activeStoreId), loadPosSettings(activeStoreId)]);
      await fetchPendingCount(activeStoreId); 
      await loadShiftState(activeStoreId, session.user.id);
      await fetchData(activeStoreId);
      await fetchActiveKitchenTables(activeStoreId);
    };

    init();
  }, []);

  async function loadPrinters(sid) {
    if (!sid) return;
    const readPrinterCache = async (namespace) => {
      try { return await getLocalSnapshot(namespace, { storeId: sid }); }
      catch (error) { console.warn("Printer cache read skipped", error); return null; }
    };
    const media = (await readPrinterCache("pos_printer_media"))?.data || {};
    const withMedia = map => ({ ...map, cup_label: map.cup_label
      ? { ...map.cup_label, ...(media[printerMediaKey(map.cup_label)] || {}) } : null });
    const cachedRaw = (await readPrinterCache("pos_printers"))?.data;
    const cached = cachedRaw ? withMedia(cachedRaw) : null;
    if (cached) {
      setPrinterConfig(cached);
      setPrinterForm(createPrinterProfiles(cached));
    }
    const { data, error } = await supabase
      .from("pos_printers")
      .select("*")
      .eq("store_id", sid)
      .eq("is_active", true);

    if (error) {
      if (cached) return cached;
      throw new Error(`Printer setup could not load: ${error.message}`);
    }

    const map = { receipt: null, order_slip: null, cup_label: null };
    (data || []).forEach((p) => { map[p.role] = p.role === "cup_label" ? { ...p, ...(media[printerMediaKey(p)] || {}) } : p; });
    setPrinterConfig(map);
    setPrinterForm(createPrinterProfiles(map));
    void setLocalSnapshot("pos_printers", map, { storeId: sid }).catch(err => console.warn("Printer cache save skipped", err));
    void warmBluetoothPrinterDeviceCache(map).catch((err) => console.warn("Bluetooth remembered-device cache skipped", err));
    return map;
  }

  async function loadBarPrinterCategories(sid) {
    let groups;
    try {
      groups = await fetchPosPrinterRouting(supabase, sid);
      void setLocalSnapshot("pos_printer_routing", groups, { storeId: sid }).catch(error => console.warn("Printer routing cache skipped", error));
    } catch (error) {
      const cached = await getLocalSnapshot("pos_printer_routing", { storeId: sid }).catch(() => null);
      if (!Array.isArray(cached?.data)) throw new Error("Printer category routing could not load. Reconnect and retry printing.");
      groups = cached.data;
    }
    const bar = groups.find(group => group.key === "bar");
    setBarPrinterCategoryIds(bar?.categoryIds || []);
    setBarPrinterCategoryNames(bar?.categoryNames || []);
    setOrderSlipPrinterGroups(groups);
    void fetchActiveKitchenTables(sid, groups).catch(error => console.warn("Active kitchen table refresh skipped", error));
    return groups;
  }

  async function fetchActiveVouchers(memberId) {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      await fetch("/api/customer/birthday-voucher", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({ memberId }),
      });
    } catch (error) {
      console.warn("Birthday voucher check skipped", error);
    }

    const now = Date.now();
    let res = await supabase
      .from("vouchers")
      .select("id, code, reward_text, expires_at, status, reward_type, member_id")
      .eq("member_id", memberId)
      .order("issued_at", { ascending: false });

    if (res.error && /reward_type/i.test(res.error.message || "")) {
      res = await supabase
        .from("vouchers")
        .select("id, code, reward_text, expires_at, status, member_id")
        .eq("member_id", memberId)
        .order("issued_at", { ascending: false });
    }

    const rows = !res.error && res.data ? res.data : [];
    const normalized = rows
      .map((x) => ({
        ...x,
        reward_type: x.reward_type || (String(x.code || "").toUpperCase().startsWith("BDAY") ? "birthday" : "reward"),
      }))
      .filter((x) => ACTIVE_VOUCHER_STATUSES.includes(String(x.status || "active").toLowerCase()))
      .filter((x) => {
        if (!x.expires_at) return true;
        const expMs = new Date(x.expires_at).getTime();
        return !isNaN(expMs) && expMs > now;
      });

    setAvailableVouchers(normalized);
    return normalized;
  }

  async function loadPosSettings(sid) {
    if (!sid) return;
    const normalize = (s) => String(s ?? "").trim().toLowerCase();

    const mergeGlobalThenStore = (rows) => {
      const map = new Map();
      (rows || []).filter((r) => r.store_id == null).forEach((r) => {
        const key = normalize(r.name);
        if (key) map.set(key, r);
      });
      (rows || []).filter((r) => r.store_id === sid).forEach((r) => {
        const key = normalize(r.name);
        if (key) map.set(key, r);
      });
      return Array.from(map.values()).sort((a, b) => {
        const so = (a.sort_order ?? 0) - (b.sort_order ?? 0);
        if (so !== 0) return so;
        return new Date(a.created_at ?? 0).getTime() - new Date(b.created_at ?? 0).getTime();
      });
    };

    const mergeDiscountRules = (rows) => {
      const map = new Map();
      (rows || [])
        .filter((r) => r && r.is_active !== false)
        .forEach((r) => {
          const key = [
            normalize(r.scope || "receipt"),
            normalize(r.name),
            normalize(r.type),
            Number(r.value || 0).toFixed(2),
            r.is_variable ? "variable" : "fixed",
          ].join("|");
          if (key && !map.has(key)) map.set(key, r);
        });
      return Array.from(map.values()).sort((a, b) => {
        const so = (a.sort_order ?? 0) - (b.sort_order ?? 0);
        if (so !== 0) return so;
        return new Date(a.created_at ?? 0).getTime() - new Date(b.created_at ?? 0).getTime();
      });
    };

    const applySettings = (snapshot) => {
      if (!snapshot) return;
      const dining = snapshot.diningOptions || [];
      setPaymentTypes(mergeGlobalThenStore(snapshot.paymentTypes || []));
      setDiningOptions(withVipBookingOption(dining));
      setTicketTemplates(snapshot.ticketTemplates || []);
      setDiscountRules(mergeDiscountRules(snapshot.discountRules || []));
      setReceiptSettings(snapshot.receiptSettings || null);
      setCurrentStore(snapshot.store || null);
      if (!hasInitializedDining.current && dining.length > 0) {
        setDiningOption(dining[0].id);
        hasInitializedDining.current = true;
      }
    };

    const cached = (await getLocalSnapshot("pos_settings", { storeId: sid }))?.data;
    if (cached) applySettings(cached);

    const [payRes, dineRes, ticketRes, discRes, receiptRes, storeRes] = await Promise.all([
      supabase.from("pos_payment_types").select("*").or(`store_id.eq.${sid},store_id.is.null`).eq("is_active", true),
      supabase.from("pos_dining_options").select("*").eq("store_id", sid).eq("is_active", true).order("sort_order", { ascending: true }),
      supabase.from("pos_open_ticket_templates").select("*").eq("store_id", sid),
      supabase
        .from("pos_discounts")
        .select("*")
        .order("sort_order", { ascending: true }),
      supabase.from("pos_receipt_settings").select("*").eq("store_id", sid).maybeSingle(),
      supabase.from("stores").select("*").eq("id", sid).maybeSingle(),
    ]);

    const snapshot = {
      paymentTypes: payRes.data || [],
      diningOptions: dineRes.data || [],
      ticketTemplates: ticketRes.data || [],
      discountRules: discRes.data || [],
      receiptSettings: receiptRes.data || null,
      store: storeRes.data || null,
    };
    applySettings(snapshot);
    if (![payRes, dineRes, ticketRes, discRes, receiptRes, storeRes].some((result) => result.error)) {
      await setLocalSnapshot("pos_settings", snapshot, { storeId: sid });
    }
  }

  function normalizePosCustomer(row) {
    return {
      ...row,
      name: row?.customer_name || row?.name || row?.full_name || "",
      code: row?.customer_code || row?.code || "",
      availablePoints: row?.["Available points"] ?? row?.available_points ?? 0,
      pointsBalance: row?.["Points balance"] ?? row?.points_balance ?? 0,
    };
  }

  function mergeCustomerMatches(rows) {
    const normalized = (rows || []).map(normalizePosCustomer).filter((row) => row.id);
    if (normalized.length === 0) return;
    setCustomers((current) => {
      const byId = new Map(current.map((row) => [String(row.id), row]));
      normalized.forEach((row) => byId.set(String(row.id), { ...byId.get(String(row.id)), ...row }));
      const next = Array.from(byId.values()).slice(-100);
      void setLocalSnapshot("pos_loyalty_customers", next, { storeId }).catch((error) => {
        console.warn("Unable to persist the POS loyalty search cache", error);
      });
      return next;
    });
  }

  async function searchCustomersRemote(rawQuery, limit = 8) {
    const query = String(rawQuery || "").trim();
    if (!query) return [];
    const filter = loyaltySearchFilter(query);
    if (!filter) return [];

    const { data, error } = await supabase
      .from("loyalty_members")
      .select("*")
      .or(filter)
      .order("customer_name", { ascending: true })
      .order("id", { ascending: true })
      .limit(limit);
    if (error) throw error;
    return data || [];
  }

  async function fetchData(sid, opts = {}) {
    if (!sid || menuAvailabilitySaving.current) return;
    const active = catalogSyncsRef.current.get(sid);
    if (active) return active;
    const sync = fetchDataUncoalesced(sid, opts);
    catalogSyncsRef.current.set(sid, sync);
    try {
      return await sync;
    } finally {
      catalogSyncsRef.current.delete(sid);
    }
  }

  async function fetchDataUncoalesced(sid, opts = {}) {
    if (!sid) return;
    const availabilityRevision = catalogAvailabilityRevision.current;
    const showLoadingState = opts.showLoading !== false;
    if (showLoadingState) setLoading(true);
    let cachedSnapshot = null;
    const restoreCachedItems = (snapshot) => withBranchMenuAvailability(
      (snapshot.items || []).map(item => ({
        ...item,
        is_available: (item.global_is_available ?? item.is_available) !== false,
      })),
      sid, snapshot.categories || [], snapshot.itemStoreAvailability || [], snapshot.categoryStoreAvailability || [], snapshot.itemStoreStock || []
    );
    try {
      const [durableSnapshot, loyaltySnapshot] = await Promise.all([
        getLocalSnapshot("pos_catalog", { storeId: sid }),
        getLocalSnapshot("pos_loyalty_customers", { storeId: sid }),
      ]);
      cachedSnapshot = durableSnapshot?.data || readJsonStorage(POS_OFFLINE_CACHE_KEY, null);
      if (Array.isArray(loyaltySnapshot?.data) && loyaltySnapshot.data.length > 0) {
        setCustomers(loyaltySnapshot.data.slice(-100));
      }
      if (showLoadingState && !items.length && cachedSnapshot?.items?.length && availabilityRevision === catalogAvailabilityRevision.current) {
        setItems(restoreCachedItems(cachedSnapshot));
        setCategories(cachedSnapshot.categories || []);
        setRecipeRows(cachedSnapshot.recipeRows || []);
        setRecipeInventoryItems(cachedSnapshot.recipeInventoryItems || []);
        if (!loyaltySnapshot?.data?.length && cachedSnapshot.customers?.length) setCustomers(cachedSnapshot.customers);
        setLoading(false);
      }
      const lastFullSyncAt = Date.parse(cachedSnapshot?.lastFullSyncAt || "");
      const fullSyncExpired = !Number.isFinite(lastFullSyncAt)
        || Date.now() - lastFullSyncAt >= POS_CATALOG_FULL_RECONCILE_MS;
      const canDeltaSync = Boolean(
        !fullSyncExpired
        &&
        cachedSnapshot?.syncCursor
        && Array.isArray(cachedSnapshot.rawItems)
        && Array.isArray(cachedSnapshot.itemStoreAvailability)
        && Array.isArray(cachedSnapshot.optionGroupStoreAvailability)
        && Array.isArray(cachedSnapshot.optionSelectionStoreAvailability)
      );
      const syncStartedAt = new Date().toISOString();
      const fingerprintRes = await supabase.rpc("pos_catalog_fingerprint");
      const catalogFingerprint = !fingerprintRes.error && typeof fingerprintRes.data === "string"
        ? fingerprintRes.data : null;
      const reuseMenu = !opts.forceRefresh && canDeltaSync
        && catalogFingerprint && cachedSnapshot.catalogFingerprint === catalogFingerprint
        && Array.isArray(cachedSnapshot.categories);
      const changedSince = canDeltaSync ? cachedSnapshot.syncCursor : "";
      const changed = (query) => (changedSince ? query.gt("updated_at", changedSince) : query);
      const mergeRows = (current, incoming, keyOf) => {
        if (!changedSince) return incoming || [];
        const rows = new Map((current || []).map((row) => [keyOf(row), row]));
        (incoming || []).forEach((row) => rows.set(keyOf(row), { ...rows.get(keyOf(row)), ...row }));
        return Array.from(rows.values());
      };

      const [iRes, catRes, itemStoreAvailabilityRes, itemStoreStockRes, categoryStoreAvailabilityRes, optionGroupAvailabilityRes, optionSelectionAvailabilityRes] = await Promise.all([
        reuseMenu ? Promise.resolve({ data: cachedSnapshot.rawItems }) : supabase.from("menu_items").select("*").order("name"),
        reuseMenu ? Promise.resolve({ data: cachedSnapshot.categories }) : supabase.from("menu_categories").select("*").order("name", { ascending: true }),
        supabase.from("menu_item_store_availability").select("item_id, store_id, is_available").eq("store_id", sid),
        supabase.from("menu_item_store_stock").select("item_id, store_id, is_available").eq("store_id", sid),
        supabase.from("menu_category_store_availability").select("category_id, store_id, is_available").eq("store_id", sid),
        changed(supabase.from("option_group_store_availability").select("store_id, group_key, group_name, is_available, updated_at").eq("store_id", sid)),
        changed(supabase.from("option_selection_store_availability").select("store_id, group_key, option_key, group_name, option_name, is_available, updated_at").eq("store_id", sid)),
      ]);
      const [recipeRes, recipeInventoryRes] = await Promise.all([
        changed(supabase
          .from("menu_item_ingredients")
          .select("*, inventory_items(item_name, common_name, common_name_id, current_stock, unit), common_inventory_names(common_name)")
        ).order("created_at", { ascending: false }),
        changed(supabase
          .from("inventory_items")
          .select("id, item_name, common_name, common_name_id, current_stock, unit, updated_at, common_inventory_names(common_name)")
        ).order("item_name", { ascending: true }),
      ]);

      const catalogError = [
        iRes.error,
        catRes.error,
        itemStoreAvailabilityRes.error,
        itemStoreStockRes.error,
        categoryStoreAvailabilityRes.error,
        optionGroupAvailabilityRes.error,
        optionSelectionAvailabilityRes.error,
      ].find(Boolean);
      if (availabilityRevision !== catalogAvailabilityRevision.current) return;
      if (catalogError) throw catalogError;

      // The fingerprint detects visibility edits and deletions without sending
      // the full menu to every device on each routine refresh.
      const rawItems = iRes.data || [];
      const cats = (catRes.data || [])
        .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
      const itemStoreAvailability = itemStoreAvailabilityRes.data || [];
      const itemStoreStock = itemStoreStockRes.data || [];
      const categoryStoreAvailability = categoryStoreAvailabilityRes.data || [];
      const optionGroupStoreAvailability = mergeRows(cachedSnapshot?.optionGroupStoreAvailability, optionGroupAvailabilityRes.data, (row) => `${row.store_id}:${row.group_key || optionGroupKey(row.group_name)}`);
      const optionSelectionStoreAvailability = mergeRows(cachedSnapshot?.optionSelectionStoreAvailability, optionSelectionAvailabilityRes.data, (row) => `${row.store_id}:${row.group_key || optionGroupKey(row.group_name)}:${row.option_key || optionSelectionKey(row.option_name)}`);
      const recipeRows = mergeRows(cachedSnapshot?.recipeRows, recipeRes.data, (row) => String(row.id));
      const recipeInventoryItems = mergeRows(cachedSnapshot?.recipeInventoryItems, recipeInventoryRes.data, (row) => String(row.id));
      if (recipeRes.error) {
        console.warn("POS recipes unavailable:", recipeRes.error.message);
        setRecipeRows([]);
      } else {
        setRecipeRows(recipeRows);
      }
      if (recipeInventoryRes.error) {
        console.warn("POS recipe inventory unavailable:", recipeInventoryRes.error.message);
        setRecipeInventoryItems([]);
      } else {
        setRecipeInventoryItems(recipeInventoryItems);
      }
      const optionGroupAvailabilityByGroup = new Map(
        optionGroupStoreAvailability.map((row) => [row.group_key || optionGroupKey(row.group_name), row.is_available !== false])
      );
      const optionAvailabilityBySelection = new Map(
        optionSelectionStoreAvailability.map((row) => [
          `${row.group_key || optionGroupKey(row.group_name)}::${row.option_key || optionSelectionKey(row.option_name)}`,
          row.is_available !== false,
        ])
      );
      const itemRows = withBranchMenuAvailability(rawItems.map((item) => {
        const variants = Array.isArray(item.variants)
          ? item.variants.map((group) => {
              const key = optionGroupKey(group.name || group.groupName || group.label || group.id);
              const groupAvailable = optionGroupAvailabilityByGroup.has(key) ? optionGroupAvailabilityByGroup.get(key) : null;
              const options = Array.isArray(group.options)
                ? group.options.map((option) => {
                    const optKey = optionSelectionKey(option.name || option.label || option.id || option.value);
                    const mapKey = `${key}::${optKey}`;
                    if (!optionAvailabilityBySelection.has(mapKey)) return option;
                    const isAvailable = optionAvailabilityBySelection.get(mapKey);
                    return { ...option, isAvailable, is_available: isAvailable };
                  })
                : group.options;
              if (groupAvailable === null) return { ...group, options };
              return { ...group, isAvailable: groupAvailable, is_available: groupAvailable, options };
            })
          : item.variants;
        return {
          ...item,
          variants,
          global_is_available: item.is_available !== false,
        };
      }), sid, cats, itemStoreAvailability, categoryStoreAvailability, itemStoreStock);
      setItems(itemRows);
      setCategories(cats);
      const cachedCustomers = Array.isArray(cachedSnapshot?.customers) ? cachedSnapshot.customers : [];
      if (cachedCustomers.length > 0) {
        setCustomers((current) => (current.length > 0 ? current : cachedCustomers));
      }
      await serializeCatalogCache(async () => {
      if (availabilityRevision !== catalogAvailabilityRevision.current) return;
      await setLocalSnapshot("pos_catalog", {
        cached_at: new Date().toISOString(),
        syncCursor: syncStartedAt,
        catalogFingerprint,
        lastFullSyncAt: changedSince ? cachedSnapshot?.lastFullSyncAt : syncStartedAt,
        rawItems,
        items: itemRows,
        categories: cats,
        itemStoreAvailability,
        itemStoreStock,
        categoryStoreAvailability,
        optionGroupStoreAvailability,
        optionSelectionStoreAvailability,
        customers: customers.length > 0 ? customers.slice(0, 100) : cachedCustomers.slice(0, 100),
        recipeRows: recipeRes.error ? cachedSnapshot?.recipeRows || [] : recipeRows,
        recipeInventoryItems: recipeInventoryRes.error ? cachedSnapshot?.recipeInventoryItems || [] : recipeInventoryItems,
      }, { storeId: sid });
      });
      localStorage.removeItem(POS_OFFLINE_CACHE_KEY);
      setIsOfflineMode(false);

      await loadPosSettings(sid);
      await loadPrinters(sid);
      await loadBarPrinterCategories(sid, cats);
    } catch (e) {
      if (availabilityRevision !== catalogAvailabilityRevision.current) return;
      const cached = cachedSnapshot || (await getLocalSnapshot("pos_catalog", { storeId: sid }))?.data;
      if (cached?.items?.length) {
        if (!items.length) setItems(restoreCachedItems(cached));
        setCategories(cached.categories || []);
        setCustomers(cached.customers || []);
        setRecipeRows(cached.recipeRows || []);
        setRecipeInventoryItems(cached.recipeInventoryItems || []);
        setIsOfflineMode(true);
        showToast("warn", "Offline Cache Loaded", `Using saved POS data from ${formatReceiptDateTime(cached.cached_at)}.`);
      } else {
        showToast("error", "Loading Error", e.message);
      }
    } finally {
      if (showLoadingState) setLoading(false);
    }
  }

  async function autoPrintBarCupLabels({
    orderId,
    labelCart = cart,
    labelDining = diningOptionName || "WEB ORDER",
    printedAt = new Date(),
  } = {}) {
    if (!shouldAutoPrintCupLabels(labelDining)) return;

    try {
    const liveGroups = await loadBarPrinterCategories(storeId);
    const barGroup = liveGroups.find(group => group.key === "bar");
    const jobs = cupLabelJobs(labelCart, lines => buildCupLabels({
      orderId,
      cart: lines,
      diningOptionName: bookingDisplayLabel(labelDining, confirmedBookings, bookingLabelMetadata),
      printedAt,
      storeName: currentStore?.store_name || currentStore?.name || currentStore?.branch_name || "Juja Brew & Bites",
      barCategoryIds: barGroup?.categoryIds || [],
      barCategoryNames: barGroup?.categoryNames || [],
    }));
    if (!jobs.length) return;

      const namespace = `pos_cup_labels:${orderId}`;
      const work = () => deliverOrderSlips({
        jobs,
        load: async () => (await getLocalSnapshot(namespace, { storeId }))?.data,
        persist: printed => setLocalSnapshot(namespace, { ...printed }, { storeId }),
        print: job => printByRoleWhenReady("cup_label", job.text),
      });
      const delivery = orderSlipWorkRef.current.then(work, work);
      orderSlipWorkRef.current = delivery.catch(() => {});
      await delivery;
    } catch (printError) {
      showToast("warn", "Cup Label Not Printed", printError?.message || "Select and save the Bluetooth cup label printer in POS Settings.");
    }
  }

  async function isBluetoothPrinterConnected(role = "receipt", config = printerConfig) {
    const cfg = config?.[role];
    if (!cfg || cfg.transport === "browser") return true;
    if (getCachedBluetoothPrinterCharacteristic(cfg)) return true;

    if (isNativeBluetoothApp()) {
      try {
        if (isClabelCt221bCupLabelConfig(role, cfg)) {
          await connectNativeClassicCt221b(cfg);
          return true;
        }
        if (!cfg?.ble_device_id) return false;
        const characteristic = await bleConnect(cfg);
        cacheBluetoothPrinterCharacteristic(cfg, characteristic);
        return true;
      } catch (error) {
        console.warn(`Native ${role} printer reconnect failed`, error);
        return false;
      }
    }

    const cachedDevice = getCachedBluetoothPrinterDevice(cfg);
    if (cachedDevice?.gatt?.connected) return true;

    try {
      const serviceUuid = normalizeBluetoothUuid(cfg?.ble_service_uuid, DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID);
      const rememberedDevice = await findSavedBluetoothDevice(cfg, serviceUuid);
      cacheBluetoothPrinterDevice(rememberedDevice, cfg);
      return !!rememberedDevice?.gatt?.connected;
    } catch {
      return false;
    }
  }

  function promptPrinterReconnectBeforePrint(role = "receipt") {
    const roleLabel = PRINTER_ROLE_LABELS[role] || "Bluetooth Printer";
    return new Promise((resolve, reject) => {
      pendingPrinterReconnectRef.current = { role, resolve, reject };
      showToast("warn", `${roleLabel} Disconnected`, "Reconnect the printer first before printing.");
      setPrinterPermissionRole(role);
    });
  }

  const printerWorkRef = useRef(Promise.resolve());
  async function printByRoleWhenReady(role, text, options = {}) {
    const work = async () => {
      const config = await loadPrinters(storeId);
      if (!config?.[role]) throw new Error("No saved printer for this group. Open Printer Setup and choose a printer.");
      const ready = await isBluetoothPrinterConnected(role, config);
      if (!ready) await promptPrinterReconnectBeforePrint(role);
      return printByRole(role, text, config, { fallbackToBrowser: false, ...options });
    };
    const result = printerWorkRef.current.then(work, work);
    printerWorkRef.current = result.catch(() => {});
    return result;
  }

  const orderSlipWorkRef = useRef(Promise.resolve());
  async function autoPrintOrderSlip({
    orderId,
    slipCart = cart,
    slipDining = diningOptionName || "POS ORDER",
    slipCustomer = attachedCustomer?.name || "",
    slipBookingName = selectedBooking?.customer_name || "",
    slipTotal = totalDue,
    printedAt = new Date(),
    titleSuffix = "",
    throwOnError = false,
  } = {}) {
    try {
    const cartRows = slipCart || [];
    if (cartRows.length === 0) return;

    const livePrinterGroups = await loadBarPrinterCategories(storeId);
    const configuredJobs = (livePrinterGroups || [])
      .map((group) => ({
        groupName: normalizeLabelLine(group.name || "Order Slip"),
        key: String(group.id || group.name),
        items: filterItemsByPrinterGroup(cartRows, group.categoryIds, group.categoryNames),
      }))
      .filter((job) => job.items.length > 0);

    const routedItems = new Set(configuredJobs.flatMap(job => job.items));
    const unmatchedItems = cartRows.filter(line => !routedItems.has(line));
    const allPrintJobs = withCustomerOrderSlip([...configuredJobs, ...(unmatchedItems.length
      ? [{ key: "unassigned", groupName: "Order Slip", items: unmatchedItems }]
      : [])], cartRows, slipDining);

      const { data: slipSettings, error: slipSettingsError } = await supabase.from("pos_receipt_settings")
        .select("print_kitchen_order_slips").eq("store_id", storeId).maybeSingle();
      const printJobs = enabledOrderSlipJobs(allPrintJobs, !slipSettingsError && slipSettings?.print_kitchen_order_slips === true);
      const print = async (job) => {
        const groupTitle = job.groupName.toUpperCase();
        const slipText = buildOrderSlipText({
          orderId,
          cart: job.items,
          diningOptionName: bookingDisplayLabel(slipDining, confirmedBookings, { ...bookingLabelMetadata, reservation_booking_name: slipBookingName }),
          customerName: slipCustomer,
          total: job.useFullTotal ? slipTotal : calcTotal(job.items),
          printedAt,
          slipTitle: `${job.slipTitle || (groupTitle.endsWith("ORDER SLIP") ? groupTitle : `${groupTitle} ORDER SLIP`)}${titleSuffix}`,
        });
        await printByRoleWhenReady("receipt", slipText);
      };
      if (titleSuffix) {
        for (const job of printJobs) await print(job);
        return printJobs.length;
      }
      const namespace = `pos_order_slips:${orderId}`;
      const work = () => deliverOrderSlips({
        jobs: printJobs,
        load: async () => (await getLocalSnapshot(namespace, { storeId }))?.data,
        persist: printed => setLocalSnapshot(namespace, { ...printed }, { storeId }),
        print,
      });
      const delivery = orderSlipWorkRef.current.then(work, work);
      orderSlipWorkRef.current = delivery.catch(() => {});
      return await delivery;
    } catch (printError) {
      if (throwOnError) throw printError;
      showToast("warn", "Order Slip Not Printed", printError?.message || "Select and save the receipt printer in POS Settings.");
      return 0;
    }
  }


  const savedTableSelectionLocked = Boolean(originalTicketId && isTableDiningOption(
    (diningOptions || []).find((option) => String(option.id) === String(diningOption))?.name || ""
  ));
  const occupiedTableKeys = useMemo(() => {
    const keys = new Set();

    (savedTickets || []).forEach((ticket) => {
      const key = tableDiningKey(ticket.order_type || ticket.ticket_name);
      if (key) keys.add(key);
    });

    (activeKitchenTables || []).forEach((ticket) => {
      if (ticket.key) keys.add(ticket.key);
    });

    return keys;
  }, [savedTickets, activeKitchenTables]);

  const occupiedDiningOptionIds = useMemo(() => {
    const ids = new Set();
    (diningOptions || []).forEach((option) => {
      const key = tableDiningKey(option?.name);
      if (key && occupiedTableKeys.has(key)) ids.add(String(option.id));
    });
    return ids;
  }, [diningOptions, occupiedTableKeys]);

  function isDiningOptionOccupied(optionName) {
    const key = tableDiningKey(optionName);
    return Boolean(key && occupiedTableKeys.has(key));
  }

  async function loadDiningOptionOrder(optionName, selectionVersion = diningSelectionVersionRef.current) {
    if (!storeId) return false;
    // Shared destinations never identify a customer's saved ticket. Only
    // numbered tables are exclusive; resume every other ticket explicitly.
    if (!isTableDiningOption(optionName)) {
      if (!originalTicketId || cart.length === 0) {
        setOriginalTicketId(null);
        clearActiveWebOrderContext();
      }
      return true;
    }
    const { data, error } = await supabase
      .from("open_tickets")
      .select("*")
      .eq("order_type", optionName)
      .eq("store_id", storeId)
      .order("created_at", { ascending: false })
      .limit(1);

    if (selectionVersion !== diningSelectionVersionRef.current) return false;
    if (error) {
      showToast("error", "Ticket Load Failed", error.message);
      return;
    }

    const ticket = (data || [])[0] || null;

    // Changing the dining label moves the current saved ticket. Keep its ID
    // and existing cart so the next save compares against its original items.
    if (originalTicketId && cart.length > 0) {
      if (ticket && isTableDiningOption(optionName) && String(ticket.id) !== String(originalTicketId)) {
        showToast("warn", "Table Occupied", `${optionName} already has a saved ticket. Resume it from Saved Tickets instead.`);
        return false;
      }
      showToast("info", "Dining Option Changed", `${optionName}. Save to update this ticket.`);
      return true;
    }

    if (ticket) {
      if (isTableDiningOption(optionName) && String(ticket.id) !== String(originalTicketId || "")) {
        showToast("warn", "Table Occupied", `${optionName} already has a saved ticket. Resume it from Saved Tickets instead.`);
        return false;
      }

      if (cart.length > 0) {
        setOriginalTicketId(null);
        clearActiveWebOrderContext();
        showToast("info", "Dining Option Changed", `${optionName} has a saved ticket. Your current cart was kept.`);
        return true;
      }

      const lineItemsByTicket = await fetchOpenTicketLineItems([ticket.id], storeId);
      if (selectionVersion !== diningSelectionVersionRef.current) return false;
      const ticketItems = lineItemsByTicket.get(String(ticket.id)) || ticket.items || [];
      setOriginalTicketId(ticket.id);
      setCart(ticketItems);
      clearActiveWebOrderContext(); // Clear web tracking context when switching to a physical table
      const linkedCustomer = customers.find((c) => c.id === ticket.customer_id);
      setAttachedCustomer(linkedCustomer || null);
      showToast("info", "Table Loaded", optionName);
    } else {
      setOriginalTicketId(null);
      clearActiveWebOrderContext();
      showToast("info", "Dining Option Changed", optionName);
    }
    return true;
  }

  async function handleDiningChange(optionId) {
    if (savedTableSelectionLocked && String(optionId) !== String(diningOption)) {
      showToast("warn", "Table Locked", "This saved ticket must stay on its assigned table.");
      return;
    }
    const opt = (diningOptions || []).find((d) => String(d.id) === String(optionId));
    const name = opt?.name || "";

    if (!name) {
      showToast("warn", "Dining Option Required", "Select a valid dining option before updating this ticket.");
      return;
    }

    if (isTableDiningOption(name) && isDiningOptionOccupied(name)) {
      showToast("warn", "Table Occupied", `${name} already has a saved ticket or active kitchen order.`);
      return;
    }

    const selectionVersion = ++diningSelectionVersionRef.current;
    const changed = await loadDiningOptionOrder(name, selectionVersion);
    if (!changed || selectionVersion !== diningSelectionVersionRef.current) return;

    setDiningOption(optionId);
    if (!/grab|shopee/i.test(name) && !isVipRoomDiningOptionName(name) && name !== "VIP Booking") setGrabOrderNumber("");
  }

  async function saveTableOrder() {
    if (isVipBooking && !selectedBooking) throw new Error("Select a confirmed booking before saving its ticket.");
    const savedItems = jsonSafeValue(enrichOrderItemsForKds(cart));

    if (activeWebOrderId) {
      const activeWebOrderStore = activeWebOrderBranchId || storeId;
      if (!activeWebOrderStore) throw new Error("Store is still loading. Please refresh POS or sign in again before saving this web order.");
      // Direct rewrite update to keep the active web order synchronized 
      const { data: savedWebOrder, error } = await supabase
        .from("web_orders")
        .update({
          items: savedItems,
          subtotal: Number(subtotal),
          total: Number(subtotal),
        })
        .eq("id", activeWebOrderId)
        .or(buildStoreOrderFilter(activeWebOrderStore))
        .in("status", TARGET_WEB_STATUSES)
        .is("receipt_number", null)
        .select("id, fulfillment_type, dining_option")
        .maybeSingle();
      if (error) throw error;
      if (!savedWebOrder?.id) {
        setPaymentOpen(false);
        clearTicketSoft();
        await fetchAcceptedWebOrders();
        throw new Error("This web order was already charged or closed on another POS device. The stale cart was cleared.");
      }
      const savedWebDining = webDiningOptionLabel(savedWebOrder.fulfillment_type || savedWebOrder.dining_option);
      setActiveWebOrderFulfillmentType(savedWebOrder.fulfillment_type || savedWebOrder.dining_option);
      await autoPrintOrderSlip({
        orderId: activeWebOrderId,
        slipCart: savedItems,
        slipDining: savedWebDining,
        slipCustomer: attachedCustomer?.name || "Web Customer",
        slipTotal: Number(subtotal || 0),
        printedAt: new Date(),
        onlineBarOnly: true,
      });
      await autoPrintBarCupLabels({
        orderId: activeWebOrderId,
        labelCart: savedItems,
        labelDining: savedWebDining,
        printedAt: new Date(),
      });
      return;
    }

    if (!diningOption) return;
    if (!storeId) throw new Error("Store is still loading. Please refresh POS or sign in again before saving a ticket.");
    const name = ticketDiningLabel;
    if (!name) return;
    if (!originalTicketId && isTableDiningOption(name) && isDiningOptionOccupied(name)) {
      throw new Error(`${name} already has a saved ticket or active kitchen order.`);
    }

    const payload = {
      ticket_name: name,
      order_type: name,
      customer_id: attachedCustomer?.id || null,
      store_id: storeId,
      items: savedItems,
      total_amount: Number(subtotal || 0),
    };

    if (originalTicketId) {
      let { data: existingTicket, error: existingTicketError } = await supabase
        .from("open_tickets")
        .select("id, store_id, items, created_at, order_type")
        .eq("id", originalTicketId)
        .eq("store_id", storeId)
        .maybeSingle();

      if (existingTicketError) throw existingTicketError;

      if (!existingTicket?.id) {
        throw new Error("Saved ticket was not updated. Please reopen the saved ticket and try again.");
      }
      assertTicketInCurrentStore(existingTicket, "update it");
      if (isVipBooking && savedTicketBookingLocked(existingTicket) && existingTicket.order_type !== name) {
        throw new Error("This ticket is already tagged to a booking. Reopen it from Saved Tickets.");
      }

      const savedTicketId = existingTicket.id;
      const previousLineItemsByTicket = await fetchOpenTicketLineItems([savedTicketId], storeId);
      const previousSavedItems = previousLineItemsByTicket.get(String(savedTicketId)) || existingTicket.items || [];
      const addedItems = getAddedTicketLines(previousSavedItems, savedItems);

      let ticketUpdate = supabase
        .from("open_tickets")
        .update(payload)
        .eq("id", savedTicketId)
        .eq("store_id", storeId);
      if (isVipBooking) {
        ticketUpdate = existingTicket.order_type == null
          ? ticketUpdate.is("order_type", null)
          : ticketUpdate.eq("order_type", existingTicket.order_type);
      }
      const { data: ticketRow, error } = await ticketUpdate
        .select("id, store_id, created_at")
        .maybeSingle();

      if (error) throw error;
      if (!ticketRow?.id) {
        throw new Error("Saved ticket was not updated. Please reopen the saved ticket and try again.");
      }

      await syncOpenTicketLineItems(savedTicketId, savedItems, storeId);
      const ticketPrintedAt = ticketRow.created_at || new Date();
      if (addedItems.length > 0) {
        const kitchenAddedItems = getKitchenPrinterGroupItems(addedItems);
        if (kitchenAddedItems.length > 0) {
          const { error: kdsErr } = await appendKdsTicketItems(supabase, {
            sourceType: "pos",
            order: {
              id: savedTicketId,
              store_id: getTicketStoreId(ticketRow) || storeId,
              customer_name: attachedCustomer?.name || "Walk-in",
              order_type: name,
              dining_option: name,
              items: kitchenAddedItems,
              total_amount: Number(subtotal || 0),
              created_at: ticketRow.created_at || existingTicket.created_at,
            },
            items: kitchenAddedItems,
            status: "preparing",
          });
          if (kdsErr) showToast("warn", "KDS Sync Warning", kdsErr.message || "Kitchen sync needs attention; order slips will still print.");
        }
      }
      await autoPrintBarCupLabels({
        orderId: savedTicketId,
        labelCart: savedItems,
        labelDining: name,
        printedAt: ticketPrintedAt,
      });
      await autoPrintOrderSlip({
        orderId: savedTicketId,
        slipCart: savedItems,
        slipDining: name,
        slipCustomer: attachedCustomer?.name || "Walk-in",
        slipTotal: Number(subtotal || 0),
        printedAt: ticketPrintedAt,
      });
    } else {
      const { data: ticketRow, error } = await supabase.from("open_tickets").insert([payload]).select("*").single();
      if (error) throw error;
      setOriginalTicketId(ticketRow.id);
      await syncOpenTicketLineItems(ticketRow.id, savedItems, storeId);
      const { error: kdsErr } = await upsertKdsTicket(supabase, {
        sourceType: "pos",
        order: {
          id: ticketRow.id,
          store_id: storeId,
          customer_name: attachedCustomer?.name || "Walk-in",
          order_type: name,
          dining_option: name,
          items: savedItems,
          total_amount: Number(subtotal || 0),
          created_at: ticketRow.created_at,
        },
        status: "preparing",
      });
      if (kdsErr) showToast("warn", "KDS Sync Warning", kdsErr.message || "Kitchen sync needs attention; order slips will still print.");
      await autoPrintOrderSlip({
        orderId: ticketRow.id,
        slipCart: savedItems,
        slipDining: name,
        slipCustomer: attachedCustomer?.name || "Walk-in",
        slipTotal: Number(subtotal || 0),
        printedAt: ticketRow.created_at || new Date(),
      });
      await autoPrintBarCupLabels({
        orderId: ticketRow.id,
        labelCart: savedItems,
        labelDining: name,
        printedAt: ticketRow.created_at || new Date(),
      });
    }
  }

  async function fetchSavedTickets(sid = storeId) {
    if (!sid) {
      setSavedTickets([]);
      return;
    }
    const cached = (await getLocalSnapshot("pos_open_tickets", { storeId: sid }))?.data;
    if (Array.isArray(cached)) setSavedTickets(cached);

    let res = await supabase
      .from("open_tickets")
      .select("id, store_id, ticket_name, order_type, customer_id, items, total_amount, applied_voucher, created_at, updated_at")
      .eq("store_id", sid)
      .order("created_at", { ascending: false })
      .limit(100);

    if (res.error && /applied_voucher/i.test(res.error.message || "")) {
      res = await supabase
          .from("open_tickets")
          .select("id, store_id, ticket_name, order_type, customer_id, items, total_amount, created_at, updated_at")
          .eq("store_id", sid)
          .order("created_at", { ascending: false })
          .limit(100);
    }

    if (res.error) {
      showToast("error", "Load Failed", res.error.message);
      if (!Array.isArray(cached)) setSavedTickets([]);
      return;
    }

    const storeTickets = (res.data || []).filter((ticket) => isTicketInStore(ticket, sid));
    const lineItemsByTicket = await fetchOpenTicketLineItems(storeTickets.map((t) => t.id), sid);
    const enriched = storeTickets.map((t) => {
      const c = customers.find((x) => x.id === t.customer_id);
      return {
        ...t,
        items: lineItemsByTicket.get(String(t.id)) || t.items || [],
        _customerName: c?.name || "Walk-in",
      };
    });

    setSavedTickets(enriched);
    await setLocalSnapshot("pos_open_tickets", enriched, { storeId: sid });
  }

  async function fetchSavedTicketAuditLogs(sid = storeId) {
    if (!sid) {
      setSavedTicketAuditLogs([]);
      return;
    }

    setSavedTicketAuditLoading(true);
    const [savedResult, cartResult] = await Promise.all([
      supabase
        .from("saved_ticket_audit_logs")
        .select("id, ticket_id, action, reason, actor_name, ticket_name, order_type, item_name, created_at, ticket_snapshot")
        .eq("store_id", sid)
        .in("action", ["item_voided", "ticket_voided", "ticket_deleted", "ticket_items_changed"])
        .order("created_at", { ascending: false })
        .limit(200),
      supabase
        .from("pos_cart_audit_logs")
        .select("id, cart_session_id, action, actor_name, item_name, cart_context, created_at")
        .eq("store_id", sid)
        .in("action", ["item_added", "item_removed"])
        .order("created_at", { ascending: false })
        .limit(200),
    ]);

    setSavedTicketAuditLoading(false);
    if (savedResult.error || cartResult.error) {
      const error = savedResult.error || cartResult.error;
      console.error("POS audit history load failed:", error);
      showToast("error", "History Load Failed", error.message);
      return;
    }
    const cartLogs = (cartResult.data || []).map((log) => ({
      ...log,
      ticket_id: log.cart_session_id,
      ticket_name: log.cart_context?.dining_option || "Active POS Cart",
      order_type: log.cart_context?.web_order_id
        ? `Web Order: #${String(log.cart_context.web_order_id).slice(0, 8).toUpperCase()}`
        : log.cart_context?.dining_option || "Active POS Cart",
      reason: log.cart_context?.operation ? String(log.cart_context.operation).replaceAll("_", " ") : "POS cart action",
    }));
    const history = [...(savedResult.data || []), ...cartLogs]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 200);
    const labels = [...new Set(history.map(log => log.order_type || log.ticket_name).filter(label => /^VIP Booking(?:\s|$)/i.test(label || "")))];
    let names = {};
    if (labels.length) {
      const result = await supabase.rpc("resolve_pos_booking_labels", { p_store_id: sid, p_labels: labels });
      if (result.error) console.warn("Booking history names could not be loaded:", result.error.message);
      else names = result.data || {};
    }
    setSavedTicketAuditLogs(history.map(log => ({ ...log, ticket_snapshot: {
      ...log.ticket_snapshot, reservation_booking_name: names[log.order_type || log.ticket_name] || log.ticket_snapshot?.reservation_booking_name,
    } })));
  }

  async function fetchActiveKitchenTables(sid = storeId, printerGroups = orderSlipPrinterGroups) {
    if (!sid) {
      setActiveKitchenTables([]);
      return;
    }

    const kitchenGroup = kitchenPrinterGroup(printerGroups);
    if (!kitchenGroup) {
      setActiveKitchenTables([]);
      return;
    }

    const { data, error } = await supabase
      .from("kds_tickets")
      .select("source_id, dining_option, status, items")
      .eq("store_id", String(sid))
      .in("status", ["pending", "scheduled", "accepted", "preparing", "ready"])
      .limit(100);

    if (error) {
      console.warn("Active kitchen table load failed:", error);
      setActiveKitchenTables([]);
      return;
    }

    setActiveKitchenTables(
      (data || [])
        .filter((ticket) => {
          const activeItems = (Array.isArray(ticket.items) ? ticket.items : []).filter(isActiveKdsKitchenItem);
          return filterItemsByPrinterGroup(activeItems, kitchenGroup.categoryIds, kitchenGroup.categoryNames).length > 0;
        })
        .map((ticket) => ({
          source_id: ticket.source_id,
          key: tableDiningKey(ticket.dining_option),
        }))
        .filter((ticket) => ticket.key)
    );
  }

  async function fetchAcceptedWebOrders() {
    if (!storeId) return;

    const { data, error } = await supabase
      .from("web_orders")
      .select("*")
      .in("status", TARGET_WEB_STATUSES)
      .or(buildStoreOrderFilter(storeId))
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) {
      showToast("error", "Web Orders Failed", error.message);
      setWebOrders([]);
      return;
    }

    setWebOrders((data || []).filter((order) => !isClosedOrChargedWebOrder(order)));
  }

  async function refreshPosNow() {
    if (!storeId || manualRefreshing) return;

    setManualRefreshing(true);
    try {
      await Promise.all([
        fetchPendingCount(storeId),
        currentUserId ? loadShiftState(storeId, currentUserId) : Promise.resolve(),
        fetchData(storeId, { showLoading: false, forceRefresh: true }),
        fetchSavedTickets(storeId),
        fetchActiveKitchenTables(),
        fetchAcceptedWebOrders(),
        managementOpen ? fetchReceiptLogs() : Promise.resolve(),
      ]);
      showToast("success", "POS Refreshed", "Latest menu, tickets, web orders, and receipts loaded.");
    } catch (err) {
      showToast("error", "Refresh Failed", err?.message || "Unable to refresh POS.");
    } finally {
      setManualRefreshing(false);
    }
  }

  useEffect(() => {
    if (!storeId || !currentUserId || shiftStatus === "loading") return;

    let cancelled = false;
    const refreshPos = async () => {
      if (autoRefreshInFlightRef.current || cancelled) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      autoRefreshInFlightRef.current = true;

      try {
        await Promise.all([
          fetchPendingCount(storeId),
          loadShiftState(storeId, currentUserId),
          fetchSavedTickets(storeId),
          fetchActiveKitchenTables(),
          fetchAcceptedWebOrders(),
          managementOpen ? fetchReceiptLogs() : Promise.resolve(),
        ]);
      } catch (err) {
        console.warn("POS auto refresh failed", err);
      } finally {
        autoRefreshInFlightRef.current = false;
      }
    };

    const timer = window.setInterval(refreshPos, POS_AUTO_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [storeId, shiftStatus, managementOpen, currentUserId]);

  useEffect(() => {
    if (!storeId || shiftStatus === "loading") return undefined;

    const refreshCatalog = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      fetchData(storeId, { showLoading: false }).catch((err) => {
        console.warn("POS catalog refresh failed", err);
      });
    };

    const timer = window.setInterval(refreshCatalog, POS_CATALOG_REFRESH_MS);
    window.addEventListener("focus", refreshCatalog);
    window.addEventListener("online", refreshCatalog);
    document.addEventListener("visibilitychange", refreshCatalog);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshCatalog);
      window.removeEventListener("online", refreshCatalog);
      document.removeEventListener("visibilitychange", refreshCatalog);
    };
  }, [storeId, shiftStatus]);

  useEffect(() => {
    if (!storeId || shiftStatus === "loading") return undefined;

    let refreshTimer = null;
    const queueCatalogRefresh = (payload) => {
      const row = payload?.new || payload?.old || {};
      if (row.store_id && String(row.store_id) !== String(storeId)) return;
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
          fetchData(storeId, { showLoading: false }).catch((err) => {
          console.warn("POS Realtime catalog refresh failed", err);
        });
      }, 500);
    };

    const channel = supabase
      .channel(`pos-catalog:${storeId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "menu_items" }, queueCatalogRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "menu_categories" }, queueCatalogRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "menu_item_store_availability" }, queueCatalogRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "menu_item_store_stock" }, queueCatalogRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "menu_category_store_availability" }, queueCatalogRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "option_group_store_availability" }, queueCatalogRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "option_selection_store_availability" }, queueCatalogRefresh)
      .subscribe();

    return () => {
      window.clearTimeout(refreshTimer);
      supabase.removeChannel(channel);
    };
  }, [storeId, shiftStatus, supabase]);

  async function openAcceptedWebOrders() {
    await fetchAcceptedWebOrders();
    setWebOrdersOpen(true);
  }

  async function changeAcceptedWebOrderType(order, nextType, deliveryAddress) {
    if (!order?.id || changingWebOrderTypeId) return;
    setChangingWebOrderTypeId(order.id);
    try {
      const { data: updated, error } = await supabase.rpc("change_pos_web_order_type", {
        p_order_id: order.id, p_store_id: storeId, p_order_type: nextType,
        p_expected_updated_at: order.updated_at,
        p_delivery_address: nextType === "DELIVERY" ? deliveryAddress.trim() : null,
      });
      if (error) throw error;
      if (!updated?.id) throw new Error("Order type was not updated. Refresh and try again.");
      setWebOrders(rows => rows.map(row => row.id === updated.id ? updated : row));
      if (activeWebOrderId === updated.id) {
        setActiveWebOrderFulfillmentType(updated.fulfillment_type);
        const option = diningOptions.find(row => String(row.name).toUpperCase() === nextType);
        setDiningOption(option?.id || "");
      }
      showToast("success", "Order Type Updated", webDiningOptionLabel(updated.fulfillment_type));
    } catch (error) {
      showToast("error", "Order Type Not Changed", error.message);
      await fetchAcceptedWebOrders();
    } finally { setChangingWebOrderTypeId(null); }
  }

  function editAcceptedWebOrder(order) {
    if (!requireOpenTicketShift()) return false;
    if (String(getWebOrderStoreId(order) || "") !== String(storeId || "")) {
      showToast("error", "Wrong Store Order", "This web order belongs to another store.");
      fetchAcceptedWebOrders();
      return false;
    }
    if (isClosedOrChargedWebOrder(order)) {
      if (String(activeWebOrderId || "") === String(order.id)) clearTicketSoft();
      fetchAcceptedWebOrders();
      showToast("error", "Web Order Already Charged", "This order is already closed and was removed from the active list.");
      return false;
    }
    setCart(enrichOrderItemsForKds(order.items || []));
    setOriginalTicketId(null);
    setActiveWebGcCodes(order.gc_codes || []);
    setActiveWebOrderId(order.id); // Secure tracking context parameter link
    setActiveWebOrderBranchId(getWebOrderStoreId(order) || storeId || null);
    setActiveWebOrderFulfillmentType(order.fulfillment_type || order.dining_option || "");

    const optionName = order.fulfillment_type || order.dining_option || "";
    const option = (diningOptions || []).find((d) => String(d.name).toLowerCase() === String(optionName).toLowerCase());
    setDiningOption(option?.id || "");
    const customer = customers.find(
      (c) =>
        c.id === order.customer_id ||
        String(c.name || "").toLowerCase() === String(order.customer_name || "").toLowerCase()
    );
    setAttachedCustomer(customer || null);
    setWebOrdersOpen(false);
    showToast("info", "Web Order Loaded", "Edit the order in the active ticket workspace.");
    return true;
  }

  async function removeAcceptedWebOrderItem(order, itemIndex) {
    if (!order?.id) return;
    if (isClosedOrChargedWebOrder(order)) {
      await fetchAcceptedWebOrders();
      showToast("error", "Order Already Closed", "Items cannot be changed after a web order is charged.");
      return;
    }
    const orderStoreId = getWebOrderStoreId(order) || storeId;
    if (String(orderStoreId || "") !== String(storeId || "")) {
      showToast("error", "Wrong Store Order", "This web order belongs to another store.");
      await fetchAcceptedWebOrders();
      return;
    }

    const currentItems = Array.isArray(order.items) ? order.items : [];
    if (!currentItems[itemIndex]) return;
    if (currentItems.length <= 1) {
      showToast("warn", "Cannot Remove Last Item", "Reject the web order instead if no items can be fulfilled.");
      return;
    }

    const removedItemName = currentItems[itemIndex]?.name || "Item";
    const nextItems = enrichOrderItemsForKds(currentItems.filter((_, idx) => idx !== itemIndex));
    const nextTotal = Number(calcTotal(nextItems).toFixed(2));

    const { data: updatedOrder, error } = await supabase
      .from("web_orders")
      .update({
        items: nextItems,
        subtotal: nextTotal,
        total: nextTotal,
      })
      .eq("id", order.id)
      .or(buildStoreOrderFilter(orderStoreId))
      .in("status", TARGET_WEB_STATUSES)
      .is("receipt_number", null)
      .select("id")
      .maybeSingle();

    if (error) {
      showToast("error", "Remove Item Failed", error.message);
      return;
    }
    if (!updatedOrder?.id) {
      await fetchAcceptedWebOrders();
      showToast("error", "Order Changed", "This web order was already charged or closed on another POS device.");
      return;
    }

    setWebOrders((current) =>
      current.map((row) =>
        String(row.id) === String(order.id)
          ? { ...row, items: nextItems, subtotal: nextTotal, total: nextTotal }
          : row
      )
    );
    showToast("success", "Item Removed", `${removedItemName} removed from the web order.`);
  }

  async function sendCustomerOrderPush(webOrderId, status) {
    if (!webOrderId || !status) return;
    try {
      const { data } = await supabase.auth.getSession();
      const accessToken = data?.session?.access_token;
      const response = await fetch("/api/customer/order-push", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({ webOrderId, status }),
      });
      if (!response.ok) {
        const details = await response.json().catch(() => ({}));
        console.warn("Customer push notification skipped:", details?.error || response.status);
      }
    } catch (error) {
      console.warn("Customer push notification skipped:", error);
    }
  }

  async function markWebOrderReady(order) {
    if (!order?.id) return;
    const orderStoreId = getWebOrderStoreId(order) || storeId;
    if (String(orderStoreId || "") !== String(storeId || "")) {
      showToast("error", "Wrong Store Order", "This web order belongs to another store.");
      await fetchAcceptedWebOrders();
      return;
    }
    if (isClosedOrChargedWebOrder(order)) {
      await fetchAcceptedWebOrders();
      showToast("error", "Order Already Closed", "A charged web order cannot be marked ready again.");
      return;
    }

    const { data: readyRow, error } = await supabase
      .from("web_orders")
      .update({ status: "ready", order_status: "ready", ready_at: new Date().toISOString() })
      .eq("id", order.id)
      .or(buildStoreOrderFilter(orderStoreId))
      .in("status", READY_WEB_STATUSES)
      .is("receipt_number", null)
      .select("id")
      .maybeSingle();

    if (error) {
      showToast("error", "Ready Failed", error.message);
      return;
    }
    if (!readyRow?.id) {
      await fetchAcceptedWebOrders();
      showToast("error", "Order Already Closed", "This web order was charged or changed on another POS device.");
      return;
    }

    await markKdsTicketStatus(supabase, { sourceType: "web", sourceId: order.id, status: "ready" });

    if (order.user_id) {
      await supabase.from("notifications").insert([{
        type: "web_order_ready",
        title: "Order Ready",
        message: "Your order is ready for pickup or delivery.",
        web_order_id: order.id,
        store_id: getWebOrderStoreId(order),
        target_user_id: order.user_id,
        target_role: "customer",
        metadata: { status: "ready" },
      }]);
    }
    await sendCustomerOrderPush(order.id, "ready");

    await fetchAcceptedWebOrders();
    showToast("success", "Customer Alert Sent", "Order status is now ready for pickup or delivery.");
  }

  function openWebOrderCharge(order) {
    if (!order?.id) return;
    if (!editAcceptedWebOrder(order)) return;
    setSelectedPayment("");
    setPaymentAmount("");
    window.setTimeout(() => setPaymentOpen(true), 0);
    showToast("info", "Charge Web Order", "Select payment details to complete this web order.");
  }

  async function createPointRewardVouchers(memberId, availablePoints) {
    if (!memberId) return null;

    const { error: rpcError } = await supabase.rpc("ensure_vouchers_for_member", { p_member_id: memberId });
    if (!rpcError) {
      const { data: refreshedMember } = await supabase
        .from("loyalty_members")
        .select("*")
        .eq("id", memberId)
        .maybeSingle();
      return refreshedMember || null;
    }

    const { data: member } = await supabase
      .from("loyalty_members")
      .select("*")
      .eq("id", memberId)
      .maybeSingle();
    if (!member?.id) return member || null;

    const voucherCount = Math.floor(Number(availablePoints || member["Available points"] || 0) / 100);
    if (voucherCount <= 0) return member;

    const now = Date.now();
    const voucherSuffix = () => {
      if (globalThis.crypto?.randomUUID) {
        return globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
      }
      return `${Date.now().toString(36)}${Math.floor(Math.random() * 1000000).toString(36)}`.slice(-8).toUpperCase();
    };
    const rows = Array.from({ length: voucherCount }, (_, idx) => {
      const voucherNumber = idx + 1;
      return {
        member_id: memberId,
        code: `PTS100-${voucherNumber}-${voucherSuffix()}`,
        reward_text: "FREE 16oz Drink or Waffle (100 Points Reward)",
        issued_at: new Date(now).toISOString(),
        expires_at: new Date(now + 90 * 86400000).toISOString(),
        status: "active",
        reward_type: "points",
        points_consumed: 100,
        points_consumed_at: new Date(now).toISOString(),
      };
    });

    const { error: insertError } = await supabase.from("vouchers").insert(rows);
    if (insertError) return member;

    const nextAvailable = Math.max(0, Number((Number(availablePoints || member["Available points"] || 0) - rows.length * 100).toFixed(2)));
    const { data: updatedMember } = await supabase
      .from("loyalty_members")
      .update({ "Available points": nextAvailable })
      .eq("id", memberId)
      .select("*")
      .maybeSingle();
    return updatedMember || member;
  }

  async function awardMemberLoyaltyPoints(memberOrId, pointsEarned, saleTotal = 0, orderId = null) {
    const memberId = typeof memberOrId === "string" ? memberOrId : memberOrId?.id;
    if (!memberId || !pointsEarned) return null;

    const { data: member, error: findErr } = await supabase
      .from("loyalty_members")
      .select("*")
      .eq("id", memberId)
      .maybeSingle();

    if (findErr || !member) {
      throw new Error(findErr?.message || "Linked loyalty member was not found.");
    }

    const resetResult = await resetMemberPointsIfExpired(supabase, member);
    const activeMember = resetResult.member || member;

    if (orderId) {
      const { data: awardedMember, error: awardErr } = await supabase.rpc("award_loyalty_points_for_order", {
        p_order_id: orderId,
        p_member_id: activeMember.id,
        p_points: Number(pointsEarned.toFixed(2)),
        p_sale_total: Number(saleTotal || 0),
      });

      if (!awardErr && awardedMember?.id) {
        const voucherMember = await createPointRewardVouchers(awardedMember.id, awardedMember["Available points"]);
        const finalMember = voucherMember || awardedMember;
        const normalizedMember = {
          ...finalMember,
          name: finalMember.customer_name || finalMember.name || "",
          code: finalMember.customer_code || finalMember.code || "",
          availablePoints: finalMember["Available points"] ?? 0,
          pointsBalance: finalMember["Points balance"] ?? 0,
        };

        setCustomers((prev) => prev.map((row) => (row.id === activeMember.id ? { ...row, ...normalizedMember } : row)));
        setAttachedCustomer((prev) => (prev?.id === activeMember.id ? { ...prev, ...normalizedMember } : prev));
        return normalizedMember;
      }

      const canFallbackToLegacyAward =
        awardErr?.message?.includes("Could not find the function") ||
        awardErr?.message?.includes("schema cache");
      if (!canFallbackToLegacyAward) {
        throw new Error(awardErr?.message || "Loyalty points were not awarded. Please review this order.");
      }
    }

    const currentBalance = Number(activeMember["Points balance"] || 0);
    const currentAvailable = Number(activeMember["Available points"] || 0);
    const currentVisits = Number(activeMember["Total visits"] || 0);
    const currentSpent = Number(activeMember["Total spent"] || 0);
    const nextBalance = Number((currentBalance + pointsEarned).toFixed(2));
    const nextAvailable = Number((currentAvailable + pointsEarned).toFixed(2));
    const nextSpent = Number((currentSpent + Number(saleTotal || 0)).toFixed(2));
    const visitStamp = new Date().toISOString();

    const { data: updatedMember, error: updateErr } = await supabase
      .from("loyalty_members")
      .update({
        "Points balance": nextBalance,
        "Available points": nextAvailable,
        "Total visits": currentVisits + 1,
        "Total spent": nextSpent,
        "First visit": activeMember["First visit"] || visitStamp,
        "Last visit": visitStamp,
      })
      .eq("id", activeMember.id)
      .select("*")
      .maybeSingle();

    if (updateErr) throw updateErr;
    if (!updatedMember?.id) throw new Error("Loyalty member was not updated. Please reselect the customer and try again.");

    const voucherMember = await createPointRewardVouchers(activeMember.id, nextAvailable);
    const finalMember = voucherMember || updatedMember;

    const normalizedMember = {
      ...finalMember,
      name: finalMember.customer_name || finalMember.name || "",
      code: finalMember.customer_code || finalMember.code || "",
      availablePoints: finalMember["Available points"] ?? 0,
      pointsBalance: finalMember["Points balance"] ?? 0,
    };

    setCustomers((prev) => prev.map((row) => (row.id === activeMember.id ? { ...row, ...normalizedMember } : row)));
    setAttachedCustomer((prev) => (prev?.id === activeMember.id ? { ...prev, ...normalizedMember } : prev));

    if (orderId) {
      const { data: markedOrder, error: markerErr } = await supabase
        .from("orders")
        .update({
          loyalty_points_awarded: Number(pointsEarned.toFixed(2)),
          loyalty_points_awarded_at: visitStamp,
          customer_id: activeMember.id,
          loyalty_member_id: activeMember.id,
          customer_name: finalMember.customer_name || finalMember.name || null,
        })
        .eq("id", orderId)
        .select("id")
        .maybeSingle();
      if (markerErr || !markedOrder?.id) {
        throw new Error(markerErr?.message || "Loyalty order marker was not updated. Please review this order.");
      }
    }

    return normalizedMember;
  }

  async function reverseMemberLoyaltyPoints(memberOrId, pointsToReverse, saleTotal = 0, orderId = null) {
    const memberId = typeof memberOrId === "string" ? memberOrId : memberOrId?.id;
    const points = Number(pointsToReverse || 0);
    if (!memberId || points <= 0) return null;

    const { data: member, error: findErr } = await supabase
      .from("loyalty_members")
      .select("*")
      .eq("id", memberId)
      .maybeSingle();

    if (findErr || !member) {
      console.warn("Loyalty point reversal skipped:", findErr?.message || "Member not found");
      return null;
    }

    if (orderId) {
      const { data: reversedMember, error: reverseErr } = await supabase.rpc("reverse_loyalty_points_for_order", {
        p_order_id: orderId,
        p_member_id: member.id,
        p_points: Number(points.toFixed(2)),
        p_sale_total: Number(saleTotal || 0),
      });

      if (!reverseErr && reversedMember?.id) {
        const normalizedMember = {
          ...reversedMember,
          name: reversedMember.customer_name || reversedMember.name || "",
          code: reversedMember.customer_code || reversedMember.code || "",
          availablePoints: reversedMember["Available points"] ?? 0,
          pointsBalance: reversedMember["Points balance"] ?? 0,
        };
        setCustomers((prev) => prev.map((row) => (row.id === member.id ? { ...row, ...normalizedMember } : row)));
        setAttachedCustomer((prev) => (prev?.id === member.id ? { ...prev, ...normalizedMember } : prev));
        return normalizedMember;
      }

      const canFallbackToLegacyReversal =
        reverseErr?.message?.includes("Could not find the function") ||
        reverseErr?.message?.includes("schema cache");
      if (!canFallbackToLegacyReversal) {
        console.warn("Loyalty point reversal skipped:", reverseErr?.message || "Atomic reversal failed");
        return null;
      }
    }

    const currentBalance = Number(member["Points balance"] || 0);
    const currentAvailable = Number(member["Available points"] || 0);
    const currentSpent = Number(member["Total spent"] || 0);
    const nextBalance = Number(Math.max(0, currentBalance - points).toFixed(2));
    const nextAvailable = Number(Math.max(0, currentAvailable - points).toFixed(2));
    const nextSpent = Number(Math.max(0, currentSpent - Number(saleTotal || 0)).toFixed(2));

    const { data: updatedMember, error: updateErr } = await supabase
      .from("loyalty_members")
      .update({
        "Points balance": nextBalance,
        "Available points": nextAvailable,
        "Total spent": nextSpent,
      })
      .eq("id", member.id)
      .select("*")
      .maybeSingle();

    if (updateErr) {
      console.warn("Loyalty point reversal skipped:", updateErr.message);
      return null;
    }

    const normalizedMember = {
      ...updatedMember,
      name: updatedMember.customer_name || updatedMember.name || "",
      code: updatedMember.customer_code || updatedMember.code || "",
      availablePoints: updatedMember["Available points"] ?? 0,
      pointsBalance: updatedMember["Points balance"] ?? 0,
    };

    setCustomers((prev) => prev.map((row) => (row.id === member.id ? { ...row, ...normalizedMember } : row)));
    setAttachedCustomer((prev) => (prev?.id === member.id ? { ...prev, ...normalizedMember } : prev));

    if (orderId) {
      const { data: orderAudit } = await supabase
        .from("orders")
        .select("loyalty_points_awarded")
        .eq("id", orderId)
        .maybeSingle();
      const currentAwarded = Number(orderAudit?.loyalty_points_awarded || 0);
      await supabase
        .from("orders")
        .update({ loyalty_points_awarded: Number(Math.max(0, currentAwarded - points).toFixed(2)) })
        .eq("id", orderId);
    }

    return normalizedMember;
  }

  function normalizeLoyaltyCustomer(row) {
    if (!row?.id) return null;
    return {
      ...row,
      id: row.id,
      name: row.customer_name || row.name || row.full_name || "",
      code: row.customer_code || row.code || "",
      phone: row.Phone || row.phone || row.contact_number || "",
      availablePoints: row["Available points"] ?? row.available_points ?? 0,
      pointsBalance: row["Points balance"] ?? row.points_balance ?? 0,
    };
  }

  async function resolveWebOrderLoyaltyCustomer(order) {
    if (!order) return null;
    const directIds = [order.loyalty_member_id, order.customer_id].map((value) => String(value || "").trim()).filter(Boolean);
    const localDirect = customers.find((customer) => directIds.includes(String(customer.id)));
    if (localDirect?.id) return normalizeLoyaltyCustomer(localDirect);

    for (const memberId of directIds) {
      const { data: directMember } = await supabase
        .from("loyalty_members")
        .select("*")
        .eq("id", memberId)
        .maybeSingle();
      if (directMember?.id) return normalizeLoyaltyCustomer(directMember);
    }

    const userId = String(order.user_id || "").trim();
    if (userId) {
      const localUserMember = customers.find((customer) => String(customer.user_id || customer.profile_id || "") === userId);
      if (localUserMember?.id) return normalizeLoyaltyCustomer(localUserMember);

      const { data: userMember } = await supabase
        .from("loyalty_members")
        .select("*")
        .eq("user_id", userId)
        .maybeSingle();
      if (userMember?.id) return normalizeLoyaltyCustomer(userMember);

      const { data: profile } = await supabase
        .from("profiles")
        .select("loyalty_account_id")
        .eq("id", userId)
        .maybeSingle();
      if (profile?.loyalty_account_id) {
        const { data: profileMember } = await supabase
          .from("loyalty_members")
          .select("*")
          .eq("id", profile.loyalty_account_id)
          .maybeSingle();
        if (profileMember?.id) return normalizeLoyaltyCustomer(profileMember);
      }
    }

    const orderName = String(order.customer_name || "").trim().toLowerCase();
    const orderContact = String(order.customer_contact || order.contact_number || order.phone || "").replace(/\D/g, "");
    const localMatch = customers.find((customer) => {
      const customerName = customerDisplayName(customer).trim().toLowerCase();
      const customerPhone = customerDisplayPhone(customer).replace(/\D/g, "");
      return (orderContact && customerPhone && customerPhone.endsWith(orderContact.slice(-10))) || (orderName && customerName === orderName);
    });
    if (localMatch?.id) return normalizeLoyaltyCustomer(localMatch);

    return null;
  }

  async function awardWebOrderLoyaltyPoints(order, pointsEarned, fallbackMemberId = null) {
    if (!pointsEarned) return null;

    try {
      const sourceOrderId = order?.pos_order_id || order?.source_order_id || null;
      const directMemberId = fallbackMemberId || order?.loyalty_member_id || order?.customer_id || null;
      const awardViaWebOrder = async (memberId) => {
        if (sourceOrderId) {
          const awardedMember = await awardMemberLoyaltyPoints(
            memberId,
            pointsEarned,
            order?.total || order?.subtotal || 0,
            sourceOrderId
          );

          if (order?.id) {
            const { data: sourceAward, error: sourceAwardError } = await supabase.from("orders")
              .select("loyalty_points_awarded,loyalty_points_awarded_at").eq("id", sourceOrderId).single();
            if (sourceAwardError) throw new Error("Unable to verify the source receipt loyalty award.");
            const awardStamp = sourceAward.loyalty_points_awarded_at || new Date().toISOString();
            const { error: webMarkerError } = await supabase
              .from("web_orders")
              .update({
                loyalty_member_id: memberId,
                loyalty_points_awarded: Number(sourceAward.loyalty_points_awarded ?? 0),
                loyalty_points_awarded_at: awardStamp,
                loyalty_sale_total: Number(order?.total || order?.subtotal || 0),
              })
              .eq("id", order.id);
            if (webMarkerError) console.warn("Web order loyalty marker was not updated:", webMarkerError.message);
          }

          return awardedMember;
        }

        if (!order?.id) return await awardMemberLoyaltyPoints(memberId, pointsEarned, order?.total || order?.subtotal || 0, null);
        const { data: awardedMember, error: awardErr } = await supabase.rpc("award_loyalty_points_for_web_order", {
          p_web_order_id: order.id,
          p_member_id: memberId,
          p_points: Number(pointsEarned.toFixed(2)),
          p_sale_total: Number(order?.total || order?.subtotal || 0),
        });
        if (awardErr) throw new Error(awardErr.message || "Web order loyalty points were not awarded.");
        const voucherMember = await createPointRewardVouchers(awardedMember.id, awardedMember["Available points"]);
        return normalizeLoyaltyCustomer(voucherMember || awardedMember);
      };

      if (directMemberId) {
        return await awardViaWebOrder(directMemberId);
      }

      let member = null;
      if (order?.user_id) {
        const { data: userMember, error: findErr } = await supabase
          .from("loyalty_members")
          .select("*")
          .eq("user_id", order.user_id)
          .maybeSingle();
        if (!findErr) member = userMember;

        if (!member?.id) {
          const { data: profile } = await supabase
            .from("profiles")
            .select("loyalty_account_id")
            .eq("id", order.user_id)
            .maybeSingle();
          if (profile?.loyalty_account_id) {
            const { data: profileMember } = await supabase
              .from("loyalty_members")
              .select("*")
              .eq("id", profile.loyalty_account_id)
              .maybeSingle();
            member = profileMember;
          }
        }
      }

      if (!member?.id) return null;
      return await awardViaWebOrder(member.id);
    } catch (err) {
      console.warn("Loyalty point update skipped:", err);
      throw err;
    }
  }

  async function fetchGcCashCollected() {
    if (!storeId) return 0;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const from = activeShiftStartMs ? new Date(activeShiftStartMs).toISOString() : `${today}T00:00:00+08:00`;
    const { data } = await supabase.auth.getSession();
    const response = await fetch(`/api/gift-certificate-purchases?storeId=${encodeURIComponent(storeId)}&cashFrom=${encodeURIComponent(from)}`, {
      headers: data.session?.access_token ? { Authorization: `Bearer ${data.session.access_token}` } : {}, cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Unable to verify e-GC cash collections.");
    const total = Number(result.cashCollected || 0);
    setGcCashCollected(total);
    return total;
  }

  const receiptCacheWorkRef = useRef(Promise.resolve());
  const receiptStoreRef = useRef(storeId);
  receiptStoreRef.current = storeId;
  const receiptRefreshRef = useRef(null);
  async function persistReceiptCache(incoming, sid = storeId) {
    const work = async () => {
      const previous = (await getLocalSnapshot("pos_receipts", { storeId: sid }))?.data || {};
      const next = mergeReceiptCache(previous, incoming);
      await setLocalSnapshot("pos_receipts", next, { storeId: sid });
      if (String(receiptStoreRef.current) === String(sid)) {
        setReceiptRows(next.rows);
        setReceiptItemRows(next.itemRows);
        setSelectedReceiptNumber(current => preferredReceiptNumber(next.rows, current));
      }
      return next;
    };
    const result = receiptCacheWorkRef.current.then(work, work);
    receiptCacheWorkRef.current = result.catch(() => {});
    return result;
  }

  async function cacheCompletedReceipt(order, lines, customer, sid = storeId) {
    const receiptNumber = order.receipt_number || order.order_number;
    if (!receiptNumber) return;
    const orderTotal = Number(order.total || 0);
    const discount = Number(order.discount || 0);
    const row = { ...order, items: lines, order_id: order.id, receipt_number: receiptNumber,
      date: formatReceiptDateTime(receiptDisplayTimestamp(order)),
      gross_sales: orderTotal + discount, discounts: discount, refund_amount: 0,
      net_sales: orderTotal, total_collected: orderTotal, payment_type: order.payment_method || "Other",
      payment_splits: paymentSplitEntries(order.source_metadata?.payment_splits, order.payment_method, orderTotal),
      description: order.dining_option || "POS Order", status: "Closed", customer,
      customer_name: customerDisplayName(customer), customer_code: customerDisplayCode(customer) };
    const itemRows = (lines || []).map((line, index) => ({ ...line,
      id: `${receiptNumber}-local-${index}`, receipt_number: receiptNumber,
      item: line.name, quantity: Number(line.quantity || line.qty || 1),
      gross_sales: lineGrossAmount(line), net_sales: lineNetAmount(line), status: "Closed" }));
    await persistReceiptCache({ rows: [row], itemRows }, sid);
  }

  async function fetchReceiptLogs(options = {}) {
    if (!storeId) return;
    if (receiptRefreshRef.current) {
      if (!options.strict) return receiptRefreshRef.current;
      await receiptRefreshRef.current;
    }
    const refresh = refreshReceiptLogs(options);
    receiptRefreshRef.current = refresh;
    try { return await refresh; } finally { receiptRefreshRef.current = null; }
  }

  async function refreshReceiptLogs({ force = false, archiveData, remoteResults, strict = false } = {}) {
    if (!strict) {
      fetchReservationCollections().catch(error => setBookingError(error.message));
      fetchGcCashCollected().catch(error => showToast("error", "e-GC collections unavailable", error.message));
    }
    const receiptSnapshot = await getLocalSnapshot("pos_receipts", { storeId });
    const cachedReceiptLog = receiptSnapshot?.data;
    if (cachedReceiptLog?.rows?.length) {
      const orderedCache = mergeReceiptCache({}, cachedReceiptLog);
      setReceiptRows(orderedCache.rows);
      setReceiptItemRows(cachedReceiptLog.itemRows || []);
      setSelectedReceiptNumber((current) =>
        preferredReceiptNumber(orderedCache.rows, current)
      );
    }
    if (!force && !remoteResults && receiptSnapshot?.cachedAt &&
      Date.now() - Date.parse(receiptSnapshot.cachedAt) < 30000) return;
    const receiptCutoff = new Date();
    receiptCutoff.setDate(receiptCutoff.getDate() - POS_RECEIPT_HISTORY_DAYS);
    const shiftCutoff = activeShiftStartMs ? new Date(activeShiftStartMs) : null;
    const receiptCutoffIso = shiftCutoff && shiftCutoff < receiptCutoff ? shiftCutoff.toISOString() : receiptCutoff.toISOString();
    const receiptLimit = shiftCutoff ? 1000 : 120;
    const resolveOrderCustomer = (order) => {
      const linked = customers.find((customer) =>
        String(customer.id) === String(order?.customer_id || "") ||
        String(customer.id) === String(order?.loyalty_member_id || "")
      );
      const name = customerDisplayName(linked) || order?.customer_name || "";
      const code = customerDisplayCode(linked) || order?.customer_code || "";
      return name || code ? { ...(linked || {}), name, customer_name: name, code, customer_code: code } : null;
    };

    const archiveDateKey = (value) => new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date(value));
    const { data: sessionData } = await supabase.auth.getSession();
    const archiveRequest = remoteResults ? Promise.resolve(archiveData) : fetch(`/api/archive/pos-receipts?from=${encodeURIComponent(archiveDateKey(receiptCutoffIso))}&to=${encodeURIComponent(archiveDateKey(new Date()))}&storeId=${encodeURIComponent(storeId || "")}`, {
      headers: sessionData?.session?.access_token ? { authorization: `Bearer ${sessionData.session.access_token}` } : {},
      cache: "no-store",
    }).then(async (response) => response.ok ? response.json() : ({ orders: [], webOrders: [], orderItems: [] }))
      .catch(() => ({ orders: [], webOrders: [], orderItems: [] }));
    const [receiptRes, webReceiptRes] = remoteResults || await Promise.all([
      supabase
      .from("orders")
      .select("*")
      .gte("created_at", receiptCutoffIso)
      .or(buildStoreOrderFilter(storeId))
      .order("created_at", { ascending: false })
        .limit(receiptLimit),
      supabase
        .from("web_orders")
        .select("*")
        .in("status", ["completed", "Completed"])
        .gte("created_at", receiptCutoffIso)
        .or(buildStoreOrderFilter(storeId))
        .order("created_at", { ascending: false })
        .limit(receiptLimit),
    ]);
    const archived = archiveData || {};
    if (!remoteResults) void archiveRequest.then(async history => {
      await receiptRefreshRef.current;
      if (history?.orders?.length || history?.webOrders?.length) {
        await refreshReceiptLogs({ force: true, archiveData: history, remoteResults: [receiptRes, webReceiptRes] });
      }
    }).catch(error => console.warn("Receipt archive refresh failed", error));
    if (receiptRes.error) {
      if (strict) throw receiptRes.error;
      showToast("error", "Receipts Failed", receiptRes.error.message);
      return;
    }
    if (strict && webReceiptRes.error) throw webReceiptRes.error;

    let refunds = receiptRefunds;
    if (typeof window !== "undefined") {
      try {
        refunds = JSON.parse(localStorage.getItem("pos_receipt_refunds") || "{}");
      } catch {
        refunds = {};
      }
    }
    const receiptStatusForOrder = (order, key) => {
      const orderRefund = Math.abs(Number(order?.refund_amount || 0));
      const orderTotal = Math.abs(Number(order?.total || order?.net_amount || order?.subtotal || 0));
      const status = String(order?.status || "").toLowerCase();
      const partialByAmount = orderRefund > 0 && (!orderTotal || orderRefund < orderTotal);
      if (status.includes("partial_refund") || status.includes("partial refund") || partialByAmount) return "Partial Refund";
      if (status.includes("refund")) return "Refunded";
      const cached = refunds[key]?.receipt;
      if (cached) return cached;
      return "Closed";
    };
    const receiptStatusForItem = (item, receiptNumber, fallbackKey) => {
      const status = String(item?.status || "").toLowerCase();
      if (item?.refunded_at || status.includes("refund")) return "Refunded";
      return refunds[receiptNumber]?.items?.[fallbackKey] || "Closed";
    };

    const mergeById = (archivedRows, liveRows) => Array.from(new Map(
      [...(archivedRows || []), ...(liveRows || [])].filter((row) => row?.id).map((row) => [String(row.id), row])
    ).values());
    const receiptData = mergeById(archived?.orders, receiptRes.data);
    const webReceiptData = mergeById(archived?.webOrders, webReceiptRes.data);
    const posRows = receiptData.map((order) => {
      const customer = resolveOrderCustomer(order);
      const displayTimestamp = receiptDisplayTimestamp(order);
      const receiptKey = order.receipt_number || order.order_number || String(order.id);
      const orderTotal = Number(order.total || 0);
      const orderDiscount = Number(order.discount || 0);
      const orderRefund = Number(order.refund_amount || 0);
      const paymentSplits = paymentSplitEntries(order?.source_metadata?.payment_splits, order.payment_method, orderTotal);
      return {
        ...order,
        receipt_number: receiptKey,
        order_id: order.id,
        date: displayTimestamp ? formatReceiptDateTime(displayTimestamp) : "",
        gross_sales: orderTotal + orderDiscount,
        discounts: orderDiscount,
        refund_amount: orderRefund,
        net_sales: Math.max(0, orderTotal - orderRefund),
        total_collected: orderTotal,
        payment_type: order.payment_method || "Other",
        payment_splits: paymentSplits,
        description: order.dining_option || "POS Order",
        status: receiptStatusForOrder(order, receiptKey),
        customer,
        customer_name: customerDisplayName(customer),
        customer_code: customerDisplayCode(customer),
      };
    });
    const chargedWebOrderIds = new Set(
      receiptData
        .map((order) => order.source_web_order_id)
        .filter(Boolean)
        .map((id) => String(id))
    );
    const webRows = webReceiptData
      .filter((order) => !chargedWebOrderIds.has(String(order.id)))
      .map((order) => {
        const displayTimestamp = receiptDisplayTimestamp(order);
        return {
          ...order,
          id: `WEB-${order.id}`,
          receipt_number: order.receipt_number || `WEB-${String(order.id).slice(0, 8).toUpperCase()}`,
          date: displayTimestamp ? formatReceiptDateTime(displayTimestamp) : "",
          gross_sales: Number(order.gross_amount ?? order.total ?? order.subtotal ?? 0),
          discounts: Number(order.discount_amount || 0),
          net_sales: Number(order.total || order.subtotal || 0),
          total_collected: Number(order.total || order.subtotal || 0),
          payment_type: order.payment_method || "Web Order",
          payment_splits: paymentSplitEntries(order?.source_metadata?.payment_splits, order.payment_method || "Web Order", Number(order.total || order.subtotal || 0)),
          description: `${order.dining_option || "Web Order"}${order.delivery_address ? ` - ${order.delivery_address}` : ""}`,
          status: refunds[`WEB-${order.id}`]?.receipt || "Closed",
          source: "web_order",
          web_items: order.items || [],
        };
      });
    const rows = [...posRows, ...webRows].sort((a, b) => new Date(receiptDisplayTimestamp(b) || 0) - new Date(receiptDisplayTimestamp(a) || 0));
    await persistReceiptCache({ rows });

    const posOrderIds = posRows.map((r) => r.order_id).filter(Boolean);
    const receiptNumberByOrderId = new Map(posRows.map((row) => [String(row.order_id), row.receipt_number]));
    const receiptOrderById = new Map(posRows.map((row) => [String(row.order_id), row]));
    const findReceiptSourceLine = (row) => {
      const sourceItems = receiptOrderById.get(String(row.order_id))?.items || [];
      if (!Array.isArray(sourceItems) || sourceItems.length === 0) return null;
      const rowMenuId = row.menu_item_id || row.menuItemId || row.menu_item || null;
      const rowName = normalizeLabelLine(row.item || row.name || "").toLowerCase();
      return sourceItems.find((line) => {
        const lineMenuId = line.menu_item_id || line.menuItemId || line.menuItemID || line.id || null;
        const lineName = normalizeLabelLine(line.name || line.item || line.item_name || "").toLowerCase();
        return (rowMenuId && lineMenuId && String(rowMenuId) === String(lineMenuId)) || (rowName && lineName === rowName);
      }) || null;
    };
    if (posOrderIds.length === 0) {
      const webOnlyItems = webRows.flatMap((order) =>
        (order.web_items || []).map((item, idx) => ({
          id: `${order.receipt_number}-${idx}`,
          receipt_number: order.receipt_number,
          item: item.name,
          quantity: item.quantity || item.qty || 1,
          net_sales: Number(item.unitPrice || item.price || 0) * Number(item.quantity || item.qty || 1),
          gross_sales: Number(item.unitPrice || item.price || 0) * Number(item.quantity || item.qty || 1),
          categoryId: item.categoryId || item.category_id || item.menu_category_id || null,
          category_id: item.category_id || item.categoryId || item.menu_category_id || null,
          category: item.category || item.categoryName || item.category_name || "",
          categoryName: item.categoryName || item.category_name || item.category || "",
          variantDetails: item.variantDetails || item.variant_details || "",
          selectedOptions: item.selectedOptions || item.selected_options || [],
          instructions: item.instructions || item.note || item.specialInstructions || item.special_instructions || "",
          status: "Closed",
        }))
      );
      setReceiptItemRows(webOnlyItems);
      await persistReceiptCache({ rows, itemRows: webOnlyItems });
      return;
    }

    const itemRes = await supabase
      .from("order_items")
      .select("*")
      .in("order_id", posOrderIds);
    if (!itemRes.error) {
      const itemData = mergeById(archived?.orderItems, itemRes.data);
      const posItems = itemData.filter((item) => receiptNumberByOrderId.has(String(item.order_id))).map((item) => {
        const sourceLine = findReceiptSourceLine(item);
        return ({
          ...item,
          receipt_number: receiptNumberByOrderId.get(String(item.order_id)) || String(item.order_id),
          item: item.name,
          net_sales: item.line_total,
          gross_sales: item.line_total,
          categoryId: item.categoryId || item.category_id || item.menu_category_id || sourceLine?.categoryId || sourceLine?.category_id || sourceLine?.menu_category_id || null,
          category_id: item.category_id || item.categoryId || item.menu_category_id || sourceLine?.category_id || sourceLine?.categoryId || sourceLine?.menu_category_id || null,
          category: item.category || item.categoryName || item.category_name || sourceLine?.category || sourceLine?.categoryName || sourceLine?.category_name || "",
          categoryName: item.categoryName || item.category_name || item.category || sourceLine?.categoryName || sourceLine?.category_name || sourceLine?.category || "",
          variantDetails: item.variantDetails || item.variant_details || item.variant_name || sourceLine?.variantDetails || sourceLine?.variant_details || sourceLine?.variant || "",
          selectedOptions: item.selectedOptions || item.selected_options || item.options || item.modifiers || sourceLine?.selectedOptions || sourceLine?.selected_options || sourceLine?.options || sourceLine?.modifiers || [],
          selected_options: item.selected_options || item.selectedOptions || item.options || item.modifiers || sourceLine?.selectedOptions || sourceLine?.selected_options || sourceLine?.options || sourceLine?.modifiers || [],
          instructions: item.instructions || item.note || item.specialInstructions || item.special_instructions || sourceLine?.instructions || sourceLine?.note || sourceLine?.specialInstructions || sourceLine?.special_instructions || "",
          status: receiptStatusForItem(item, receiptNumberByOrderId.get(String(item.order_id)) || String(item.order_id), item.id || item.name),
          refunded_at: item.refunded_at || null,
          refund_amount: Number(item.refund_amount || 0),
        });
      });
      const webItems = webRows.flatMap((order) =>
        (order.web_items || []).map((item, idx) => ({
          id: `${order.receipt_number}-${idx}`,
          receipt_number: order.receipt_number,
          item: item.name,
          quantity: item.quantity || item.qty || 1,
          net_sales: Number(item.unitPrice || item.price || 0) * Number(item.quantity || item.qty || 1),
          gross_sales: Number(item.unitPrice || item.price || 0) * Number(item.quantity || item.qty || 1),
          categoryId: item.categoryId || item.category_id || item.menu_category_id || null,
          category_id: item.category_id || item.categoryId || item.menu_category_id || null,
          category: item.category || item.categoryName || item.category_name || "",
          categoryName: item.categoryName || item.category_name || item.category || "",
          variantDetails: item.variantDetails || item.variant_details || "",
          selectedOptions: item.selectedOptions || item.selected_options || [],
          instructions: item.instructions || item.note || item.specialInstructions || item.special_instructions || "",
          status: refunds[order.receipt_number]?.items?.[`${order.receipt_number}-${idx}`] || "Closed",
        }))
      );
      const allItems = [...posItems, ...webItems];
      setReceiptItemRows(allItems);
      await persistReceiptCache({ rows, itemRows: allItems });
    }
  }

  useEffect(() => {
    if (storeId) fetchReceiptLogs().catch(error => console.warn("Receipt background refresh failed", error));
  }, [storeId]);

  function openManagement(view) {
    setManagementView(view);
    setPosMenuOpen(false);
    setManagementOpen(true);
    if (view === "receipts" || view === "shift") fetchReceiptLogs();
  }

  async function updateStoreOrderingStatus(nextStatus) {
    const sid = getResolvedBranchId();
    const normalized = normalizeStoreOrderingStatus(nextStatus);
    if (!sid || storeOrderingStatusSaving) return;

    const previousStatus = normalizeStoreOrderingStatus(currentStore?.customer_ordering_status);
    if (previousStatus === normalized) return;

    setStoreOrderingStatusSaving(true);
    setCurrentStore((current) => ({ ...current, customer_ordering_status: normalized }));
    try {
      const { data, error } = await supabase.rpc("set_store_customer_ordering_status", {
        p_store_id: sid,
        p_status: normalized,
      });
      if (error) throw error;

      const savedStatus = normalizeStoreOrderingStatus(data || normalized);
      setCurrentStore((current) => ({
        ...current,
        customer_ordering_status: savedStatus,
        customer_ordering_status_updated_at: new Date().toISOString(),
      }));
      showToast(
        "success",
        `Online Ordering ${savedStatus === "open" ? "Open" : savedStatus === "busy" ? "Busy" : "Closed"}`,
        savedStatus === "open"
          ? "Customers can place web orders for this branch."
          : savedStatus === "busy"
            ? "Customers will be asked to try again after 30 minutes."
            : "Customers will be told that the store is closed today."
      );
    } catch (error) {
      setCurrentStore((current) => ({ ...current, customer_ordering_status: previousStatus }));
      showToast("error", "Status Not Saved", error?.message || "Unable to update online ordering status.");
    } finally {
      setStoreOrderingStatusSaving(false);
    }
  }

  async function refundTicket(receipt) {
    if (!receipt?.receipt_number) return;
    const receiptTime = receipt.created_at || receipt.receipt_date;
    if (!receiptTime) {
      showToast("error", "Refund unavailable", "Cannot verify the receipt date. Please contact admin.");
      return;
    }
    const { data: closedDays, error: closedDayError } = await supabase.from("cashier_pos")
      .select("id").eq("store_id", receipt.store_id || storeId).eq("mode", "end_day")
      .gte("created_at", receiptTime).limit(1);
    if (closedDayError || closedDays?.length) {
      showToast("error", "Refund blocked", closedDayError ? "Unable to verify end-of-day status. Reconnect and try again." : "This receipt cannot be refunded because its end-of-day shift is closed.");
      return;
    }
    if (String(receipt.status || "").toLowerCase() === "refunded") {
      showToast("info", "Already Refunded", receipt.receipt_number);
      return;
    }
    if (receipt.source !== "web_order" && receipt.id) {
      const refundAmount = Number(receipt.net_sales || receipt.total_collected || receipt.total || 0);
      const { error: refundError } = await supabase
        .from("orders")
        .update({
          status: "refunded",
          refund_amount: refundAmount,
          refunded_at: new Date().toISOString(),
          refunded_by: currentUserId || null,
          refund_reason: "POS ticket refund",
        })
        .eq("id", receipt.id);
      if (refundError) {
        showToast("error", "Refund blocked", refundError.message);
        return;
      }
      try {
        const restoreResult = await restoreInventoryForOrder(supabase, receipt.id, currentUserId);
        if (restoreResult?.duplicate) {
          showToast("info", "Inventory Already Restored", receipt.receipt_number);
        } else {
          showToast("success", "Inventory Restored", `${restoreResult?.restored || 0} stock movement${Number(restoreResult?.restored || 0) === 1 ? "" : "s"} returned.`);
        }
      } catch (error) {
        showToast("warn", "Inventory Restore Skipped", error.message || "Receipt refund saved, but inventory restore needs review.");
      }
      const { error: itemsRefundError } = await supabase
        .from("order_items")
        .update({
          status: "refunded",
          refunded_at: new Date().toISOString(),
          refunded_by: currentUserId || null,
          refund_reason: "POS ticket refund",
        })
        .eq("order_id", receipt.id);
      if (itemsRefundError) {
        showToast("warn", "Item Refund Audit Skipped", itemsRefundError.message);
      }
      const pointsToReverse = Number(receipt.loyalty_points_awarded || calcLoyaltyPoints(refundAmount));
      const memberId = receipt.loyalty_member_id || receipt.customer_id || null;
      if (memberId && pointsToReverse > 0) {
        await reverseMemberLoyaltyPoints(memberId, pointsToReverse, refundAmount, receipt.id);
      }
      await markKdsTicketStatus(supabase, { sourceType: "pos", sourceId: receipt.id, status: "voided" });
    }
    const key = String(receipt.receipt_number);
    const next = { ...receiptRefunds, [key]: { ...(receiptRefunds[key] || {}), receipt: "Refunded" } };
    saveReceiptRefunds(next);
    setReceiptRows((prev) => prev.map((row) => row.receipt_number === key ? { ...row, status: "Refunded" } : row));
    setReceiptItemRows((prev) => prev.map((row) => row.receipt_number === key ? { ...row, status: "Refunded" } : row));
    showToast("success", "Ticket Refunded", receipt.receipt_number);
  }

  function normalizeOrderItemRowsForReceipt(rows, receipt) {
    const sourceItems = Array.isArray(receipt.items)
      ? receipt.items
      : Array.isArray(receipt.web_items)
        ? receipt.web_items
        : receiptSourceItems(receipt);
    const findSourceLine = (row, index) => {
      const indexed = sourceItems[index];
      const rowMenuId = row.menu_item_id || row.menuItemId || row.menu_item || null;
      const rowName = normalizeLabelLine(row.item || row.name || "").toLowerCase();

      if (indexed) {
        const indexedMenuId = indexed.menu_item_id || indexed.menuItemId || indexed.id || null;
        const indexedName = normalizeLabelLine(indexed.name || indexed.item || "").toLowerCase();
        if ((rowMenuId && indexedMenuId && String(rowMenuId) === String(indexedMenuId)) || (rowName && indexedName === rowName)) {
          return indexed;
        }
      }

      return sourceItems.find((line) => {
        const lineMenuId = line.menu_item_id || line.menuItemId || line.id || null;
        const lineName = normalizeLabelLine(line.name || line.item || "").toLowerCase();
        return (rowMenuId && lineMenuId && String(rowMenuId) === String(lineMenuId)) || (rowName && lineName === rowName);
      }) || null;
    };

    return reservationReceiptItems(receipt, rows || []).map((row, index) => {
      const sourceLine = findSourceLine(row, index);
      const quantity = Number(row.quantity || 1);
      const lineGross = Number(row.gross_sales ?? row.line_gross ?? row.net_sales ?? row.line_total ?? 0);
      const lineNet = Number(row.net_sales ?? row.line_total ?? lineGross);
      const itemDiscount = Number(row.discountAmount ?? row.discount_amount ?? Math.max(0, lineGross - lineNet));
      return {
        ...row,
        name: row.item || row.name || "Item",
        quantity,
        unitPrice: quantity > 0 ? lineGross / quantity : lineGross,
        price: quantity > 0 ? lineGross / quantity : lineGross,
        categoryId: row.categoryId || row.category_id || row.menu_category_id || sourceLine?.categoryId || sourceLine?.category_id || sourceLine?.menu_category_id || sourceLine?.category?.id || null,
        category_id: row.category_id || row.categoryId || row.menu_category_id || sourceLine?.category_id || sourceLine?.categoryId || sourceLine?.menu_category_id || null,
        category: row.category || row.categoryName || row.category_name || sourceLine?.category || sourceLine?.categoryName || sourceLine?.category_name || "",
        categoryName: row.categoryName || row.category_name || row.category || sourceLine?.categoryName || sourceLine?.category_name || sourceLine?.category || "",
        variantDetails: row.variantDetails || row.variant_details || sourceLine?.variantDetails || sourceLine?.variant_details || "",
        selectedOptions: row.selectedOptions || row.selected_options || sourceLine?.selectedOptions || sourceLine?.selected_options || [],
        selected_options: row.selected_options || row.selectedOptions || sourceLine?.selected_options || sourceLine?.selectedOptions || [],
        instructions: row.instructions || row.note || row.specialInstructions || row.special_instructions || sourceLine?.instructions || sourceLine?.note || sourceLine?.specialInstructions || sourceLine?.special_instructions || "",
        discountAmount: itemDiscount,
        discount_amount: itemDiscount,
      };
    });
  }

  function receiptItemsForReceipt(receipt) {
    if (!receipt?.receipt_number) return [];
    const rows = receiptItemRows.filter((row) => row.receipt_number === receipt.receipt_number);
    return rows.length ? reservationReceiptItems(receipt, rows) : normalizeReceiptSourceItems(receipt);
  }

  async function loadReceiptItemsForAction(receipt) {
    const inMemoryItems = receiptItemsForReceipt(receipt);
    if (inMemoryItems.length) return inMemoryItems;

    const orderId = receipt?.order_id || (receipt?.source === "web_order" ? null : receipt?.id);
    if (!orderId) return [];
    const { data, error } = await supabase
      .from("order_items")
      .select("*")
      .eq("order_id", orderId);
    if (error) throw error;
    return (data || []).map((item) => ({
      ...item,
      receipt_number: receipt.receipt_number,
      item: item.item || item.name || item.item_name || "Menu item",
      name: item.name || item.item || item.item_name || "Menu item",
      net_sales: Number(item.net_sales ?? item.line_total ?? 0),
      gross_sales: Number(item.gross_sales ?? item.line_total ?? 0),
      categoryId: item.categoryId || item.category_id || item.menu_category_id || null,
      category_id: item.category_id || item.categoryId || item.menu_category_id || null,
      category: item.category || item.categoryName || item.category_name || "",
      categoryName: item.categoryName || item.category_name || item.category || "",
      variantDetails: item.variantDetails || item.variant_details || item.variant_name || "",
      selectedOptions: item.selectedOptions || item.selected_options || item.options || item.modifiers || [],
      selected_options: item.selected_options || item.selectedOptions || item.options || item.modifiers || [],
      instructions: item.instructions || item.note || item.specialInstructions || item.special_instructions || "",
    }));
  }

  async function loadReceiptPrintCart(receipt) {
    const rows = await loadReceiptItemsForAction(receipt);
    let source = receipt;
    const orderId = receipt.order_id || (receipt.source === "web_order" ? null : receipt.id);
    if (orderId) {
      const { data, error } = await supabase.from("orders").select("items")
        .eq("id", orderId).eq("store_id", receipt.store_id || storeId).maybeSingle();
      if (!error && Array.isArray(data?.items)) source = { ...receipt, items: data.items };
    }
    return enrichOrderItemsForKds(normalizeOrderItemRowsForReceipt(rows, source));
  }

  async function reprintReceipt(receipt) {
    if (!receipt?.receipt_number || reprintingReceipt) return;
    let items = [];
    try {
      items = await loadReceiptItemsForAction(receipt);
    } catch (error) {
      showToast("error", "Reprint Failed", error?.message || "Unable to load receipt items.");
      return;
    }
    if (items.length === 0) {
      showToast("error", "Reprint Failed", "No receipt items were found for this receipt.");
      return;
    }

    const cartForReceipt = normalizeOrderItemRowsForReceipt(items, receipt);
    const gross = Number(receipt.gross_sales || 0);
    const discount = Number(receipt.discounts || 0);
    const total = Number(receipt.net_sales || receipt.total_collected || receipt.total || 0);

    const receiptCopy = buildReceiptText({
      receiptSettings,
      order: {
        ...receipt,
        id: receipt.receipt_number,
        store_id: receipt.store_id || receipt.branch_id || storeId,
      },
      cart: cartForReceipt,
      diningOptionName: receipt.dining_option || receipt.order_type || receipt.description || "Receipt",
      payment: receipt.payment_type || receipt.payment_method || "Other",
      subtotal: gross || cartForReceipt.reduce((sum, item) => sum + Number(item.unitPrice || 0) * Number(item.quantity || 0), 0),
      discount,
      total,
      printedAt: receiptDisplayTimestamp(receipt) || new Date(),      
      store: currentStore,
      cashierName,
      customer: receipt.customer || (receipt.customer_name ? { name: receipt.customer_name, code: receipt.customer_code } : null),
    });

    setReprintingReceipt(true);
    try {
      setReceiptText(receiptCopy);
      setReceiptOpen(true);
      await printByRoleWhenReady("receipt", receiptCopy);
      showToast("success", "Receipt Reprinted", receipt.receipt_number);
    } catch (error) {
      showToast("error", "Reprint Failed", error?.message || "Unable to reprint receipt.");
    } finally {
      setReprintingReceipt(false);
    }
  }

  async function reprintSavedTicket(ticket, kind) {
    if (!ticket?.id || savedTicketPrintBusy.current) return;
    savedTicketPrintBusy.current = true;
    setReprintingSavedTicket(kind);
    try {
      assertTicketInCurrentStore(ticket, "reprint it");
      const { data: fresh, error } = await supabase.from("open_tickets")
        .select("id, store_id, ticket_name, order_type, customer_id, items, total_amount, created_at")
        .eq("id", ticket.id).eq("store_id", storeId).maybeSingle();
      if (error) throw error;
      if (!fresh) throw new Error("This saved ticket is no longer available. Refresh Saved Tickets.");
      const lineItems = await fetchOpenTicketLineItems([fresh.id], storeId);
      const printCart = enrichOrderItemsForKds((lineItems.get(String(fresh.id)) || fresh.items || [])
        .filter(line => !isVoidedLine(line) && Number(line.quantity || line.qty || 0) > 0));
      if (!printCart.length) throw new Error("This ticket has no active items to print.");
      const dining = bookingDisplayLabel(fresh.order_type || fresh.ticket_name, confirmedBookings, fresh);
      const customer = customers.find(row => row.id === fresh.customer_id)?.name || "Walk-in";
      if (kind === "slip") {
        const count = await autoPrintOrderSlip({ orderId: fresh.id, slipCart: printCart,
          slipDining: dining, slipCustomer: customer, slipBookingName: "", slipTotal: Number(fresh.total_amount || 0),
          printedAt: new Date(), titleSuffix: " REPRINT", throwOnError: true });
        if (!count) throw new Error("No order slips are enabled for these items.");
        showToast("success", "Order Slip Reprinted", `${count} order slip(s) sent to the printer.`);
      } else {
        const groups = await loadBarPrinterCategories(storeId);
        const bar = groups.find(group => group.key === "bar");
        if (!bar?.categoryIds?.length && !bar?.categoryNames?.length) throw new Error("Bar printer categories are not configured for this branch.");
        const labels = buildCupLabels({ orderId: fresh.id, cart: printCart, diningOptionName: dining,
          printedAt: fresh.created_at || new Date(),
          storeName: currentStore?.store_name || currentStore?.name || "Juja Brew & Bites",
          barCategoryIds: bar.categoryIds, barCategoryNames: bar.categoryNames });
        if (!labels.length) {
          showToast("info", "No Cup Labels", "This ticket has no items assigned to the Bar printer group.");
          return;
        }
        for (const label of labels) await printByRoleWhenReady("cup_label", label);
        showToast("success", "Cup Labels Reprinted", `${labels.length} labels sent to the cup label printer.`);
      }
    } catch (error) {
      showToast("error", "Saved Ticket Reprint Failed", error?.message || "Unable to reprint this saved ticket.");
    } finally {
      savedTicketPrintBusy.current = false;
      setReprintingSavedTicket(null);
    }
  }

  async function reprintOrderSlipForReceipt(receipt) {
    if (!receipt?.receipt_number || reprintingOrderSlip) return;
    setReprintingOrderSlip(true);
    try {
      const items = await loadReceiptItemsForAction(receipt);
      if (items.length === 0) {
        showToast("error", "Order Slip Reprint Failed", "No receipt items were found for this receipt.");
        return;
      }

      const slipCart = (await loadReceiptPrintCart(receipt)).map((row) => ({
        ...row,
        name: row.item || row.name || "Item",
        quantity: Math.max(1, Number(row.quantity || row.qty || 1)),
        categoryId: row.categoryId || row.category_id || row.menu_category_id || row.category?.id || null,
        category_id: row.category_id || row.categoryId || row.menu_category_id || null,
        category: row.category || row.categoryName || row.category_name || "",
        categoryName: row.categoryName || row.category_name || row.category || "",
        variantDetails: row.variantDetails || row.variant_details || row.variant_name || "",
        selectedOptions: row.selectedOptions || row.selected_options || row.options || row.modifiers || [],
        instructions: row.instructions || row.note || row.specialInstructions || row.special_instructions || "",
      }));

      const printCount = await autoPrintOrderSlip({
        orderId: receipt.receipt_number,
        slipCart,
        slipDining: receipt.dining_option || receipt.order_type || receipt.description || "Receipt",
        slipBookingName: receipt.source_metadata?.reservation_booking_name || receipt.customer_name || "",
        slipCustomer: receipt.customer_name || receipt.customer?.name || "Walk-in",
        slipTotal: Number(receipt.net_sales || receipt.total_collected || receipt.total || 0),
        printedAt: new Date(),
        titleSuffix: " REPRINT",
        throwOnError: true,
      });
      showToast("success", "Order Slip Reprinted", `${printCount} order slip${printCount === 1 ? "" : "s"} sent to the receipt printer.`);
    } catch (error) {
      showToast("error", "Order Slip Reprint Failed", error?.message || "Unable to reprint the order slip.");
    } finally {
      setReprintingOrderSlip(false);
    }
  }

  async function reprintCupLabelsForReceipt(receipt) {
    if (!receipt?.receipt_number || reprintingCupLabel) return;
    setReprintingCupLabel(true);
    try {
      const [labelCart, groups] = await Promise.all([loadReceiptPrintCart(receipt), loadBarPrinterCategories(storeId)]);
      const bar = groups.find(group => group.key === "bar");
      if (!bar?.categoryIds?.length && !bar?.categoryNames?.length) throw new Error("Bar printer categories are not configured for this branch.");
      const labels = buildCupLabels({ orderId: receipt.receipt_number, cart: labelCart,
        diningOptionName: receipt.dining_option || receipt.order_type || receipt.description || "Receipt",
        printedAt: receiptDisplayTimestamp(receipt) || receipt.created_at || new Date(),
        storeName: receipt.store_name || receipt.branch_name || currentStore?.store_name || currentStore?.name || "Juja Brew & Bites",
        barCategoryIds: bar.categoryIds, barCategoryNames: bar.categoryNames });
      if (!labels.length) {
        showToast("info", "No Cup Labels", "This receipt has no items assigned to the Bar printer group.");
        return;
      }
      for (const label of labels) await printByRoleWhenReady("cup_label", label);
      showToast("success", "Cup Labels Reprinted", `${labels.length} labels sent to the cup label printer.`);
    } catch (error) {
      showToast("error", "Cup Label Reprint Failed", error?.message || "Unable to reprint cup labels.");
    } finally { setReprintingCupLabel(false); }
  }

  const [availabilityBusy, setAvailabilityBusy] = useState(false);

  async function toggleMenuItemAvailability(item) {
    if (availabilityBusy || menuAvailabilitySaving.current) return;
    menuAvailabilitySaving.current = true;
    catalogAvailabilityRevision.current += 1;
    setAvailabilityBusy(true);
    try {
      const sid = assignedAvailabilityStoreId;
      if (!sid) return showToast("error", "Assigned Branch Required", "Ask an administrator to assign this POS account to this branch.");
      const nextAvailable = item.item_stock_is_available === false;
      const saved = await saveBranchMenuStock(supabase, sid, item.id, nextAvailable);
      await serializeCatalogCache(async () => {
        const snapshot = (await getLocalSnapshot("pos_catalog", { storeId: sid }))?.data;
        if (!snapshot) return;
        const updated = updateCatalogBranchStock(snapshot, saved);
        setItems(current => withBranchMenuAvailability(current, sid, updated.categories || [],
          updated.itemStoreAvailability || [], updated.categoryStoreAvailability || [], updated.itemStoreStock));
        await setLocalSnapshot("pos_catalog", updated, { storeId: sid });
      }).catch(error => console.warn("Unable to update the POS branch availability cache:", error));
      menuAvailabilitySaving.current = false;
      await catalogSyncsRef.current.get(sid);
      await fetchData(sid, { showLoading: false });
      showToast("success", "Item Availability Saved", `${item.name} was updated for this branch.`);
    } catch (error) { showToast("error", "Availability update failed", error.message); }
    finally { menuAvailabilitySaving.current = false; setAvailabilityBusy(false); }
  }

  async function toggleOptionSelectionAvailability(groupName, optionName) {
    if (availabilityBusy || menuAvailabilitySaving.current) return;
    menuAvailabilitySaving.current = true;
    catalogAvailabilityRevision.current += 1;
    setAvailabilityBusy(true);
    try {
    const row = optionSelectionGroups.flatMap((group) => group.options).find((option) => option.groupName === groupName && option.optionName === optionName);
    const nextAvailable = !row?.enabled;
    const sid = assignedAvailabilityStoreId;
    if (!sid) return showToast("error", "Assigned Branch Required", "Ask an administrator to assign this POS account to this branch.");
    const { data: savedAvailability, error } = await supabase.from("option_selection_store_availability").upsert({
      store_id: String(sid), group_key: optionGroupKey(groupName), option_key: optionSelectionKey(optionName),
      group_name: groupName, option_name: optionName, is_available: nextAvailable,
    }, { onConflict: "store_id,group_key,option_key" }).select("store_id,group_key,group_name,option_key,option_name,is_available,updated_at").single();
    if (error) throw error;
    if (String(savedAvailability?.store_id) !== String(sid) || savedAvailability.is_available !== nextAvailable) {
      throw new Error("Option availability was not saved. Refresh and try again.");
    }
    setItems(current => updateCatalogOptionAvailability({ items: current }, savedAvailability, optionGroupKey, optionSelectionKey).items);
    await serializeCatalogCache(async () => {
      const snapshot = (await getLocalSnapshot("pos_catalog", { storeId: sid }))?.data;
      if (snapshot) await setLocalSnapshot("pos_catalog", updateCatalogOptionAvailability(snapshot, savedAvailability, optionGroupKey, optionSelectionKey), { storeId: sid });
    });
    menuAvailabilitySaving.current = false;
    await catalogSyncsRef.current.get(sid);
    await fetchData(sid, { forceRefresh: true, showLoading: false });
    showToast("success", "Option Updated", `${optionName} is now ${nextAvailable ? "available" : "unavailable"}.`);
    } catch (error) { showToast("error", "Availability update failed", error.message); }
    finally { menuAvailabilitySaving.current = false; setAvailabilityBusy(false); }
  }

  function updatePrinterRole(role, enabled) {
    setPrinterForm((prev) => {
      return {
        ...prev,
        [role]: {
          ...(prev?.[role] || createPrinterProfile(role)),
          enabled,
        },
      };
    });
  }

  function updatePrinterProfile(role, patch) {
    setPrinterForm((prev) => ({
      ...prev,
      [role]: {
        ...(prev?.[role] || createPrinterProfile(role)),
        ...patch,
      },
    }));
  }

  function printerUuidDefaultsForModel(role, model) {
    const marker = String(model || "").toLowerCase();
    if (role === "cup_label" && (marker.includes("niimbot") || marker.includes("b1"))) {
      return { service_uuid: NIIMBOT_BLE_SERVICE_UUID, characteristic_uuid: NIIMBOT_BLE_CHARACTERISTIC_UUID };
    }
    if (role === "cup_label" && (marker.includes("clabel") || marker.includes("ct221b") || marker.includes("ct-221b"))) {
      return { service_uuid: CLABEL_CT221B_SERVICE_UUID, characteristic_uuid: CLABEL_CT221B_CHARACTERISTIC_UUID };
    }
    return {
      service_uuid: DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID,
      characteristic_uuid: DEFAULT_BLUETOOTH_PRINTER_CHARACTERISTIC_UUID,
    };
  }

  function updatePrinterModel(role, model) {
    const defaults = printerUuidDefaultsForModel(role, model);
    const isCupLabel = role === "cup_label";
    setPrinterForm((prev) => {
      const current = prev?.[role] || createPrinterProfile(role);
      const defaultCupNames = new Set(["NIIMBOT B1 Pro", "Cup Labels Printer", "Cup Labels", ""]);
      return {
        ...prev,
        [role]: {
          ...current,
          model,
          ...(isCupLabel ? { label_size: getCupLabelSize(current, /clabel|ct221b/i.test(model) ? "ct221b" : "niimbot").key } : {}),
          ...defaults,
          name: isCupLabel && defaultCupNames.has(String(current.name || "").trim()) ? model.replace(" label printer", "") : current.name,
        },
      };
    });
  }

  function resetPrinterProfile(role) {
    setPrinterForm((prev) => ({
      ...prev,
      [role]: createPrinterProfile(role),
    }));
    showToast("info", "Printer Defaults Restored", `${PRINTER_ROLE_LABELS[role]} settings were reset. Save All to apply.`);
  }

  function buildPrinterConfigFromForm(role) {
    const form = printerForm?.[role] || createPrinterProfile(role);
    const modelDefaults = printerUuidDefaultsForModel(role, form.model);
    const modelMarker = String(form.model || "").toLowerCase();
    const isClabelCt221b = role === "cup_label" && (modelMarker.includes("clabel") || modelMarker.includes("ct221b"));
    const savedServiceUuid = normalizeBluetoothUuid(form.service_uuid);
    const savedCharacteristicUuid = normalizeBluetoothUuid(form.characteristic_uuid);
    const hasStaleNiimbotPair =
      savedServiceUuid === NIIMBOT_BLE_SERVICE_UUID &&
      savedCharacteristicUuid === NIIMBOT_BLE_CHARACTERISTIC_UUID;
    const serviceUuid = normalizeBluetoothUuid(
      isClabelCt221b && hasStaleNiimbotPair ? modelDefaults.service_uuid : form.service_uuid,
      modelDefaults.service_uuid || DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID
    );
    const characteristicUuid = normalizeBluetoothUuid(
      isClabelCt221b && hasStaleNiimbotPair ? modelDefaults.characteristic_uuid : form.characteristic_uuid,
      modelDefaults.characteristic_uuid || DEFAULT_BLUETOOTH_PRINTER_CHARACTERISTIC_UUID
    );
    return {
      role,
      transport: "ble",
      ble_device_name: form.name?.trim() || `${PRINTER_ROLE_LABELS[role]} Printer`,
      paper_width_mm: role === "cup_label" ? 50 : Number(form.paper_width_mm || PRINTER_ROLE_DEFAULT_WIDTH[role] || THERMAL_PAPER_WIDTH_MM),
      ble_service_uuid: serviceUuid,
      ble_characteristic_uuid: characteristicUuid,
      ble_device_id: form.device_id || null,
      is_active: true,
      ...(role === "cup_label" ? { label_size: getCupLabelSize(form, isClabelCt221b ? "ct221b" : "niimbot").key } : {}),
    };
  }

  async function savePrinterSettings() {
    if (!storeId) return showToast("error", "Store Missing", "Store profile is not loaded.");
    const selectedRoles = Object.entries(printerForm || {})
      .filter(([, form]) => form?.enabled)
      .map(([role]) => role);
    if (selectedRoles.length === 0) return showToast("error", "Printer Group Required", "Turn on at least one printer group.");

    for (const role of Object.keys(PRINTER_ROLE_LABELS)) {
      const existing = printerConfig?.[role];
      if (selectedRoles.includes(role)) {
        const form = printerForm?.[role] || createPrinterProfile(role);
        if (!form.name?.trim()) return showToast("error", "Printer Name Required", `Enter a name for ${PRINTER_ROLE_LABELS[role]}.`);
        const { label_size, ...databaseConfig } = buildPrinterConfigFromForm(role);
        const payload = {
          store_id: storeId,
          ...databaseConfig,
        };
        try {
          const saved = await savePosPrinterProfile(supabase, payload);
          setPrinterConfig(previous => ({ ...previous, [role]: saved }));
        } catch (error) {
          return showToast("error", "Printer Save Failed", error.message);
        }
      } else if (existing?.id) {
        const { error } = await supabase.from("pos_printers").update({ is_active: false }).eq("id", existing.id);
        if (error) return showToast("error", "Printer Save Failed", error.message);
      }
    }

    const receiptPayload = {
      store_id: storeId,
      ...(receiptSettings || {}),
      auto_print: !!receiptSettings?.auto_print,
      updated_at: new Date().toISOString(),
    };
    delete receiptPayload.print_kitchen_order_slips;
    const { error: receiptError } = await supabase
      .from("pos_receipt_settings")
      .upsert(receiptPayload, { onConflict: "store_id" });
    if (receiptError) return showToast("error", "Printer Save Failed", receiptError.message);

    const cupForm = printerForm?.cup_label;
    if (cupForm?.enabled) {
      const previousMedia = (await getLocalSnapshot("pos_printer_media", { storeId }))?.data || {};
      await setLocalSnapshot("pos_printer_media", { ...previousMedia, [printerMediaKey(cupForm)]: {
        label_size: getCupLabelSize(cupForm, /clabel|ct221b/i.test(cupForm.model) ? "ct221b" : "niimbot").key,
        model: cupForm.model,
      } }, { storeId });
    }
    await loadPrinters(storeId);
    showToast("success", "Printers Saved", "Receipt, order slip, and cup label printers were updated.");
  }

  async function updateKitchenOrderSlipSetting(enabled) {
    if (!storeId) return;
    const { error } = await supabase.from("pos_receipt_settings").upsert({ store_id: storeId,
      print_kitchen_order_slips: enabled, updated_at: new Date().toISOString() }, { onConflict: "store_id" });
    if (error) { showToast("error", "Order Slip Setting Not Saved", error.message); return; }
    setReceiptSettings(previous => ({ ...previous, print_kitchen_order_slips: enabled }));
    showToast("success", "Order Slip Setting Saved", enabled ? "Kitchen slips enabled." : "Only bar and eligible customer copies will print.");
  }

  async function updateAutoPrintSetting(enabled) {
    const nextSettings = { ...(receiptSettings || {}), store_id: storeId, auto_print: enabled };
    setReceiptSettings(nextSettings);
    if (!storeId) return;
    const { error } = await supabase
      .from("pos_receipt_settings")
      .upsert({ store_id: storeId, auto_print: enabled, updated_at: new Date().toISOString() }, { onConflict: "store_id" });
    if (error) showToast("error", "Auto Print Save Failed", error.message);
  }

  async function printPrinterTest(role = "receipt") {
    const form = printerForm?.[role] || createPrinterProfile(role);
    const sample = role === "cup_label"
      ? [
          "Juja Brew & Bites - Pasong Tamo",
          "TABLE 1",
          "Cheesecake Nutella MT",
          "Iced (R)",
          "75%",
          "Coffee Jelly",
          "PTM-2349128|29-JUN | 12:30 PM",
        ].join("\n")
      : [
          centerReceiptText("JUJA BREW & BITES"),
          receiptLine(),
          centerReceiptText(`${PRINTER_ROLE_LABELS[role]} TEST`),
          `Paper width: ${Number(form.paper_width_mm || PRINTER_ROLE_DEFAULT_WIDTH[role] || THERMAL_PAPER_WIDTH_MM)} mm`,
          `Interface: ${form.interface || "Bluetooth"}`,
          `Printer: ${form.name || "Bluetooth Printer"}`,
          receiptLine(),
          "Bluetooth print ready.",
        ].join("\n");

    try {
      await printByRole(role, sample, { ...printerConfig, [role]: { ...buildPrinterConfigFromForm(role), model: form.model, name: form.name } }, { fallbackToBrowser: false });
      showToast("success", "Print Test Sent", `Check the ${role === "cup_label" ? form.model || "cup label printer" : "printer"} output.`);
    } catch (error) {
      showToast("error", "Print Test Failed", error?.message || "Unable to print the test receipt.");
    }
  }

  async function reconnectPrinter(role = "receipt") {
    const cfg = buildPrinterConfigFromForm(role);
    try {
      const form = printerForm?.[role] || createPrinterProfile(role);
      if (isNativeBluetoothApp() && isClabelCt221bCupLabelConfig(role, { ...cfg, model: form.model, name: form.name })) {
        const device = await connectNativeClassicCt221b(cfg);
        updatePrinterProfile(role, {
          enabled: true,
          device_id: device.deviceId || cfg.ble_device_id || "",
          name: device.name || cfg.ble_device_name || cfg.name || CLABEL_CT221B_MODEL_NAME,
        });
        showToast("success", "Printer Reconnected", `${device.name || "CT221B"} is connected through Android Bluetooth.`);
        return;
      }
      const characteristic = await bleConnect(cfg);
      const device = characteristic?.service?.device;
      if (device) {
        cacheBluetoothPrinterDevice(device, cfg);
        updatePrinterProfile(role, {
          enabled: true,
          device_id: device.id || cfg.ble_device_id || "",
          name: device.name || cfg.ble_device_name || cfg.name || `${PRINTER_ROLE_LABELS[role]} Printer`,
        });
      }
      showToast("success", "Printer Reconnected", `${PRINTER_ROLE_LABELS[role]} permission is still available for this browser.`);
    } catch (error) {
      showToast("warn", "Reconnect Needs Permission", error?.message || "Use Search to grant printer permission again.");
      setPrinterPermissionRole(role);
    }
  }

  async function deletePrinterSettings(role) {
    if (!storeId) return;
    const ok = confirm(`Delete the ${PRINTER_ROLE_LABELS[role] || "selected"} printer from POS settings?`);
    if (!ok) return;
    const id = printerConfig?.[role]?.id;
    if (!id) {
      updatePrinterProfile(role, createPrinterProfile(role));
      showToast("info", "No Printer Saved", "There is no saved printer to delete.");
      return;
    }
    const { error } = await supabase.from("pos_printers").update({ is_active: false }).eq("id", id);
    if (error) return showToast("error", "Delete Failed", error.message);
    setPrinterConfig((prev) => ({ ...prev, [role]: null }));
    updatePrinterProfile(role, createPrinterProfile(role));
    showToast("success", "Printer Deleted", "Printer was removed from active POS settings.");
  }

  function selectBluetoothPrinterDevice(role) {
    setPrinterPermissionRole(role);
  }

  async function requestBluetoothPrinterDevice(role) {
    const form = printerForm?.[role] || createPrinterProfile(role);
    const serviceUuid = normalizeBluetoothUuid(form.service_uuid, DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID);
    const characteristicUuid = normalizeBluetoothUuid(
      form.characteristic_uuid,
      DEFAULT_BLUETOOTH_PRINTER_CHARACTERISTIC_UUID
    );

    try {
      if (isNativeBluetoothApp()) {
        if (isClabelCt221bCupLabelConfig(role, form)) {
          const device = await connectNativeClassicCt221b({
            ...form,
            ble_device_id: form.device_id || "",
            ble_device_name: form.name || "",
          });
          updatePrinterProfile(role, {
            enabled: true,
            name: device.name || CLABEL_CT221B_MODEL_NAME,
            service_uuid: CLABEL_CT221B_SERVICE_UUID,
            characteristic_uuid: CLABEL_CT221B_CHARACTERISTIC_UUID,
            device_id: device.deviceId || "",
          });
          showToast(
            "success",
            "Bluetooth Printer Selected",
            `${device.name || "CT221B"} is connected through Android Classic Bluetooth.`
          );
          setPrinterPermissionRole(null);
          return true;
        }
        const device = await requestNativeBluetoothPrinterDevice({
          ...form,
          ble_service_uuid: serviceUuid,
          ble_characteristic_uuid: characteristicUuid,
        });
        const target = await resolveNativeBleWriteTarget(device.deviceId, {
          ...form,
          ble_service_uuid: serviceUuid,
          ble_characteristic_uuid: characteristicUuid,
        });
        updatePrinterProfile(role, {
          enabled: true,
          name: device.name || form.name?.trim() || `${PRINTER_ROLE_LABELS[role]} Printer`,
          service_uuid: target.serviceUuid,
          characteristic_uuid: target.characteristicUuid,
          device_id: device.deviceId || "",
        });
        showToast("success", "Bluetooth Printer Selected", "The printer was selected through the Android Bluetooth picker.");
        setPrinterPermissionRole(null);
        return true;
      }

      if (typeof navigator === "undefined" || !navigator.bluetooth) {
        showToast(
          "error",
          "Bluetooth Not Supported",
          "Use Chrome or Edge on a Bluetooth-capable device over HTTPS or localhost."
        );
        setPrinterPermissionRole(null);
        return false;
      }

      const device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: uniqueBluetoothUuids(serviceUuid, BLE_PRINTER_SERVICE_UUID_CANDIDATES),
      });

      let connectionVerified = false;
      let resolvedServiceUuid = serviceUuid;
      let resolvedCharacteristicUuid = characteristicUuid;
      try {
        const server = await device.gatt?.connect();
        const resolved = await resolveWebBluetoothWriteCharacteristic(server, serviceUuid, characteristicUuid);
        resolvedServiceUuid = resolved.serviceUuid;
        resolvedCharacteristicUuid = resolved.characteristicUuid;
        cacheBluetoothPrinterCharacteristic({
          ...form,
          ble_device_id: device.id,
          ble_device_name: device.name || form.name,
          ble_service_uuid: resolvedServiceUuid,
          ble_characteristic_uuid: resolvedCharacteristicUuid,
        }, resolved.characteristic);
        connectionVerified = true;
      } catch (err) {
        console.warn("Bluetooth printer validation skipped or failed", err);
      }

      updatePrinterProfile(role, {
        enabled: true,
        name: device.name || form.name?.trim() || `${PRINTER_ROLE_LABELS[role]} Printer`,
        service_uuid: resolvedServiceUuid,
        characteristic_uuid: resolvedCharacteristicUuid,
        device_id: device.id || "",
      });
      cacheBluetoothPrinterDevice(device, {
        ble_device_id: device.id,
        ble_device_name: device.name || form.name,
        name: form.name,
      });
      showToast(
        connectionVerified ? "success" : "info",
        connectionVerified ? "Bluetooth Printer Selected" : "Bluetooth Device Selected",
        connectionVerified
          ? "The printer was found and the Bluetooth settings were filled in."
          : "The device was selected. Save it, then test printing from this browser."
      );
      setPrinterPermissionRole(null);
      return true;
    } catch (err) {
      if (err?.name === "NotFoundError") {
        showToast("info", "Bluetooth Selection Cancelled", "No printer was selected.");
        setPrinterPermissionRole(null);
        return false;
      }
      showToast("error", "Bluetooth Selection Failed", err?.message || "Unable to open Bluetooth device picker.");
      setPrinterPermissionRole(null);
      return false;
    }
  }

  async function handlePrinterPermissionAllow() {
    const role = printerPermissionRole;
    const pending = pendingPrinterReconnectRef.current;
    const ok = await requestBluetoothPrinterDevice(role);
    if (pending && pending.role === role) {
      pendingPrinterReconnectRef.current = null;
      if (ok) pending.resolve(true);
      else pending.reject(new Error(`${PRINTER_ROLE_LABELS[role] || "Printer"} was not reconnected.`));
    }
  }

  function handlePrinterPermissionCancel() {
    const pending = pendingPrinterReconnectRef.current;
    pendingPrinterReconnectRef.current = null;
    setPrinterPermissionRole(null);
    if (pending) {
      pending.reject(new Error(`${PRINTER_ROLE_LABELS[pending.role] || "Printer"} reconnect was cancelled.`));
    }
  }

  function openShiftCashModal(mode) {
    setShiftCashMode(mode);
    setShiftDenominations({});
    setShiftCashOpen(true);
  }

  function updateShiftDenomination(denom, value) {
    const clean = String(value || "").replace(/[^\d]/g, "");
    setShiftDenominations((prev) => ({ ...prev, [denom]: clean }));
  }

  async function saveShiftCash(totalCash) {
    if (shiftCashSavingRef.current) return;
    shiftCashSavingRef.current = true;
    try {
    if (!currentUserId) {
      showToast("error", "Shift Failed", "Cashier account is still loading. Please try again.");
      return;
    }

    let verifiedGcCash = gcCashCollected;
    if (shiftCashMode !== "open") {
      try { verifiedGcCash = await fetchGcCashCollected(); }
      catch { showToast("error", "Connect before closing", "Unable to verify e-GC cash collections. Reconnect and retry closing the shift."); return; }
    }
    let verifiedReservationRows = reservationCollections;
    if (shiftCashMode !== "open") {
      try { verifiedReservationRows = await fetchReservationCollections(); }
      catch { showToast("error", "Connect before closing", "Unable to verify reservation fee collections."); return; }
    }
    const verifiedReservation = reservationCollectionSummary(verifiedReservationRows);
    const verifiedExtra = reservationCollectionSummary(verifiedReservationRows.filter(row => !row.collection_order_id));
    const isEndDay = shiftCashMode === "end_day";
    const capturedShiftSummary = {
      ...shiftSummary,
      gcCashCollected: verifiedGcCash,
      expectedCash: shiftSummary.expectedCash - gcCashCollected + verifiedGcCash - reservationExtra.cash + verifiedExtra.cash,
      cashPayments: shiftSummary.cashPayments - reservationExtra.cash + verifiedExtra.cash,
      reservationFeeCollected: verifiedReservation.total,
      reservationQrphCollected: verifiedReservation.payments.QRPH,
      reservationCashCollected: verifiedReservation.cash,
      reservationCollectionPayments: verifiedExtra.payments,
      reservationCashAdjustment: verifiedExtra.cash,
      reservationCollections: verifiedReservationRows,
      payments: { ...shiftSummary.payments, ...Object.fromEntries(["Cash", "Card", "QRPH"].map(method => [method,
        Number(shiftSummary.payments[method] || 0) - reservationExtra.payments[method] + verifiedExtra.payments[method]])) },
      startingCash: Number(startingCash || 0),
      shiftStartedAt: activeShiftStartMs ? new Date(activeShiftStartMs).toISOString() : null,
    };
    const record = {
      id: `${shiftCashMode}-${Date.now()}`,
      store_id: storeId,
      cashier_id: isEndDay ? null : currentUserId,
      mode: shiftCashMode,
      cashier_name: cashierName || "Operator",
      cash_total: Number(totalCash || 0),
      denominations: shiftDenominations,
      sales_summary: capturedShiftSummary,
      created_at: new Date().toISOString(),
    };

    const nextRecords = [record, ...shiftRecords].slice(0, 20);
    setShiftRecords(nextRecords);
    if (typeof window !== "undefined") {
      localStorage.setItem(shiftStorageKey(storeId, currentUserId, "records"), JSON.stringify(nextRecords));
      if (shiftCashMode === "open") {
        localStorage.setItem(shiftStorageKey(storeId, currentUserId, "starting_cash"), String(totalCash || 0));
      } else {
        localStorage.removeItem(shiftStorageKey(storeId, currentUserId, "starting_cash"));
      }
    }
    if (shiftCashMode === "open") {
      setStartingCash(String(totalCash || 0));
      setShiftStatus("open");
    } else {
      setStartingCash("");
      setShiftStatus("closed");
      setManagementOpen(false);
      setPosMenuOpen(false);
      setTicketDrawerOpen(false);
    }
    setShiftCashOpen(false);

    const { error } = await supabase.from("cashier_pos").insert([record]);
    if (error) {
      showToast("info", shiftCashMode === "open" ? "Shift Opened Locally" : isEndDay ? "End Day Saved Locally" : "Shift Closed Locally", "Create or alter cashier_pos in Supabase to store shift records online.");
    } else {
      showToast("success", shiftCashMode === "open" ? "Shift Opened" : isEndDay ? "End Day Closed" : "Shift Closed", isEndDay ? "All POS accounts for this store will show closed after refresh." : "Shift record saved.");
      if (shiftCashMode !== "open") {
        const { data: sessionData } = await supabase.auth.getSession();
        fetch("/api/archive/shift", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(sessionData?.session?.access_token ? { authorization: `Bearer ${sessionData.session.access_token}` } : {}),
          },
          body: JSON.stringify({ shiftId: record.id }),
        }).then(async (response) => {
          if (!response.ok) {
            const payload = await response.json().catch(() => ({}));
            console.warn("Shift archive queued for retry:", payload?.error || response.status);
          }
        }).catch((archiveError) => console.warn("Shift archive queued for retry:", archiveError));
      }
    }

    if (shiftCashMode !== "open") {
      const reportText = buildEndDayReportText({
        store: currentStore,
        cashierName,
        startingCash,
        actualCash: totalCash,
        denominations: shiftDenominations,
        summary: capturedShiftSummary,
        printedAt: record.created_at,
        title: isEndDay ? "END DAY SALES REPORT" : "CLOSE SHIFT REPORT",
      });
      try {
        await printByRoleWhenReady("receipt", reportText);
      } catch (printError) {
        showToast("warn", isEndDay ? "End Day Report Not Printed" : "Close Shift Report Not Printed", printError?.message || "Select and save the receipt printer in POS Settings.");
      }
    }
    } finally {
      shiftCashSavingRef.current = false;
    }
  }

  async function printCashBreakdown(totalCash, options = {}) {
    const reportText = buildCashBreakdownReportText({
      store: currentStore,
      cashierName,
      denominations: shiftDenominations,
      expectedCash: options.expectedCash,
      printedAt: new Date(),
    });
    setReceiptText(reportText);
    setReceiptOpen(true);
    try {
      await printByRoleWhenReady("receipt", reportText);
      showToast("success", "Cash Breakdown Printed", `${peso2(totalCash)} sent to the receipt printer.`);
    } catch (printError) {
      showToast("warn", "Cash Breakdown Not Printed", printError?.message || "Select and save the receipt printer in POS Settings.");
    }
  }

  async function printXReading() {
    if (xReadingBusyRef.current) return;
    if (shiftStatus !== "open" || !activeShiftRecord?.id || !storeId) {
      showToast("error", "Open Shift Required", "Open a shift before printing an X-reading.");
      return;
    }
    const request = { storeId, shiftId: activeShiftRecord.id };
    xReadingBusyRef.current = true;
    setXReadingBusy(true);
    try {
      await Promise.all([fetchReceiptLogs({ force: true, strict: true }), fetchGcCashCollected(), fetchReservationCollections()]);
      // Print after the refreshed receipts/collections have rendered into shiftSummary.
      setXReadingRequest(request);
    } catch (error) {
      xReadingBusyRef.current = false;
      setXReadingBusy(false);
      showToast("error", "X-Reading Unavailable", error.message || "Connect to refresh shift totals, then try again.");
    }
  }

  async function reprintCloseShiftReport(record = selectedShiftReportRecord) {
    if (!record) {
      showToast("error", "No Shift Selected", "Select a closed shift report to reprint.");
      return;
    }

    const mode = getShiftRecordMode(record);
    const summary = parseShiftJsonValue(record.sales_summary, {});
    const denominations = parseShiftJsonValue(record.denominations, {});
    const closeTime = coerceReceiptTimestamp(record.created_at);
    const closeTimeMs = Number.isNaN(closeTime.getTime()) ? Date.now() : closeTime.getTime();
    const matchingOpen = (shiftRecords || [])
      .filter((row) => {
        if (!getShiftRecordMode(row).includes("open")) return false;
        if (String(row.store_id || "") !== String(record.store_id || "")) return false;
        if (record.cashier_id && row.cashier_id && String(row.cashier_id) !== String(record.cashier_id)) return false;
        const rowTime = coerceReceiptTimestamp(row.created_at);
        return !Number.isNaN(rowTime.getTime()) && rowTime.getTime() <= closeTimeMs;
      })
      .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())[0];

    const reportText = buildEndDayReportText({
      store: currentStore,
      cashierName: record.cashier_name || cashierName,
      startingCash: summary.startingCash ?? matchingOpen?.cash_total ?? matchingOpen?.starting_cash ?? startingCash ?? 0,
      actualCash: record.cash_total ?? summary.actualCash ?? 0,
      denominations,
      summary,
      printedAt: new Date(),
      shiftDateFallback: matchingOpen?.created_at || record.created_at,
      title: mode.includes("end_day") ? "END DAY SALES REPORT" : "CLOSE SHIFT REPORT",
    });

    setReceiptText(reportText);
    setReceiptOpen(true);
    try {
      await printByRoleWhenReady("receipt", reportText);
      showToast("success", "Shift Report Printed", "Closed shift report was sent to the receipt printer.");
    } catch (printError) {
      showToast("warn", "Shift Report Not Printed", printError?.message || "Select and save the receipt printer in POS Settings.");
    }
  }

  async function voidTicket(ticketId) {
    if (!ticketId) return;
    const ticket = (savedTickets || []).find((row) => String(row.id) === String(ticketId));
    try {
      assertTicketInCurrentStore(ticket, "void it");
    } catch (err) {
      showToast("error", "Wrong Store Ticket", err.message);
      return;
    }
    const reasonInput = prompt("Reason for voiding this saved ticket (required):");
    if (reasonInput === null) return;
    const reason = reasonInput.trim();
    if (!reason) {
      showToast("error", "Void Reason Required", "Enter a reason so this action can be audited.");
      return;
    }

    const { error } = await supabase.rpc("void_saved_ticket", {
      p_ticket_id: ticketId,
      p_store_id: storeId,
      p_reason: reason,
    });
    if (error) {
      showToast("error", "Void Failed", error.message);
      return;
    }
    await markKdsTicketStatus(supabase, { sourceType: "pos", sourceId: ticketId, status: "voided" });
    await fetchSavedTickets(storeId);
    await fetchSavedTicketAuditLogs(storeId);
    showToast("success", "Ticket Voided", "Ticket removed and recorded in void history.");
  }

  async function voidSavedTicketItem(ticket, line, index) {
    if (!ticket?.id || !line) return;
    try {
      assertTicketInCurrentStore(ticket, "void its items");
    } catch (err) {
      showToast("error", "Wrong Store Ticket", err.message);
      return;
    }
    const reasonInput = prompt(`Reason for voiding "${line.name}" (required):`);
    if (reasonInput === null) return;
    const reason = reasonInput.trim();
    if (!reason) {
      showToast("error", "Void Reason Required", "Enter a reason so this action can be audited.");
      return;
    }

    const timestamp = new Date().toISOString();
    const nextItems = (ticket.items || []).map((item, idx) => {
      const sameItem = idx === index;
      if (!sameItem) return item;
      return {
        ...item,
        voided: true,
        isVoided: true,
        status: "voided",
        voidedAt: item.voidedAt || timestamp,
        voided_at: item.voided_at || timestamp,
      };
    });
    const safeNextItems = jsonSafeValue(enrichOrderItemsForKds(nextItems));
    const nextTotalRaw = calcTotal(safeNextItems);
    const nextTotal = Number.isFinite(nextTotalRaw) ? Number(nextTotalRaw.toFixed(2)) : 0;

    const { data: voidResult, error } = await supabase.rpc("void_saved_ticket_item", {
      p_ticket_id: ticket.id,
      p_store_id: storeId,
      p_item_index: index,
      p_total_amount: nextTotal,
      p_reason: reason,
    });

    if (error) {
      console.error("Saved ticket item void failed:", error);
      showToast("error", "Void Item Failed", error.message || error.details || "Open ticket update was rejected.");
      return;
    }
    const auditedItems = Array.isArray(voidResult?.items) ? voidResult.items : safeNextItems;
    const auditedTotal = Number(voidResult?.total_amount ?? nextTotal);
    await syncOpenTicketLineItems(ticket.id, auditedItems, storeId);

    // KDS synchronization is part of the saved-ticket database transaction.

    setSavedTickets((prev) =>
      prev.map((row) => (row.id === ticket.id ? { ...row, items: auditedItems, total_amount: auditedTotal } : row))
    );

    if (String(originalTicketId || "") === String(ticket.id)) {
      setCart(auditedItems.filter((item) => !isVoidedLine(item)));
    }

    await fetchSavedTicketAuditLogs(storeId);
    showToast("success", "Item Voided", `${line.name} marked voided and recorded in history.`);
  }

  async function resumeTicket(t) {
    if (!requireOpenTicketShift()) return;
    diningSelectionVersionRef.current += 1;
    try {
      assertTicketInCurrentStore(t, "resume it");
    } catch (err) {
      showToast("error", "Wrong Store Ticket", err.message);
      await fetchSavedTickets(storeId);
      return;
    }
    setOriginalTicketId(t.id);
    setCart((t.items || []).filter((line) => !isVoidedLine(line)));
    clearActiveWebOrderContext(); // This layout block references physical tickets, clear web target references
    const name = t.order_type || t.ticket_name || "";
    const opt = (diningOptions || []).find((d) => d.name === name || (name.toLowerCase().startsWith(`${String(d.name || "").toLowerCase()} `)));
    setDiningOption(opt?.id || "");
    if (opt?.name && (/grab|shopee/i.test(opt.name) || isVipRoomDiningOptionName(opt.name) || opt.name === "VIP Booking")) {
      setGrabOrderNumber(name.slice(String(opt.name).length).trim());
    } else {
      setGrabOrderNumber("");
    }
    const c = customers.find((x) => x.id === t.customer_id);
    setAttachedCustomer(c || null);

    if (t.applied_voucher?.id) {
      setAppliedVoucher(t.applied_voucher);
      const targetId = t.applied_voucher.applied_to_cartItemId;
      if (targetId) setVoucherTargetCartItemId(targetId);
      setCart((prev) =>
        (prev || []).map((line) => {
          if (line.cartItemId !== targetId) return line;
          const orig = typeof line._origUnitPrice === "number" ? line._origUnitPrice : line.unitPrice;
          const originalDiscount = Number(line._origDiscountAmount ?? line.discountAmount ?? line.discount_amount ?? 0);
          const restoredLine = { ...line, _origUnitPrice: orig, unitPrice: orig, discountAmount: originalDiscount };
          const voucherDiscount = isWelcomeVoucher(t.applied_voucher)
            ? welcomeVoucherDiscount(restoredLine)
            : lineGrossAmount(restoredLine) * voucherDiscountRate(t.applied_voucher);
          return {
            ...restoredLine,
            _origDiscountAmount: originalDiscount,
            discountAmount: Math.max(originalDiscount, voucherDiscount),
            appliedVoucher: t.applied_voucher,
          };
        })
      );
    } else {
      setAppliedVoucher(null);
    }

    setSavedOpen(false);
    showToast("success", "Ticket Resumed", "Continue the order.");
  }

  async function handleAdvanceOrderTicket(booking) {
    if (!requireOpenTicketShift()) return;
    if (booking.source_type === "advance_order") {
      const { data: order, error } = await supabase.from("web_orders")
        .select("*")
        .eq("id", booking.id)
        .eq("store_id", storeId)
        .maybeSingle();
      if (error) throw error;
      if (!order) throw new Error("This web order is unavailable at the current branch.");
      if (cart.length && activeWebOrderId !== order.id && !window.confirm("Replace the current cart with this web order?")) return;
      if (editAcceptedWebOrder(order)) setBookingCalendarOpen(false);
      return;
    }
    const { data, error } = await supabase.rpc("create_pos_advance_order_ticket", {
      p_entry_id: booking.id,
      p_store_id: String(storeId),
    });
    if (error) throw error;
    const { ticket, created } = data;
    if (created) {
      const kitchenItems = getKitchenPrinterGroupItems(enrichOrderItemsForKds(ticket.items));
      if (kitchenItems.length) {
        const { error: kitchenError } = await appendKdsTicketItems(supabase, {
          sourceType: "pos",
          order: { ...ticket, customer_name: data.customer, dining_option: ticket.order_type || booking.event_type },
          items: kitchenItems,
          status: "preparing",
        });
        if (kitchenError) showToast("warn", "Ticket Saved", "Kitchen sync needs attention.");
      }
    }
    await fetchSavedTickets(storeId);
    showToast("success", created ? "Advance Order Ticket Created" : "Advance Order Ticket Already Exists", "Find the ticket in Saved Tickets.");
  }

  async function handleSaveTicket() {
    if (!requireOpenTicketShift()) return;
    if (savingTicket) return;
    if (cart.length === 0) return showToast("error", "Empty Ticket", "Add items before saving.");
    if (!activeWebOrderId && !diningOption) return showToast("error", "Dining Option Required", "Please select a dining option.");
    if (!activeWebOrderId && requiresDiningReference && !trimmedGrabOrderNumber) {
      return showToast("error", `${diningReferencePrefix} Reference Required`, `Enter the ${diningReferenceLabel.toLowerCase()} before saving.`);
    }
    if (!activeWebOrderId && !originalTicketId && isTableDiningOption(ticketDiningLabel) && isDiningOptionOccupied(ticketDiningLabel)) {
      return showToast("error", "Table Occupied", `${ticketDiningLabel} already has a saved ticket or active kitchen order.`);
    }

    const promptMessage = activeWebOrderId 
      ? "Save adjustments directly back to this active web order?" 
      : `Are you sure you want to park this current ticket to "${ticketDiningLabel || "Dining Option"}"?`;

    const confirmSave = confirm(promptMessage);
    if (!confirmSave) return;

    setSavingTicket(true);
    try {
      await saveTableOrder();
      await fetchSavedTickets(storeId);
      showToast("success", "Saved successfully", activeWebOrderId ? "Web order values updated." : "Ticket updated in system.");
      clearTicketSoft();
    } catch (err) {
      console.error("Save failed:", err);
      showToast("error", "Database Sync Failed", err.message || "An error occurred.");
    } finally {
      setSavingTicket(false);
    }
  }

  async function handlePrintBill() {
    if (cart.length === 0) return showToast("error", "Empty Ticket", "Add items before printing a bill.");
    if (!activeWebOrderId && !diningOptionName) return showToast("error", "Dining Option Required", "Please select a dining option.");
    if (!activeWebOrderId && requiresDiningReference && !trimmedGrabOrderNumber) {
      return showToast("error", `${diningReferencePrefix} Reference Required`, `Enter the ${diningReferenceLabel.toLowerCase()} before printing the bill.`);
    }

    const grossTotal = cart.reduce((sum, line) => sum + lineGrossAmount(line), 0);
    const itemDiscountTotal = cart.reduce((sum, line) => sum + lineDiscountAmount(line), 0);
    const bill = buildBillText({
      receiptSettings,
      orderId: activeWebOrderId || originalTicketId || ticketTitle || "Current Ticket",
      cart,
      diningOptionName: activeWebOrderId ? webDiningOptionLabel(activeWebOrderFulfillmentType || diningOptionName) : bookingDisplayLabel(ticketDiningLabel, confirmedBookings, bookingLabelMetadata),
      customerName: attachedCustomer?.name || "",
      subtotal: grossTotal,
      discount: itemDiscountTotal + discountAmount,
      total: totalDue,
      reservationCredit: isVipBooking ? reservationCredit : 0,
      printedAt: new Date(),
      store: currentStore,
      appliedDiscount,
    });

    setReceiptText(bill);
    setReceiptOpen(true);

    try {
      await printByRoleWhenReady("receipt", bill);
      showToast("success", "Bill Printed", "Bill sent to the receipt printer.");
    } catch (printError) {
      showToast("warn", "Bill Not Printed", printError?.message || "Select and save the receipt printer in POS Settings.");
    }
  }

  async function handleVoidCurrentTicket() {
    if (cart.length === 0) return showToast("error", "Empty Ticket", "No items to void.");
    
    if (activeWebOrderId) {
      const confirmWebVoid = confirm("Completely scrub and cancel this live web order transaction entry?");
      if (!confirmWebVoid) return;
      setSavingTicket(true);
      try {
        const activeWebOrderStore = activeWebOrderBranchId || storeId;
        if (!activeWebOrderStore) throw new Error("Store is still loading. Please refresh POS and try again.");
        const { error: webVoidError } = await supabase
          .from("web_orders")
          .update({ status: "rejected", order_status: "rejected", rejected_at: new Date().toISOString() })
          .eq("id", activeWebOrderId)
          .or(buildStoreOrderFilter(activeWebOrderStore));
        if (webVoidError) throw webVoidError;
        await markKdsTicketStatus(supabase, { sourceType: "web", sourceId: activeWebOrderId, status: "rejected" });
        clearTicketSoft();
        showToast("warn", "Web Order Cancelled", "Order updated to rejected status rows.");
      } catch (err) {
        showToast("error", "Cancellation Failed", err.message);
      } finally {
        setSavingTicket(false);
      }
      return;
    }

    if (!diningOption) return showToast("error", "Dining Option Required", "No explicit table option linked.");

    const reasonInput = prompt(`Reason for voiding the entire ticket for "${ticketDiningLabel || diningOptionName}" (required):`);
    if (reasonInput === null) return;
    const reason = reasonInput.trim();
    if (!reason) return showToast("error", "Void Reason Required", "Enter a reason so this action can be audited.");

    setSavingTicket(true);
    try {
      let ticketForVoid = null;
      if (originalTicketId) {
        const { data: loadedTicket, error: loadedTicketErr } = await supabase
          .from("open_tickets")
          .select("id, store_id")
          .eq("id", originalTicketId)
          .eq("store_id", storeId)
          .maybeSingle();
        if (loadedTicketErr) throw loadedTicketErr;
        if (!loadedTicket?.id) throw new Error("This saved ticket is not assigned to this POS store.");
        ticketForVoid = loadedTicket;
        await markKdsTicketStatus(supabase, { sourceType: "pos", sourceId: originalTicketId, status: "voided" });
      }
      if (originalTicketId) {
        const { error: voidError } = await supabase.rpc("void_saved_ticket", {
          p_ticket_id: originalTicketId,
          p_store_id: getTicketStoreId(ticketForVoid) || storeId,
          p_reason: reason,
        });
        if (voidError) throw voidError;
        await fetchSavedTicketAuditLogs(storeId);
      } else {
        showToast("warn", "Void Skipped", "No saved ticket id was attached. Reopen the saved ticket before voiding it.");
      }
      clearTicketSoft();
      showToast("success", "Live Ticket Voided", "Order removed and recorded in void history.");
    } catch (err) {
      showToast("error", "Void Failed", err.message);
    } finally {
      setSavingTicket(false);
    }
  }

  async function handleChargeOrder() {
    if (isVipBooking) {
      if (!selectedBooking) return showToast("error", "Booking Required", "Select a confirmed booking.");
      if (originalTicketId && bookingTicket?.order_type !== ticketDiningLabel) {
        return showToast("warn", "Save Booking Tag", "Save the ticket with this booking and reopen it before charging.");
      }
      if (Number(selectedBooking.deposit_amount) > 0 && selectedBooking.payment_method !== "Waived" && !selectedBooking.voucher)
        return showToast("error", "Reservation Fee Required", "Record the reservation fee before final checkout.");
      bookingCheckoutKeyRef.current ||= crypto.randomUUID();
    }
    if (charging) return;
    if (cart.length === 0) return showToast("error", "Empty Ticket", "Add items before charging.");
    if (!activeWebOrderId && (!diningOption || !diningOptionName)) {
      return showToast("error", "Dining Option Required", "Please select a dining option.");
    }
    if (!activeWebOrderId && requiresDiningReference && !trimmedGrabOrderNumber) {
      return showToast("error", `${diningReferencePrefix} Reference Required`, `Enter the ${diningReferenceLabel.toLowerCase()} before charging.`);
    }
    if (!activeWebOrderId && !originalTicketId && isTableDiningOption(ticketDiningLabel) && isDiningOptionOccupied(ticketDiningLabel)) {
      return showToast("error", "Table Occupied", `${ticketDiningLabel} already has a saved ticket or active kitchen order.`);
    }
    setPaymentOpen(true);
  }

  async function confirmCharge(paymentPayload = {}) {
    if (!requireOpenTicketShift()) return;
    if (charging) return;
    const usingBooking = isVipBooking;
    if (usingBooking && !selectedBooking) return showToast("error", "Booking Required", "Refresh and select a confirmed booking.");
    const gcCodes = Array.isArray(paymentPayload.gcCodes) ? paymentPayload.gcCodes : [];
    const legacyGcSerials = Array.isArray(paymentPayload.legacyGcSerials) ? paymentPayload.legacyGcSerials : [];
    const usingLegacyGc = legacyGcSerials.length > 0;
    if (usingLegacyGc && gcCodes.length) return showToast("error", "Payment Method", "Use either e-GCs or legacy physical GCs in this sale.");
    const usingGc = gcCodes.length > 0 || usingLegacyGc;
    const usingAtomic = usingGc || usingBooking;
    if (usingBooking && usingGc) return showToast("error", "Payment Method", "Use Cash, Card, QRPH, or Gcash for a booking balance.");
    const total = usingAtomic ? Number(Number(totalDue || 0).toFixed(2)) : Number(totalDue || 0);
    const splitPaymentsPayload = Array.isArray(paymentPayload.payments) ? paymentPayload.payments.filter((p) => p.method && Number(p.amount || 0) > 0) : [];
    let normalizedSplitPayments = splitPaymentsPayload
      .map((p) => ({
        method: normalizePaymentMethodName(p.method),
        amount: Number(p.amount || 0),
      }))
      .filter((p) => p.method && p.amount > 0);
    const bookingBalance = Math.max(0, Math.round((total - reservationCredit) * 100) / 100);
    if (usingBooking) {
      try {
        normalizedSplitPayments = reservationPayment(total, reservationCredit,
          normalizedSplitPayments.length ? normalizedSplitPayments
          : bookingBalance > 0 ? [{ method: normalizePaymentMethodName(selectedPayment), amount: bookingBalance }] : [],
          normalizedSplitPayments.length ? Number(paymentPayload.changeDue || 0) : 0);
      } catch (error) { return showToast("error", "Booking Payment", error.message); }
    }
    const paymentLabel = normalizedSplitPayments.length > 0
      ? normalizedSplitPayments.map((p) => `${p.method} ${peso2(p.amount)}`).join(" + ")
      : selectedPayment || (total <= 0 ? "No Payment Required" : "");
    if (!paymentLabel) return showToast("error", "Payment Required", "Select a payment type.");
    const isCashTransaction = (!usingBooking ? normalizedSplitPayments.length === 0 : splitPaymentsPayload.length === 0) && normalizePaymentMethodName(usingBooking ? selectedPayment : paymentLabel) === "Cash";
    const cashTendered = usingGc ? paymentPayload.gcCashTendered : isCashTransaction ? Math.max(usingBooking ? bookingBalance : total, Number(paymentPayload.amountPaid || 0)) : null;
    const cashChange = usingGc ? paymentPayload.gcCashChange : isCashTransaction ? Math.max(0, Number(paymentPayload.changeDue ?? cashTendered - (usingBooking ? bookingBalance : total))) : null;
    const resolvedBranchId = getResolvedBranchId();
    if (!resolvedBranchId) return showToast("error", "Branch not set", "Please sign out and sign in again so POS can load your branch.");
    if (cart.length === 0) return showToast("error", "Empty Ticket", "Add items before charging.");

    let discountClaims = [];
    try {
      discountClaims = collectPosDiscountClaims(cart);
    } catch (error) {
      return showToast("error", "Beneficiary Discount Invalid", error.message);
    }
    const discountClaimKey = discountClaims.length > 0 ? crypto.randomUUID() : null;
    let discountClaimsReserved = false;
    let discountClaimsCompleted = false;

    const chargedAt = new Date().toISOString();
    const itemDiscountTotal = cart.reduce((sum, line) => sum + lineDiscountAmount(line), 0);
    const orderDiscount = Number(discountAmount || 0);
    const discount = Number(itemDiscountTotal + orderDiscount);
    const grossTotal = Number(cart.reduce((sum, line) => sum + lineGrossAmount(line), 0));
    const loyaltyEligibleTotal = usingBooking || isVipRoomDiningOption ? 0 : cartLoyaltyEligibleTotal(cart);
    const welcomeError = welcomeVoucherSettlementError(cart);
    if (welcomeError) return showToast("error", "Welcome Voucher", welcomeError);
    const appliedCartVouchers = getAppliedCartVouchers(cart);
    const voucherToRedeem = appliedCartVouchers[0] || null;
    let chargedDiningLabel = activeWebOrderId
      ? webDiningOptionLabel(activeWebOrderFulfillmentType || diningOptionName)
      : ticketDiningLabel;
    const offlineReceiptNumber = `OFF-${Date.now().toString(36).toUpperCase()}`;
    const offlineDraft = {
      id: `${offlineReceiptNumber}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
      receipt_number: offlineReceiptNumber,
      created_at: chargedAt,
      store_id: resolvedBranchId,
      branch_id: resolvedBranchId,
      cashier_id: currentUserId || null,
      cashier_name: cashierName,
      cart: cart.map((line) => ({ ...line })),
      customer: attachedCustomer ? {
        id: attachedCustomer.id,
        name: customerDisplayName(attachedCustomer) || attachedCustomer.name || null,
        code: customerDisplayCode(attachedCustomer) || attachedCustomer.code || null,
      } : null,
      payment: paymentLabel,
      payment_splits: normalizedSplitPayments,
      source_metadata: {
        payment_splits: normalizedSplitPayments,
        payment_label: paymentLabel,
        cash_tendered: cashTendered,
        cash_change: cashChange,
        discount_claim_key: discountClaimKey,
        discount_claims: discountClaims,
        order_discount: orderDiscount > 0 && appliedDiscount ? {
          id: appliedDiscount.id || null,
          name: appliedDiscount.name || appliedDiscount.discount_name || "POS Discount",
          type: appliedDiscount.type || null,
          amount: orderDiscount,
          manual_label: appliedDiscount.manual_label || null,
        } : null,
      },
      diningOption: chargedDiningLabel || "POS ORDER",
      grossTotal,
      discount,
      total,
      sendToKds: !originalTicketId && !activeWebOrderId,
    };
    let createdOrderRow = null;
    let receiptCustomer = attachedCustomer;
    let resolvedSaleCustomer = attachedCustomer;
    let loyaltyAlreadyAwarded = false;
    let activeWebOrderForCharge = null;
    let originalTicketForCharge = null;

    function showRecoveredGcSale(order) {
      setReceiptText(buildReceiptText({ receiptSettings, order, cart, diningOptionName: order.dining_option,
        payment: order.payment_method, customer: receiptCustomer, subtotal: Number(order.subtotal),
        discount: Number(order.discount), total: Number(order.total), store: currentStore, cashierName,
        loyaltyAlreadyAwarded: true }));
      setReceiptOpen(true);
      clearTicketSoft();
      setPaymentOpen(false);
      showToast("warn", "Sale Already Saved", "The payment credit was applied on this receipt. Check receipt logs for any follow-up needed; do not charge again.");
    }

    setCharging(true);
    try {
      if (usingGc) {
        const { data: previous, error: previousError } = await supabase.from("orders").select("*")
          .eq("pos_gc_checkout_key", paymentPayload.gcCheckoutKey).maybeSingle();
        if (previousError) throw previousError;
        if (previous) return showRecoveredGcSale(previous);
      }
      if (activeWebOrderId) {
        const { data: webOrderForCharge, error: webOrderForChargeErr } = await supabase
          .from("web_orders")
          .select("*")
          .eq("id", activeWebOrderId)
          .or(buildStoreOrderFilter(resolvedBranchId))
          .maybeSingle();
        if (webOrderForChargeErr) return showToast("error", "Web Order Check Failed", webOrderForChargeErr.message);
        if (!webOrderForCharge?.id) return showToast("error", "Web Order Missing", "Refresh POS and try again.");

        const webChargeStatus = String(webOrderForCharge.status || webOrderForCharge.order_status || "").toLowerCase();
        const alreadyClosed = ["completed", "delivered", "paid", "cancelled", "canceled", "rejected", "refunded", "voided"].includes(webChargeStatus);
        if (alreadyClosed || webOrderForCharge.receipt_number) {
          await fetchAcceptedWebOrders();
          setPaymentOpen(false);
          clearTicketSoft();
          return showToast("error", "Web Order Already Charged", "This web order already has a receipt or is no longer active.");
        }
        activeWebOrderForCharge = webOrderForCharge;
        chargedDiningLabel = webDiningOptionLabel(webOrderForCharge.fulfillment_type || webOrderForCharge.dining_option);
        const webOrderCustomer = await resolveWebOrderLoyaltyCustomer(webOrderForCharge);
        if (webOrderCustomer?.id) {
          resolvedSaleCustomer = webOrderCustomer;
          receiptCustomer = webOrderCustomer;
        }
      }
      if (!activeWebOrderId && originalTicketId) {
        const { data: ticketForCharge, error: ticketForChargeErr } = await supabase
          .from("open_tickets")
          .select("id, store_id, ticket_name, order_type, items, created_at")
          .eq("id", originalTicketId)
          .eq("store_id", resolvedBranchId)
          .maybeSingle();
        if (ticketForChargeErr) return showToast("error", "Saved Ticket Check Failed", ticketForChargeErr.message);
        if (!ticketForCharge?.id) {
          await fetchSavedTickets(storeId);
          return showToast("error", "Wrong Store Ticket", "This saved ticket is not assigned to this POS store. Reopen the correct ticket list and try again.");
        }
        const savedLineItems = await fetchOpenTicketLineItems([originalTicketId], resolvedBranchId);
        originalTicketForCharge = {
          ...ticketForCharge,
          items: savedLineItems.get(String(originalTicketId)) || ticketForCharge.items || [],
        };
      }

      if (discountClaims.length > 0) {
        const { error: claimError } = await supabase.rpc("reserve_pos_discount_claims", {
          p_claim_key: discountClaimKey,
          p_store_id: resolvedBranchId,
          p_claims: discountClaims,
        });
        if (claimError) throw new Error(claimError.message);
        discountClaimsReserved = true;
      }

      if (appliedCartVouchers.length > 0 && !usingAtomic) {
        const { data: sessionData } = await supabase.auth.getSession();
        const accessToken = sessionData?.session?.access_token;
        const redeemedIds = new Set();
        for (const voucher of appliedCartVouchers) {
          const redeemResponse = await fetch("/api/pos/redeem-voucher", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
            },
            body: JSON.stringify({ voucherId: voucher.id }),
          });
          const redeemJson = await redeemResponse.json().catch(() => ({}));
          if (!redeemResponse.ok || !redeemJson?.success) {
            throw new Error(redeemJson?.error || "Voucher is no longer active or was already used.");
          }
          redeemedIds.add(String(voucher.id));
        }
        setAvailableVouchers((prev) => prev.filter((voucher) => !redeemedIds.has(String(voucher.id))));
      }

      const { data: receiptData, error: receiptErr } = await supabase.rpc("generate_receipt_number", {
        p_store_id: resolvedBranchId,
      });
      if (receiptErr) throw new Error(receiptErr.message);

      const receiptRow = Array.isArray(receiptData) ? receiptData[0] : receiptData;
      const generatedReceiptNumber = receiptRow?.receipt_number;
      if (!generatedReceiptNumber) {
        throw new Error("No receipt number was returned by the database.");
      }

      const orderPayload = {
          order_number: generatedReceiptNumber,
          receipt_number: generatedReceiptNumber,
          receipt_sequence: receiptRow.receipt_sequence || null,
          receipt_date: receiptRow.receipt_date || null,
          source_web_order_id: activeWebOrderId || null,
          store_id: resolvedBranchId,
          branch_id: resolvedBranchId,
          customer_id: resolvedSaleCustomer?.id || null,
          loyalty_member_id: resolvedSaleCustomer?.id || null,
          customer_name: customerDisplayName(resolvedSaleCustomer) || activeWebOrderForCharge?.customer_name || null,
          items: enrichOrderItemsForKds(cart),
          subtotal: grossTotal,
          total,
          discount,
          gross_amount: grossTotal,
          discount_amount: discount,
          net_amount: total,
          order_type: chargedDiningLabel || "WEB_ORDER",
          cashier_id: currentUserId || null,
          paid_at: chargedAt,
          status: "paid",
          payment_method: paymentLabel,
          source_metadata: {
            ...(usingBooking ? { reservation_booking_name: selectedBooking.customer_name } : {}),
            payment_splits: normalizedSplitPayments,
            payment_label: paymentLabel,
            cash_tendered: cashTendered,
            cash_change: cashChange,
            open_ticket_id: originalTicketId || null,
            saved_ticket_id: originalTicketId || null,
            web_order_id: activeWebOrderId || null,
            discount_claim_key: discountClaimKey,
            discount_claims: discountClaims,
            order_discount: orderDiscount > 0 && appliedDiscount ? {
              id: appliedDiscount.id || null,
              name: appliedDiscount.name || appliedDiscount.discount_name || "POS Discount",
              type: appliedDiscount.type || null,
              amount: orderDiscount,
              manual_label: appliedDiscount.manual_label || null,
            } : null,
          },
          dining_option: chargedDiningLabel || "WEB_ORDER",
      };
      const itemRows = cart.map((line) => ({
        source_metadata: receiptLineMetadata(line),
        menu_item_id: line.id,
        name: line.name,
        category_name: line.category || line.categoryName || null,
        quantity: line.quantity,
        unit_price: line.unitPrice,
        line_total: lineNetAmount(line),
        gross_amount: lineGrossAmount(line),
        discount_amount: lineDiscountAmount(line),
        net_amount: lineNetAmount(line),
      }));
      const result = usingBooking
        ? await supabase.rpc("complete_pos_booking_sale", {
            p_key: bookingCheckoutKeyRef.current, p_booking_id: selectedBooking.id,
            p_order: orderPayload, p_items: itemRows, p_voucher_ids: appliedCartVouchers.map(voucher => voucher.id),
          })
        : usingGc
        ? await supabase.rpc(usingLegacyGc ? "complete_pos_legacy_gc_sale" : "complete_pos_gc_sale", {
            p_key: paymentPayload.gcCheckoutKey, p_order: orderPayload, p_items: itemRows,
            ...(usingLegacyGc ? { p_serials: legacyGcSerials } : { p_codes: gcCodes }), p_voucher_ids: appliedCartVouchers.map((voucher) => voucher.id),
          })
        : await supabase.from("orders").insert([orderPayload]).select("*").single();
      const orderErr = result.error;
      const orderRow = usingAtomic ? result.data?.order : result.data;
      if (orderErr) throw new Error(orderErr.message);
      createdOrderRow = orderRow;
      await cacheCompletedReceipt({ ...orderRow, receipt_number: generatedReceiptNumber }, cart, resolvedSaleCustomer, resolvedBranchId)
        .catch(error => showToast("warn", "Receipt Cache Not Updated", error.message || "Sale is saved; refresh Receipts to reload it."));
      if (usingAtomic && result.data?.replayed) return showRecoveredGcSale(orderRow);

      if (!activeWebOrderId && originalTicketId) {
        const addedItems = getKitchenPrinterGroupItems(getAddedTicketLines(
          originalTicketForCharge?.items || [],
          enrichOrderItemsForKds(cart)
        ));
        if (addedItems.length > 0) {
          const { error: kdsErr } = await appendKdsTicketItems(supabase, {
            sourceType: "pos",
            order: {
              ...orderRow,
              id: originalTicketId,
              order_id: orderRow.id,
              created_at: originalTicketForCharge?.created_at || orderRow.created_at,
            },
            items: addedItems,
            status: "preparing",
          });
          if (kdsErr) showToast("warn", "KDS Sync Warning", kdsErr.message);
        }
      } else if (!activeWebOrderId && !originalTicketId) {
        const { error: kdsErr } = await upsertKdsTicket(supabase, {
          sourceType: "pos",
          order: { ...orderRow, items: enrichOrderItemsForKds(cart) },
          status: "preparing",
        });
        if (kdsErr) showToast("warn", "KDS Sync Warning", kdsErr.message);
      }

      if (!usingAtomic) {
        const { error: itemsErr } = await supabase.from("order_items").insert(itemRows.map((item) => ({ ...item, order_id: orderRow.id })));
        if (itemsErr) throw new Error(itemsErr.message);
      }
      if (usingAtomic) discountClaimsCompleted = discountClaimsReserved;

      if (discountClaimsReserved && !usingAtomic) {
        const { error: claimCompleteError } = await supabase.rpc("complete_pos_discount_claims", {
          p_claim_key: discountClaimKey,
          p_order_id: orderRow.id,
          p_receipt_number: generatedReceiptNumber,
        });
        if (claimCompleteError) throw new Error(claimCompleteError.message);
        discountClaimsCompleted = true;
      }

      try {
        const inventoryResult = await deductInventoryForOrder(supabase, orderRow.id, cart, currentUserId);
        const missing = Number(inventoryResult?.missingRecipes || 0);
        if (missing > 0) {
          showToast("warn", "Inventory Warning", `${missing} item recipe${missing === 1 ? "" : "s"} missing. Sale completed without those deductions.`);
        }
      } catch (inventoryError) {
        showToast("warn", "Inventory Not Deducted", inventoryError.message || "Sale completed, but inventory deduction needs review.");
      }

      // If updating an active web order, close out its row state inside web_orders table
      if (activeWebOrderId) {
        const { error: webCompleteErr } = await supabase
          .from("web_orders")
          .update({ 
            status: "completed",
            order_status: "completed",
            completed_at: new Date().toISOString(),
            receipt_number: generatedReceiptNumber,
            receipt_sequence: receiptRow.receipt_sequence || null,
            receipt_date: receiptRow.receipt_date || null,
            payment_method: paymentLabel,
            payment_status: "paid",
            customer_name: customerDisplayName(resolvedSaleCustomer) || activeWebOrderForCharge?.customer_name || null,
            items: enrichOrderItemsForKds(cart),
            subtotal: Number(subtotal),
            total: total
          })
          .eq("id", activeWebOrderId)
          .or(buildStoreOrderFilter(resolvedBranchId));
        if (webCompleteErr) throw new Error(webCompleteErr.message);

        await markKdsTicketStatus(supabase, { sourceType: "web", sourceId: activeWebOrderId, status: "completed" });
        await sendCustomerOrderPush(activeWebOrderId, "completed");

        try {
          const updatedCustomer = await awardWebOrderLoyaltyPoints({ ...activeWebOrderForCharge, total, subtotal: grossTotal, pos_order_id: orderRow.id }, calcLoyaltyPoints(loyaltyEligibleTotal), resolvedSaleCustomer?.id);
          if (updatedCustomer?.id) {
            receiptCustomer = updatedCustomer;
            loyaltyAlreadyAwarded = true;
          }
        } catch (loyaltyError) {
          showToast("warn", "Loyalty Points Not Added", loyaltyError?.message || "Sale completed, but loyalty points need review.");
        }
      } else {
        if (attachedCustomer?.id && !usingBooking && !isVipRoomDiningOption) {
          try {
            const updatedCustomer = await awardMemberLoyaltyPoints(attachedCustomer.id, calcLoyaltyPoints(loyaltyEligibleTotal), total, orderRow.id);
            if (updatedCustomer?.id) {
              receiptCustomer = updatedCustomer;
              loyaltyAlreadyAwarded = true;
            }
          } catch (loyaltyError) {
            showToast("warn", "Loyalty Points Not Added", loyaltyError?.message || "Sale completed, but loyalty points need review.");
          }
        }
        if (originalTicketId) {
          // Checkout sends only kitchen additions above; preserve the existing KDS history.
          await supabase.from("open_tickets").delete().eq("id", originalTicketId).eq("store_id", getTicketStoreId(originalTicketForCharge) || resolvedBranchId);
        } else {
          console.warn("Charge completed without an attached open ticket id; skipped open_tickets cleanup.");
        }
      }

      if (loyaltyAlreadyAwarded) {
        try {
          const { data: recordedAward, error: recordedError } = await supabase.from("orders")
            .select("loyalty_points_awarded,loyalty_points_awarded_at,receipt_points_balance")
            .eq("id", orderRow.id).maybeSingle();
          if (!recordedError && recordedAward) Object.assign(orderRow, recordedAward);
          else console.warn("Receipt award snapshot unavailable:", recordedError?.message);
        } catch (error) { console.warn("Receipt award snapshot unavailable:", error?.message); }
      }

      const receipt = buildReceiptText({
        receiptSettings, order: { ...orderRow, id: generatedReceiptNumber }, cart, diningOptionName: chargedDiningLabel || "WEB_ORDER", payment: paymentLabel,
        customer: receiptCustomer, subtotal: grossTotal, discount, total, voucher: voucherToRedeem, appliedDiscount, store: currentStore, cashierName,
        cashTendered, changeDue: cashChange, loyaltyAlreadyAwarded, loyaltyEligibleTotal,
      });

      setReceiptText(receipt);
      setReceiptOpen(true);

      {
        await autoPrintOrderSlip({
          orderId: originalTicketId || activeWebOrderId || generatedReceiptNumber,
          slipCart: cart,
          slipDining: chargedDiningLabel || "POS ORDER",
          slipCustomer: attachedCustomer?.name || "Walk-in",
          slipTotal: total,
          printedAt: orderRow.paid_at || orderRow.created_at || new Date(),
        });
      }

      {
        await autoPrintBarCupLabels({
          orderId: originalTicketId || activeWebOrderId || generatedReceiptNumber,
          labelCart: cart,
          labelDining: chargedDiningLabel || "WEB ORDER",
          printedAt: orderRow.paid_at || orderRow.created_at || new Date(),
        });
      }

      if (receiptSettings?.auto_print) {
        try {
          await printByRoleWhenReady("receipt", receipt);
        } catch (printError) {
          showToast("warn", "Sale Saved, Printer Needs Permission", printError?.message || "Open POS Settings, select the saved printer, then reprint the receipt.");
        }
      }

      showToast("success", "Charged Successfully", "Transaction saved and synced to logs.");
      clearTicketSoft();
      setPaymentOpen(false);
      await Promise.all([
        fetchAcceptedWebOrders(),
        fetchPendingCount(storeId),
        managementOpen ? fetchReceiptLogs() : Promise.resolve(),
      ]);
    } catch (err) {
      console.error("Execution failed:", err);
      if (discountClaimsReserved && !discountClaimsCompleted && discountClaimKey) {
        const { error: releaseError } = await supabase.rpc("release_pos_discount_claims", {
          p_claim_key: discountClaimKey,
        });
        if (releaseError) console.error("Discount claim release failed:", releaseError);
      }
      if (usingAtomic && createdOrderRow) {
        showRecoveredGcSale(createdOrderRow);
        return;
      }
      if (!usingAtomic && !createdOrderRow && !activeWebOrderId && appliedCartVouchers.length === 0 && discountClaims.length === 0 && isProbablyOfflineError(err)) {
        await queueOfflineCharge(offlineDraft);
        setIsOfflineMode(true);

        const offlineReceipt = buildReceiptText({
          receiptSettings,
          order: {
            id: offlineReceiptNumber,
            order_number: offlineReceiptNumber,
            receipt_number: offlineReceiptNumber,
            store_id: resolvedBranchId,
            branch_id: resolvedBranchId,
            paid_at: chargedAt,
            created_at: chargedAt,
            dining_option: chargedDiningLabel || "POS ORDER",
            payment_method: paymentLabel,
          },
          cart,
          diningOptionName: chargedDiningLabel || "POS ORDER",
          payment: paymentLabel,
          customer: attachedCustomer,
          subtotal: grossTotal,
          discount,
          total,
          voucher: voucherToRedeem,
          appliedDiscount,
          store: currentStore,
          cashierName,
          cashTendered,
          changeDue: cashChange,
          loyaltyEligibleTotal,
          copyLabel: "*** OFFLINE COPY - PENDING SYNC ***",
        });

        setReceiptText(offlineReceipt);
        setReceiptOpen(true);
        await autoPrintOrderSlip({
          orderId: originalTicketId || offlineReceiptNumber,
          slipCart: cart,
          slipDining: chargedDiningLabel || "POS ORDER",
          slipCustomer: attachedCustomer?.name || "Walk-in",
          slipTotal: total,
          printedAt: chargedAt,
        });
        await autoPrintBarCupLabels({
          orderId: originalTicketId || offlineReceiptNumber,
          labelCart: cart,
          labelDining: chargedDiningLabel || "POS ORDER",
          printedAt: chargedAt,
        });
        if (receiptSettings?.auto_print) {
          try {
            await printByRoleWhenReady("receipt", offlineReceipt);
          } catch (printError) {
            showToast("warn", "Offline Sale Queued", "Sale saved locally. Printer needs permission before reprint.");
          }
        }

        showToast("warn", "Offline Sale Queued", "Sale saved locally and will sync when internet returns.");
        clearTicketSoft();
        setPaymentOpen(false);
        return;
      }
      showToast("error", "Execution Failed", err.message || "An error occurred.");
    } finally {
      setCharging(false);
    }
  }

  const handleCodeInput = async (raw) => {
    if (!requireOpenTicketShift()) return;
    const q = String(raw || "").trim().toLowerCase();
    if (!q) return;

    const matchItem = items.find((i) => i.sku?.toLowerCase() === q || i.name?.toLowerCase() === q);
    if (matchItem) {
      if (!isItemOrderable(matchItem)) return showToast("warn", "Item Unavailable", matchItem.name);
      setSelectedItemForModal(itemForActiveChannel(matchItem));
      setCustomerSearch("");
      return;
    }

    let matchCust = customers.find(
      (c) =>
        (c.code && String(c.code).toLowerCase() === q) ||
        (c.name && String(c.name).toLowerCase().includes(q))
    );

    if (!matchCust) {
      try {
        const remoteMatches = await searchCustomersRemote(raw, 8);
        mergeCustomerMatches(remoteMatches);
        matchCust = remoteMatches.map(normalizePosCustomer).find(
          (c) =>
            (c.code && String(c.code).toLowerCase() === q) ||
            (c.name && String(c.name).toLowerCase().includes(q))
        );
      } catch (error) {
        console.warn("Customer scan lookup failed", error);
      }
    }

    if (matchCust) {
      setAttachedCustomer(matchCust);
      setCustomerSearch("");
      setIsCustListOpen(false);
      showToast("success", "Customer Linked", matchCust.name);
    } else {
      showToast("warn", "No Profile Match", `"${raw}" matched no local loyalty records.`);
    }
  };

  const onSearchKeyDown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleCodeInput(customerSearch);
    }
  };

  const removeAttachedCustomer = () => {
    setAttachedCustomer(null);
    setCustomerDetailsOpen(false);
    setCustomerSearch("");
    setAppliedVoucher(null);
    setAvailableVouchers([]);
    setVoucherTargetCartItemId(null);
    setCart((prev) =>
      prev.map((line) => {
        return line.appliedVoucher ? restoreVoucherLine(line) : line;
      })
    );
    showToast("info", "Customer Removed", "Ticket is now assigned to walk-in.");
  };

  const prepareCustomerChange = () => {
    const currentName = attachedCustomer?.name || attachedCustomer?.customer_name || "";
    setCustomerSearch(currentName);
    setIsCustListOpen(true);
    showToast("info", "Change Customer", "Search or scan the replacement customer.");
  };

  const openVoucherPickerForLine = async (line) => {
    if (!attachedCustomer?.id) return showToast("error", "Attach Customer", "Scan/select a customer first.");
    if (!line?.cartItemId) return showToast("info", "Select Item", "Tap a ticket item first to set voucher target.");
    setVoucherTargetCartItemId(line.cartItemId);
    const v = await fetchActiveVouchers(attachedCustomer.id);
    setVoucherModalOpen(true);
    if (v.length === 0) showToast("info", "No Vouchers", "No active vouchers for this customer.");
  };

  const applyVoucherToTicket = (voucher) => {
    if (!voucherTargetCartItemId) {
      showToast("info", "Select Item", "Tap a ticket item first to set voucher target.");
      return;
    }
    if (isWelcomeVoucher(voucher)) {
      const error = welcomeVoucherSelectionError(cart, voucherTargetCartItemId);
      if (error) return showToast("warn", "Welcome Voucher", error);
    }
    const duplicateLine = cart.find((line) => {
      const lineVoucher = line?.appliedVoucher || line?.applied_voucher || null;
      return lineVoucher?.id && String(lineVoucher.id) === String(voucher?.id) && line.cartItemId !== voucherTargetCartItemId;
    });
    if (duplicateLine) {
      showToast("warn", "Voucher Already Applied", "This voucher is already applied in this order");
      return;
    }

    setAppliedVoucher({ ...voucher, applied_to_cartItemId: voucherTargetCartItemId });
    setCart((prev) =>
      prev.map((line) => {
        if (line.cartItemId !== voucherTargetCartItemId) return line;
        const cleared = line.appliedVoucher || line.applied_voucher ? restoreVoucherLine(line) : { ...line };

        const orig = typeof cleared.unitPrice === "number" ? cleared.unitPrice : 0;
        const originalDiscount = Number(cleared.discountAmount || cleared.discount_amount || 0);
        const voucherDiscount = isWelcomeVoucher(voucher)
          ? welcomeVoucherDiscount(cleared)
          : lineGrossAmount(cleared) * voucherDiscountRate(voucher);
        cleared._origUnitPrice = orig;
        cleared._origDiscountAmount = originalDiscount;
        cleared.discountAmount = Math.max(originalDiscount, voucherDiscount);
        cleared.appliedVoucher = {
          id: voucher.id,
          code: voucher.code,
          reward_text: displayVoucherRewardText(voucher),
          reward_type: voucher.reward_type,
          expires_at: voucher.expires_at,
        };
        return cleared;
      })
    );
    showToast("success", "Voucher Applied", `${voucher.code} applied (${isWelcomeVoucher(voucher) ? "B1T1" : "100% OFF"}).`);
  };

  const removeAppliedVoucher = (cartItemId = null) => {
    setCart((prev) =>
      prev.map((line) => {
        if (cartItemId && line.cartItemId !== cartItemId) return line;
        return line.appliedVoucher || line.applied_voucher ? restoreVoucherLine(line) : line;
      })
    );
    setAppliedVoucher((current) => {
      if (!cartItemId || String(current?.applied_to_cartItemId || "") === String(cartItemId)) return null;
      return current;
    });
    showToast("info", "Voucher Removed", "Voucher discount removed.");
  };

  const clearTicketSoft = ({ auditRemovalReason = "" } = {}) => {
    diningSelectionVersionRef.current += 1;
    if (auditRemovalReason) {
      cart.forEach((line) => {
        void recordCartAuditEvent("item_removed", line, {
          operation: auditRemovalReason,
          cart_line_count_before: cart.length,
          cart_line_count_after: 0,
        });
      });
    }
    setCart([]);
    setAttachedCustomer(null);
    setCustomerSearch("");
    setAppliedVoucher(null);
    setAvailableVouchers([]);
    setVoucherModalOpen(false);
    setVoucherTargetCartItemId(null);
    setAppliedDiscount(null);
    setSelectedPayment("");
    setGrabOrderNumber("");
    bookingCheckoutKeyRef.current = null;
    fetchConfirmedBookings().catch(() => {});
    setSplitMode(false);
    setSplitSelected([]);
    setOriginalTicketId(null);
    cartAuditSessionRef.current = null;
    clearActiveWebOrderContext(); // Clear tracking target references safely
  };

  const clearTicket = () => {
    clearTicketSoft({ auditRemovalReason: "cart_cleared" });
    setConfirmOpen(false);
    setTicketDrawerOpen(false);
  };

  const toggleSplit = () => {
    const nextSplitMode = !splitMode;
    if (nextSplitMode) {
      const confirmSplit = confirm("Enter item selection mode? Click on line items to pick target split lines.");
      if (!confirmSplit) return;
    }
    setSplitMode(nextSplitMode);
    setSplitSelected([]);
  };

  const toggleSplitSelect = (cartItemId) => {
    setSplitSelected((prev) =>
      prev.includes(cartItemId) ? prev.filter((id) => id !== cartItemId) : [...prev, cartItemId]
    );
  };

  const splitSelectedLines = useMemo(() => cart.filter((x) => splitSelected.includes(x.cartItemId)), [cart, splitSelected]);

  const moveToNewTicketPickType = () => {
    if (!splitSelected.length) return showToast("info", "Select Items", "Choose items to move first.");
    setDiningOptionPickOpen(true);
  };

  const createNewTicketWithItems = async (newType) => {
    setDiningOptionPickOpen(false);
    if (!newType) return;

    if (isTableDiningOption(newType) && isDiningOptionOccupied(newType)) {
      showToast("warn", "Table Occupied", `${newType} already has a saved ticket or active kitchen order.`);
      return;
    }

    const movingItems = splitSelectedLines;
    if (!movingItems.length) return;

    const confirmShift = confirm(`Shift selected items over to ${newType}?`);
    if (!confirmShift) return;

    setMoving(true);
    try {
      const payload = {
        ticket_name: newType,
        order_type: newType,
        customer_id: attachedCustomer?.id || null,
        store_id: storeId,
        items: movingItems,
        total_amount: calcTotal(movingItems),
      };

      const { data: ticketRow, error } = await supabase.from("open_tickets").insert([payload]).select("id").single();
      if (error) {
        showToast("error", "Move Failed", error.message);
        return;
      }
      await syncOpenTicketLineItems(ticketRow.id, movingItems, storeId);

      movingItems.forEach((line) => {
        void recordCartAuditEvent("item_removed", line, {
          operation: "moved_to_new_saved_ticket",
          destination_ticket_id: ticketRow.id,
        });
      });

      setCart((prev) => prev.filter((x) => !splitSelected.includes(x.cartItemId)));

      if (appliedVoucher?.applied_to_cartItemId && splitSelected.includes(appliedVoucher.applied_to_cartItemId)) {
        removeAppliedVoucher();
      }

      setSplitSelected([]);
      setSplitMode(false);
      setSavedOpen(false);
      showToast("success", "Moved", "Items moved to selected saved ticket.");
    } catch (err) {
      showToast("error", "Merge Error", err.message);
    } finally {
      setMoving(false);
    }
  };

  const openMoveToSaved = async () => {
    if (!splitSelected.length) return showToast("info", "Select Items", "Choose items to move first.");
    await fetchSavedTickets(storeId);
    setSavedMode("move");
    setSavedOpen(true);
  };

  const moveItemsToSavedTicket = async (ticket) => {
    const movingItems = splitSelectedLines;
    if (!movingItems.length) return;
    try {
      assertTicketInCurrentStore(ticket, "merge into it");
    } catch (err) {
      showToast("error", "Wrong Store Ticket", err.message);
      return;
    }

    const confirmMove = confirm(`Merge selected items into the existing saved ticket for "${ticket.order_type || ticket.ticket_name}"?`);
    if (!confirmMove) return;

    setMoving(true);
    try {
      const merged = [...(ticket.items || []), ...movingItems];
      const total = calcTotal(merged);

      const { error } = await supabase
        .from("open_tickets")
        .update({ items: merged, total_amount: total })
        .eq("id", ticket.id)
        .eq("store_id", storeId);

      if (error) {
        showToast("error", "Move Failed", error.message);
        return;
      }
      await syncOpenTicketLineItems(ticket.id, merged, storeId);

      movingItems.forEach((line) => {
        void recordCartAuditEvent("item_removed", line, {
          operation: "moved_to_existing_saved_ticket",
          destination_ticket_id: ticket.id,
        });
      });

      setCart((prev) => prev.filter((x) => !splitSelected.includes(x.cartItemId)));

      if (appliedVoucher?.applied_to_cartItemId && splitSelected.includes(appliedVoucher.applied_to_cartItemId)) {
        removeAppliedVoucher();
        showToast("warn", "Voucher Removed", "Voucher wasn't moved to the other ticket.");
      }

      setSplitSelected([]);
      setSplitMode(false);
      setSavedOpen(false);
      showToast("success", "Moved", "Items moved to selected saved ticket.");
    } catch (err) {
      showToast("error", "Merge Error", err.message);
    } finally {
      setMoving(false);
    }
  };

  const onAddToCart = (addedLineItem) => {
    if (!requireOpenTicketShift()) return;
    const editIndex = selectedItemForModal?.editData ? selectedItemForModal.editIndex : null;
    const previousLine = editIndex === null || editIndex === undefined ? null : cart[editIndex];
    const currentItem = items.find(item => item.id === selectedItemForModal?.id);
    if ((!previousLine || Number(addedLineItem.quantity) > Number(previousLine.quantity))
      && (!currentItem || !isItemOrderable(currentItem))) {
      setSelectedItemForModal(null);
      return showToast("warn", "Item Unavailable", selectedItemForModal?.name);
    }
    setCart((prevCart) => addPosCartLine(
      prevCart,
      addedLineItem,
      editIndex
    ));

    const previousQuantity = Number(previousLine?.quantity || 0);
    const nextQuantity = Number(addedLineItem?.quantity || 0);
    if (!previousLine || nextQuantity > previousQuantity) {
      void recordCartAuditEvent("item_added", {
        ...addedLineItem,
        quantity: previousLine ? nextQuantity - previousQuantity : nextQuantity,
      }, {
        operation: previousLine ? "quantity_increased" : "add_item",
        cart_line_count_before: cart.length,
        cart_line_count_after: previousLine ? cart.length : cart.length + 1,
      });
    } else if (nextQuantity < previousQuantity) {
      void recordCartAuditEvent("item_removed", {
        ...previousLine,
        quantity: previousQuantity - nextQuantity,
      }, {
        operation: "quantity_decreased",
        cart_line_count_before: cart.length,
        cart_line_count_after: cart.length,
      });
    }

    setSelectedItemForModal(null);
    showToast("success", "Item Added", addedLineItem.name);
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    if (typeof window !== "undefined") {
      localStorage.removeItem("pos_store_id");
      localStorage.removeItem("cashier_name");
      window.location.replace("/pos/login");
    }
  };

  const shiftCashModal = (
    <ShiftCashModal
      open={shiftCashOpen}
      mode={shiftCashMode}
      counts={shiftDenominations}
      expectedCash={shiftSummary.expectedCash}
      onChange={updateShiftDenomination}
      onClose={() => setShiftCashOpen(false)}
      onSave={saveShiftCash}
      onPrint={printCashBreakdown}
    />
  );

  if (shiftStatus === "loading") {
    return (
      <div className="min-h-screen overscroll-none bg-[#FFF5F7] font-sans antialiased text-slate-800" style={{ overscrollBehaviorY: "none" }}>
        <PosApkUpdatePrompt />
        <Toast toast={toast} onClose={() => setToast(null)} />
        <div className="min-h-screen flex items-center justify-center p-6">
          <div className="h-10 w-10 rounded-full border-4 border-rose-100 border-t-[#FC687D] animate-spin" />
        </div>
      </div>
    );
  }

  return (
    <div data-pos-terminal className="min-h-screen overscroll-none bg-[#FFF5F7] pb-24 lg:pb-0 font-sans antialiased text-slate-800" style={{ overscrollBehaviorY: "none" }}>
      <PosApkUpdatePrompt />
      <Toast toast={toast} onClose={() => setToast(null)} />
      {chargedDiningReceipt && <ChargedDiningOptionDialog receipt={chargedDiningReceipt} onClose={() => setChargedDiningReceipt(null)} onSaved={async order => {
        const updated = { ...chargedDiningReceipt, dining_option: order.dining_option, order_type: order.order_type,
          description: order.dining_option, updated_at: order.updated_at };
        setReceiptRows(previous => previous.map(row => row.id === updated.id ? updated : row));
        showToast("success", "Dining Option Updated", `${updated.receipt_number} · ${updated.dining_option}`);
        await persistReceiptCache({ rows: [updated] }, order.store_id)
          .catch(error => showToast("warn", "Receipt Saved", `Dining option changed. Local receipt refresh needs retry: ${error.message}`));
        void fetchReceiptLogs({ force: true }).catch(error => console.warn("Receipt refresh after dining change:", error));
      }} />}
      {gcPurchaseOpen && createPortal(<div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="gc-purchase-title">
        <div className="max-h-[90vh] w-full max-w-xl overflow-auto rounded-2xl bg-white p-6">
          <div className="mb-5 flex items-center justify-between gap-3"><h2 id="gc-purchase-title" className="text-xl font-semibold">Sell e-GCs</h2><button type="button" disabled={gcPurchaseBusy} onClick={() => setGcPurchaseOpen(false)} className="rounded-lg border px-3 py-2 disabled:opacity-40">Close</button></div>
          <GiftCertificatePurchaseForm source="pos" storeId={storeId} onBusyChange={setGcPurchaseBusy} onCreated={() => { fetchGcCashCollected().catch(error => showToast("error", "e-GC collections", error.message)); }} />
        </div>
      </div>, document.body)}
      <ManualBookingModal
        open={manualBookingOpen}
        canBackdate={canBackdateBooking}
        cashierName={cashierName}
        onClose={() => setManualBookingOpen(false)}
        onCreated={(booking) =>
          showToast(
            "success",
            "Booking Created",
            booking?.venue === "outdoor_event" ? "Outdoor event saved for Admin review." :
            `${booking?.reference_code || booking?.id || "Manual booking"} was tagged to ${booking?.created_by_name || cashierName || "this account"}.`
          )
        }
        onError={(message) => showToast("error", "Booking Failed", message)}
        onWarning={(message) => showToast("warn", "Booking Email Not Sent", message)}
      />
      <BookingCalendarModal
        storeId={storeId}
        open={bookingCalendarOpen}
        quotationsOnly={quotationCalendarOnly}
        onClose={() => setBookingCalendarOpen(false)}
        onError={(message) => showToast("error", "Calendar Failed", message)}
        onAdvanceOrderTicket={handleAdvanceOrderTicket}
      />
      <BookingReminders storeId={storeId} enabled={Boolean(currentUserId && storeId)} />

      <ApkDownloadBanner
        manifestUrl="/app-updates/pos.json"
        storageKey="juja_pos_apk_download_dismissed"
        title="Download JUJA POS APK"
        description="Install the Android POS app for cashier use and self-hosted updates."
        className="mx-3 mt-3 rounded-2xl border border-cyan-100 bg-white px-4 py-3 text-slate-900 shadow-sm flex items-center justify-between gap-4 animate-in slide-in-from-top duration-300 sm:mx-4 lg:mx-6"
      />

      <div data-pos-workspace className="max-w-[1600px] mx-auto p-3 sm:p-4 lg:p-6 transition-all">
        {posMenuOpen && (
          <div className="fixed inset-0 z-[145] bg-slate-800/30 backdrop-blur-sm p-4 flex items-center justify-center" onClick={() => setPosMenuOpen(false)}>
              <div className="w-full max-w-sm rounded-2xl border border-rose-100 bg-white p-3 shadow-2xl" onClick={(e) => e.stopPropagation()}>
                <div className="rounded-xl bg-slate-300/78 border border-rose-100 px-3 py-2 mb-3">
                  <p className="text-[9px] font-semibold uppercase tracking-widest text-rose-400">Cashier</p>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[14px] font-black text-slate-800 truncate">{cashierName || "Operator"}</p>
                    <button
                      type="button"
                      onClick={signOut}
                      className="h-8 px-3 rounded-lg bg-white border border-rose-100 text-[10px] font-semibold uppercase tracking-wider text-rose-600"
                    >
                      Sign Out
                    </button>
                  </div>
                </div>

                <div className="mb-3 rounded-xl border border-cyan-100 bg-cyan-50/60 p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[9px] font-bold uppercase tracking-widest text-cyan-700">Customer online ordering</p>
                      <p className="mt-0.5 truncate text-[11px] font-semibold text-slate-600">{currentStore?.name || currentStore?.store_name || "Current branch"}</p>
                    </div>
                    {storeOrderingStatusSaving && <RefreshCw size={14} className="shrink-0 animate-spin text-cyan-700" />}
                  </div>
                  <div className="grid grid-cols-3 gap-1 rounded-xl bg-white p-1 shadow-sm">
                    {STORE_ORDERING_STATUS_OPTIONS.map((option) => {
                      const active = normalizeStoreOrderingStatus(currentStore?.customer_ordering_status) === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          disabled={storeOrderingStatusSaving}
                          onClick={() => updateStoreOrderingStatus(option.value)}
                          title={option.description}
                          className={`h-9 rounded-lg text-[10px] font-black uppercase tracking-wider transition disabled:cursor-wait disabled:opacity-60 ${
                            active
                              ? option.value === "open"
                                ? "bg-emerald-500 text-white"
                                : option.value === "busy"
                                  ? "bg-amber-500 text-white"
                                  : "bg-red-500 text-white"
                              : "text-slate-500 hover:bg-slate-100"
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {[
                    ["receipts", "Receipts"],
                    ["shift", "Shift"],
                    ["items", "Items"],
                    ["recipes", "Recipes"],
                    ["inventory", "Inventory"],
                    ["settings", "Settings"],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => openManagement(key)}
                      className={`h-10 rounded-xl border text-xs font-semibold uppercase tracking-wider ${
                        managementView === key
                          ? "border-rose-300 bg-slate-200/50 text-[#FC687D]"
                          : "border-slate-200 bg-white text-slate-600"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setPosMenuOpen(false);
                      setQuotationCalendarOnly(false);
                      setBookingCalendarOpen(true);
                    }}
                    className="h-10 rounded-xl border border-slate-200 bg-white text-xs font-semibold uppercase tracking-wider text-slate-600"
                  >
                    Calendar
                  </button>
                  <button type="button" onClick={() => {
                    setPosMenuOpen(false);
                    setQuotationCalendarOnly(true);
                    setBookingCalendarOpen(true);
                  }} className="h-10 rounded-xl border border-slate-200 bg-white text-xs font-semibold uppercase tracking-wider text-slate-600">
                    Quotations
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPosMenuOpen(false);
                      setManualBookingOpen(true);
                    }}
                    className="h-10 rounded-xl border border-rose-200 bg-rose-50 text-xs font-semibold uppercase tracking-wider text-[#FC687D]"
                  >
                    Manual Booking
                  </button>
                  <button type="button" disabled={!storeId || shiftStatus !== "open"} onClick={() => { setPosMenuOpen(false); setGcPurchaseOpen(true); }} className="h-10 rounded-xl border border-rose-200 bg-rose-50 text-xs font-semibold uppercase tracking-wider text-[#FC687D] disabled:opacity-40">Sell e-GCs</button>
                  <button
                    type="button"
                    onClick={() => {
                      setPosMenuOpen(false);
                      openShiftCashModal("breakdown");
                    }}
                    className="h-10 rounded-xl border border-slate-200 bg-white text-xs font-semibold uppercase tracking-wider text-slate-600"
                  >
                    Cash Breakdown
                  </button>
                </div>
                <button type="button" onClick={() => setPosMenuOpen(false)} className="w-full mt-3 h-10 rounded-xl border border-slate-200 bg-white text-xs font-black uppercase tracking-wider text-slate-500">
                  Close
                </button>
              </div>
          </div>
        )}

        {managementOpen && (
          <div className="fixed inset-0 z-[140] bg-slate-950/45 backdrop-blur-sm p-3 sm:p-6 flex items-center justify-center" onClick={() => setManagementOpen(false)}>
            <div data-pos-management={managementView} className={`flex w-full ${managementView === "inventory" ? "max-w-[1600px]" : "max-w-5xl"} max-h-[calc(100vh-1.5rem)] sm:max-h-[calc(100vh-3rem)] flex-col rounded-2xl border border-rose-100 bg-white p-4 shadow-2xl`} onClick={(e) => e.stopPropagation()}>
          <div className="shrink-0 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-rose-50 pb-3 mb-3">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-[#FC687D]">POS Control</p>
              <h2 className="text-md font-black text-slate-800">
                {managementView === "receipts" ? "Receipts" : managementView === "shift" ? "Shift" : managementView === "items" ? "Items" : managementView === "recipes" ? "Recipes" : managementView === "inventory" ? "Inventory" : "Settings"}
              </h2>
            </div>
            <div className="flex items-center gap-2">
              {(managementView === "receipts" || managementView === "shift") && (
                <button type="button" onClick={() => fetchReceiptLogs({ force: true })} className="h-9 px-3 rounded-xl bg-rose-50 border border-rose-100 text-[10px] font-semibold uppercase tracking-wider text-[#FC687D]">
                  Refresh
                </button>
              )}
              <button type="button" onClick={() => setManagementOpen(false)} className="w-9 h-9 rounded-full bg-slate-50 hover:bg-slate-100 flex items-center justify-center text-slate-500 font-semibold">
                X
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {managementView === "inventory" && <PosInventoryManager initialStoreId={storeId} />}
          {managementView === "receipts" && (
            <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-4">
              <div className="space-y-2 max-h-200 overflow-y-auto pr-">
                
                {receiptRows.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-4 text-xs font-semibold text-slate-400">No receipts found.</div>
                ) : receiptRowsWithDaySeparators.map((entry) => {
                  if (entry.type === "day") {
                    return (
                      <div key={entry.key} className="sticky top-0 z-10 flex items-center gap-2 bg-white/95 py-1.5 backdrop-blur">
                        <span className="h-px flex-1 bg-slate-200" />
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.18em] text-slate-500">
                          {entry.label}
                        </span>
                        <span className="h-px flex-1 bg-slate-200" />
                      </div>
                    );
                  }

                  const r = entry.row;
                  return (
                    <button
                      key={entry.key}
                      type="button"
                      onClick={() => setSelectedReceiptNumber(r.receipt_number)}
                      className={`w-full rounded-xl border p-3 text-left transition ${
                        selectedReceipt?.receipt_number === r.receipt_number ? "border-rose-300 bg-rose-50" : "border-slate-100 bg-white hover:bg-slate-50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[12px] font-bold text-slate-800 truncate">{r.receipt_number}</p>
                        <span className="text-[12px] font-semibold text-[#FC687D]">{peso2(r.source_metadata?.reservation_excess_refund ? reservationReceiptNet(r) : r.total_collected || r.net_sales || 0)}</span>
                      </div>
                      <p className="text-[10px] font-semibold italic text-slate-400 truncate">
                        {r.date || ""} · {r.payment_type || "Other"} · {r.status || "Closed"}
                      </p>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-xl border border-slate-100 bg-slate-50 p-3 min-h-56">
                {!selectedReceipt ? (
                  <p className="text-xs font-semibold text-slate-400">Select a receipt to see details.</p>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <h3 className="text-base font-black text-slate-800">{selectedReceipt.receipt_number}</h3>
                        <p className="text-xs font-semibold text-slate-500">{bookingReceiptLabel(selectedReceipt)}</p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => reprintReceipt(selectedReceipt)}
                          disabled={reprintingReceipt}
                          className="h-9 px-3 rounded-xl bg-cyan-50 border border-cyan-100 text-[10px] font-bold uppercase tracking-wider text-cyan-700 disabled:opacity-60"
                        >
                          {reprintingReceipt ? "Reprinting..." : "Reprint Receipt"}
                        </button>
                        <button
                          type="button"
                          onClick={() => reprintOrderSlipForReceipt(selectedReceipt)}
                          disabled={reprintingOrderSlip}
                          className="h-9 px-3 rounded-xl bg-cyan-50 border border-cyan-100 text-[10px] font-bold uppercase tracking-wider text-cyan-700 disabled:opacity-60"
                        >
                          {reprintingOrderSlip ? "Printing Slip..." : "Reprint Order Slip"}
                        </button>
                        <button
                          type="button"
                          onClick={() => reprintCupLabelsForReceipt(selectedReceipt)}
                          disabled={reprintingCupLabel || selectedReceiptItems.length === 0}
                          className="h-9 px-3 rounded-xl bg-cyan-50 border border-cyan-100 text-[10px] font-bold uppercase tracking-wider text-cyan-700 disabled:opacity-60"
                        >
                          {reprintingCupLabel ? "Printing Labels..." : "Reprint Cup Labels"}
                        </button>
                        <button type="button" onClick={() => refundTicket(selectedReceipt)} className="h-9 px-3 rounded-xl bg-red-50 border border-red-100 text-[10px] font-bold uppercase tracking-wider text-red-600">
                          Refund Ticket
                        </button>
                        {selectedReceipt.source !== "web_order" && !/refund|void/i.test(selectedReceipt.status || "") && <button type="button" onClick={() => setChargedDiningReceipt(selectedReceipt)}
                          className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-[10px] font-bold uppercase tracking-wider text-slate-700">Change Dining Option</button>}
                      </div>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-xs">
                      <div className="rounded-lg bg-white border border-slate-100 p-2">
                        <span className="block text-[9px] font-bold uppercase text-slate-400">Customer</span>
                        <b className="block truncate">{selectedReceipt.customer_name || "Walk-in"}</b>
                        {selectedReceipt.customer_code && <span className="block text-[10px] font-semibold text-slate-500 truncate">{selectedReceipt.customer_code}</span>}
                      </div>
                      <div className="rounded-lg bg-white border border-slate-100 p-2"><span className="block text-[9px] font-bold uppercase text-slate-400">Gross</span><b>{peso2(selectedReceipt.gross_sales || 0)}</b></div>
                      <div className="rounded-lg bg-white border border-slate-100 p-2"><span className="block text-[9px] font-bold uppercase text-slate-400">Discount</span><b>{peso2(selectedReceipt.discounts || 0)}</b></div>
                      <div className="rounded-lg bg-white border border-slate-100 p-2"><span className="block text-[9px] font-bold uppercase text-slate-400">Net</span><b>{peso2(reservationReceiptNet(selectedReceipt))}</b></div>
                      <div className="rounded-lg bg-white border border-slate-100 p-2"><span className="block text-[9px] font-bold uppercase text-slate-400">Payment</span><b>{selectedReceipt.payment_type || "-"}</b></div>
                    </div>
                    <div className="space-y-2">
                      {selectedReceiptItems.map((row, idx) => {
                        const rowRefunded = String(selectedReceipt.status || "").toLowerCase() === "refunded" || row.refunded_at || String(row.status || "").toLowerCase().includes("refund");
                        return (
                          <div key={`${row.receipt_number}-${row.item}-${idx}`} className={`flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between rounded-xl border p-2 ${rowRefunded ? "border-red-100 bg-red-50" : "border-slate-100 bg-white"}`}>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className={`text-[14px] font-bold uppercase ${rowRefunded ? "text-red-700 line-through" : "text-slate-800"}`}>{row.item}</p>
                                {rowRefunded && (
                                  <span className="rounded-full border border-red-200 bg-white px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-red-600">
                                    Refunded
                                  </span>
                                )}
                              </div>
                              {receiptItemDisplayLines(row).map((line, lineIdx) => (
                                <p key={`${row.receipt_number}-${row.item}-${idx}-option-${lineIdx}`} className={`mt-0.5 text-[15px] font-medium ${rowRefunded ? "text-red-500 line-through" : "text-slate-600"}`}>
                                  {line}
                                </p>
                              ))}
                              <p className="text-[12px] font-semibold italic text-slate-400">Qty {row.quantity} · {peso2(row.net_sales || row.gross_sales || 0)} · {rowRefunded ? "Refunded" : row.status || "Closed"}</p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {managementView === "shift" && (
            <div className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-4 space-y-3">
                <h3 className="text-sm font-black text-slate-800">Cash Drawer</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button type="button" onClick={printXReading} disabled={xReadingBusy || shiftStatus !== "open"}
                    className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 disabled:opacity-40">{xReadingBusy ? "Printing X-Reading…" : "Print X-Reading"}</button>
                  <button type="button" disabled={xReadingBusy} onClick={() => openShiftCashModal(shiftStatus === "open" ? "close" : "open")} className="h-10 rounded-xl bg-[#FC687D] text-white text-[10px] font-black uppercase tracking-wider">{shiftStatus === "open" ? "Close Shift" : "Open Shift"}</button>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
                  <label className="block text-[9px] font-black uppercase tracking-[0.2em] text-slate-500">Reprint close shift report</label>
                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2">
                    <select
                      value={selectedShiftReportRecord?.id || ""}
                      onChange={(e) => setSelectedShiftReportId(e.target.value)}
                      className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-800 outline-none focus:border-cyan-300 focus:ring-2 focus:ring-cyan-100"
                    >
                      {closedShiftReportRecords.length === 0 ? (
                        <option value="">No closed shifts found</option>
                      ) : closedShiftReportRecords.map((record) => {
                        const mode = getShiftRecordMode(record).includes("end_day") ? "End day" : "Close shift";
                        const total = peso2(record.cash_total || 0);
                        return (
                          <option key={record.id} value={record.id}>
                            {mode} - {formatReceiptDateTime(record.created_at)} - {total}
                          </option>
                        );
                      })}
                    </select>
                    <button
                      type="button"
                      onClick={() => reprintCloseShiftReport()}
                      disabled={!selectedShiftReportRecord}
                      className="h-10 rounded-xl border border-cyan-100 bg-cyan-50 px-4 text-[10px] font-black uppercase tracking-wider text-cyan-800 transition hover:bg-cyan-100 disabled:cursor-not-allowed disabled:border-slate-100 disabled:bg-slate-100 disabled:text-slate-400"
                    >
                      Reprint
                    </button>
                  </div>
                </div>
                <div className="flex justify-between rounded-lg bg-white border border-slate-100 p-2 text-xs font-bold">
                  <span className="text-slate-500">Starting Cash</span><span>{peso2(startingCash || 0)}</span>
                </div>
                {[
                  ["Cash payments", shiftSummary.cashPayments],
                  ["e-GC cash collected", shiftSummary.gcCashCollected],
                  ["Reservation QRPH collected", reservationQrphCollected(shiftSummary)],
                  ["Reservation cash collected", shiftSummary.reservationCashCollected],
                  ["Cash refunds", shiftSummary.cashRefunds],
                  ["Expected cash amount", shiftSummary.expectedCash],
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between rounded-lg bg-white border border-slate-100 p-2 text-xs font-bold">
                    <span className="text-slate-500">{label}</span><span>{peso2(value)}</span>
                  </div>
                ))}
              </div>

              <div className="rounded-xl border border-slate-100 bg-slate-50 p-4 space-y-3">
                <h3 className="text-sm font-black text-slate-800">Sales Summary</h3>
                {[
                  ["Gross sales", shiftSummary.grossSales],
                  ["Refunds", shiftSummary.refunds],
                  ["Discounts", shiftSummary.discounts],
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between rounded-lg bg-white border border-slate-100 p-2 text-xs font-bold">
                    <span className="text-slate-500">{label}</span>
                    <span className={label === "Refunds" || label === "Discounts" ? "text-rose-600" : "text-slate-900"}>
                      {peso2(value)}
                    </span>
                  </div>
                ))}
                {shiftSummary.discountBreakdown.map((entry) => (
                  <div key={entry.label} className="flex justify-between px-3 text-[11px] font-semibold text-slate-500">
                    <span>↳ {entry.label}</span><span>{peso2(entry.amount)}</span>
                  </div>
                ))}
                <div className="flex justify-between rounded-lg bg-white border border-slate-100 p-2 text-xs font-bold">
                  <span className="text-slate-500">Net sales</span><span className="text-cyan-700">{peso2(shiftSummary.netSales)}</span>
                </div>
                <div className="border-t border-slate-200" />
                {Object.entries(shiftSummary.payments).map(([label, value]) => (
                  <div key={label} className="flex justify-between rounded-lg bg-white border border-slate-100 p-2 text-xs font-bold">
                    <span className="text-slate-500">{label}</span><span>{peso2(value)}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50 p-4">
              <h3 className="text-sm font-black text-slate-800 mb-3">Today&apos;s Sales Breakdown</h3>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px] text-xs">
                  <thead>
                    <tr className="text-left text-slate-400 uppercase tracking-wider">
                      <th className="py-2">Time</th>
                      <th>Receipt</th>
                      <th>Payment</th>
                      <th>Dining</th>
                      <th>Status</th>
                      <th className="text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shiftSalesRows.length === 0 ? (
                      <tr><td colSpan="6" className="py-5 text-center text-slate-400 font-semibold">No sales loaded for today.</td></tr>
                    ) : shiftSalesRows.map((row) => (
                      <tr key={row.receipt} className="border-t border-slate-100 text-slate-700 font-semibold">
                        <td className="py-2">{row.time}</td>
                        <td>{String(row.receipt).slice(0, 8)}</td>
                        <td>{row.payment}</td>
                        <td>{row.dining}</td>
                        <td>{row.status}</td>
                        <td className="text-right font-black">{peso2(row.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            </div>
          )}

          {managementView === "items" && (
            <div data-pos-item-manager className="space-y-2">
              <div className="pos-item-manager-tabs grid grid-cols-2 gap-2 rounded-xl bg-rose-50 border border-rose-100 p-1">
                {[
                  ["items", "Items"],
                  ["optionGroups", "Option Groups"],
                ].map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setItemsManagementTab(key)}
                    className={`h-9 rounded-lg text-xs font-black uppercase tracking-wider ${itemsManagementTab === key ? "bg-[#FC687D] text-white" : "text-rose-700"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="pos-items-toolbar flex items-center gap-3">
                <label className="min-w-0 flex-1">
                  <span className="sr-only">{itemsManagementTab === "items" ? "Search menu items" : "Search option groups"}</span>
                  <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3">
                    <Search size={18} className="shrink-0 text-slate-500" />
                    <input type="search" value={itemsManagementSearch}
                      onChange={event => setItemsManagementSearch(event.target.value)}
                      placeholder={itemsManagementTab === "items" ? "Search by item or category" : "Search by group or option"}
                      className="min-w-0 flex-1 bg-transparent font-semibold text-slate-800 outline-none" />
                  </div>
                </label>
                <p role="status" className="sr-only">
                  {itemsUnavailableOnly ? "Showing unavailable only" : "Showing all availability statuses"}
                </p>
                <button type="button" role="switch" aria-checked={itemsUnavailableOnly}
                  aria-label="Unavailable only" onClick={() => setItemsUnavailableOnly(value => !value)}
                  className="pos-unavailable-filter inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-slate-300 bg-white px-3 py-2 text-base font-bold text-slate-800">
                  <span aria-hidden="true" className={`flex h-7 w-12 items-center rounded-full p-1 ${itemsUnavailableOnly ? "justify-end bg-slate-800" : "justify-start bg-slate-400"}`}><span className="h-5 w-5 rounded-full bg-white" /></span>
                  Unavailable only
                </button>
              </div>

              {itemsManagementTab === "items" ? (
                <div className="pos-availability-layout">
                  <AvailabilityCategoryNav
                    groups={itemsByManagementCategory.map(group => ({ key: group.name, label: group.name, count: group.rows.length }))}
                    selected={activeItemsManagementCategory} onSelect={setItemsManagementCategory} />
                  <div className="pos-availability-list space-y-2 max-h-80 overflow-y-auto pr-1">
                    {itemsByManagementCategory.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-200 p-4 text-xs font-semibold text-slate-400">
                        {itemsUnavailableOnly ? (itemsManagementSearch.trim() ? "No unavailable items match your search." : "No unavailable items. All items are available.") : itemsManagementSearch.trim() ? "No menu items match your search." : "No items found."}
                      </div>
                    ) : displayedManagementCategories.map((category) => (
                      <div key={category.name} className="space-y-2">
                        <div className="pos-availability-category sticky top-0 z-10 rounded-lg bg-rose-50 px-3 py-2 text-[10px] font-black uppercase tracking-wider text-rose-700">
                          {category.name}
                        </div>
                        {category.rows.map((item) => (
                          <div key={item.id} className="pos-availability-card rounded-xl border border-slate-100 bg-slate-50 p-3">
                            <div className="pos-availability-row flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-800 truncate">{item.name}</p>
                              </div>
                              <AvailabilityToggle available={item.item_stock_is_available !== false} busy={availabilityBusy} disabled={!assignedAvailabilityStoreId} name={item.name} onChange={() => toggleMenuItemAvailability(item)} />
                            </div>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="pos-availability-layout">
                  <AvailabilityCategoryNav label="Option groups" allLabel="All groups"
                    groups={displayedOptionSelectionGroups.map(group => ({ key: group.groupName, label: group.groupName, count: group.options.length }))}
                    selected={activeOptionsManagementGroup} onSelect={setOptionsManagementGroup} />
                <div className="pos-availability-list space-y-2 max-h-96 overflow-y-auto pr-1">
                  {displayedOptionSelectionGroups.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-200 p-4 text-xs font-semibold text-slate-400">{itemsUnavailableOnly ? "No unavailable option selections." : "No option selections found."}</div>
                  ) : displayedManagementOptions.map((group) => (
                    <div key={group.groupName} className="pos-option-group-card rounded-xl border border-slate-100 bg-slate-50 p-3 space-y-2">
                      <div>
                        <p className="text-xs font-black text-slate-800 truncate">{group.groupName}</p>
                        <p className="text-[10px] font-semibold text-slate-400">{group.options.length} option selection(s)</p>
                      </div>
                      {group.options.map((option) => (
                        <div key={option.key} className="pos-availability-row flex items-center justify-between gap-3 rounded-lg border border-white bg-white p-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-700 truncate">{option.optionName}</p>
                            <p className="text-[10px] font-semibold text-slate-400">{option.count} item link(s)</p>
                          </div>
                          <AvailabilityToggle available={option.enabled} busy={availabilityBusy} disabled={!assignedAvailabilityStoreId} name={option.optionName} scope="This branch" onChange={() => toggleOptionSelectionAvailability(option.groupName, option.optionName)} />
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
                </div>
              )}
            </div>
          )}

          {managementView === "recipes" && (
            <div className="space-y-4">
              <div className="rounded-xl border border-cyan-100 bg-cyan-50/50 p-4">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-[0.18em] text-cyan-700">Inventory Recipes</p>
                    <h3 className="text-sm font-black text-slate-900">Recipe Reference</h3>
                    <p className="mt-1 text-[11px] font-semibold leading-4 text-slate-500">
                      View-only recipe list using Admin Inventory recipes and common-name stock.
                    </p>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2 lg:min-w-[520px]">
                    <label className="space-y-1">
                      <span className="text-[9px] font-black uppercase tracking-widest text-slate-500">Search Menu Items</span>
                      <div className="flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3">
                        <Search size={14} className="text-slate-400" />
                        <input
                          value={recipeMenuSearch}
                          onChange={(e) => setRecipeMenuSearch(e.target.value)}
                          className="h-full w-full bg-transparent text-xs font-semibold text-slate-800 outline-none"
                          placeholder="Search all categories"
                        />
                      </div>
                    </label>
                    <label className="space-y-1">
                      <span className="text-[9px] font-black uppercase tracking-widest text-slate-500">Category</span>
                      <select
                        value={recipeCategoryFilter}
                        onChange={(e) => setRecipeCategoryFilter(e.target.value)}
                        className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 outline-none"
                      >
                        <option value="all">All categories</option>
                        {recipeCategoryOptions.map((category) => (
                          <option key={category} value={category}>{category}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>
              </div>

              <div className="space-y-5">
                {recipeMenuItemsByCategory.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-4 text-xs font-semibold text-slate-400">
                    No menu items found for this recipe filter.
                  </div>
                ) : recipeMenuItemsByCategory.map((group) => (
                  <section key={group.name} className="space-y-3">
                    <div className="flex items-center gap-3">
                      <h4 className="text-[10px] font-black uppercase tracking-[0.18em] text-slate-600">{group.name}</h4>
                      <div className="h-px flex-1 bg-slate-200" />
                    </div>
                    <div className="grid gap-3 lg:grid-cols-2">
                      {group.rows.map((menu) => {
                        const menuRecipes = recipesByMenuItem.get(String(menu.id)) || [];
                        return (
                          <div key={menu.id} className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="truncate text-xs font-black text-slate-900">{menu.name}</p>
                                <p className="text-[10px] font-semibold text-slate-400">{menu.category || "Uncategorized"}</p>
                              </div>
                              <span className="shrink-0 rounded-full bg-white px-2 py-1 text-[9px] font-black uppercase tracking-wider text-slate-500">
                                {menuRecipes.length} item(s)
                              </span>
                            </div>
                            <div className="mt-3 space-y-2">
                              {menuRecipes.length ? menuRecipes.map((row) => (
                                <div key={row.id} className="flex items-center justify-between gap-3 rounded-lg border border-white bg-white p-2 text-xs">
                                  <div className="min-w-0">
                                    <p className="truncate font-semibold text-slate-800">{getRecipeIngredientName(row)}</p>
                                    <p className="text-[10px] font-semibold text-slate-400">Available: {getRecipeIngredientStock(row)}</p>
                                  </div>
                                  <span className="shrink-0 rounded-full bg-cyan-50 px-2 py-1 text-[10px] font-black text-cyan-700">
                                    {Number(row.quantity_required || 0).toLocaleString("en-PH", { maximumFractionDigits: 3 })} {normalizeUnit(row.unit || "")}
                                  </span>
                                </div>
                              )) : (
                                <p className="rounded-lg border border-amber-100 bg-amber-50 p-3 text-[11px] font-semibold text-amber-700">
                                  No recipe set. POS checkout can continue, but inventory deduction will be skipped for this menu item.
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          )}

          {managementView === "settings" && (
            <div className="mx-auto overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-col gap-3 bg-slate-700 px-4 py-4 text-white sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-bold">Printer setup</p>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-200">Receipt, order slip, and cup label printers</p>
                </div>
                <button type="button" onClick={savePrinterSettings} className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-white px-4 text-xs font-bold uppercase tracking-wider text-slate-800 shadow-sm transition hover:bg-cyan-50">
                  <Save size={15} />
                  Save All
                </button>
              </div>

              <div className="border-b border-slate-200 bg-slate-50 px-4 py-1">
                <PrinterSwitch label="Print kitchen order slips" checked={!!receiptSettings?.print_kitchen_order_slips} onChange={updateKitchenOrderSlipSetting} />
                <PrinterSwitch label="Automatically print receipt" checked={!!receiptSettings?.auto_print} onChange={updateAutoPrintSetting} />
              </div>

              <div className="grid gap-4 px-4 py-5 lg:grid-cols-3">
                {Object.entries(PRINTER_ROLE_LABELS).map(([role, label]) => {
                  const form = printerForm?.[role] || createPrinterProfile(role);
                  return <PrinterSetupCard key={role} role={role} label={label} form={form} saved={printerConfig?.[role]}
                    onUpdate={patch => updatePrinterProfile(role, patch)}
                    onModelChange={model => updatePrinterModel(role, model)}
                    onChoose={() => selectBluetoothPrinterDevice(role)} onReconnect={() => reconnectPrinter(role)}
                    onTest={() => printPrinterTest(role)} onReset={() => resetPrinterProfile(role)}
                    onDelete={() => deletePrinterSettings(role)}
                    onUuidDefaults={() => updatePrinterProfile(role, printerUuidDefaultsForModel(role, form.model))} />;
                })}
              </div>
            </div>
          )}
          </div>
            </div>
          </div>
        )}

        {/* MAIN TERMINAL RESPONSIVE GRID LAYOUT FLOW */}
        <div data-pos-selling-grid className="grid grid-cols-1 lg:grid-cols-[1fr_360px] xl:grid-cols-[1fr_380px] gap-4 lg:gap-5 items-start">
          
          {/* CATALOG AND MENU SHELF VIEW PANELS */}
          <div data-pos-catalog className="bg-white rounded-2xl border border-rose-100 p-4 shadow-sm space-y-4">
            
            {/* Catalog Controller Sorting filters bars */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-50 pb-3">
              <label className="relative w-full sm:w-80">
                <span className="sr-only">Category</span>
                <select
                  value={activeCategory}
                  onChange={(e) => setActiveCategory(e.target.value)}
                  className="h-12 w-full appearance-none rounded-xl border border-slate-200 bg-slate-50 px-4 pr-9 text-[14px] font-bold text-slate-700 outline-none transition focus:border-rose-200 focus:bg-white"
                >
                  <option value="">Featured Menu Items</option>
                  {categories.filter((cat) => isMenuVisibleOn(cat, "pos")).map((cat) => (
                    <option key={cat.id || cat.name} value={cat.name}>
                      {cat.name}
                    </option>
                  ))}
                </select>
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-500">▼</span>
              </label>
              
              <div className="relative w-full sm:w-100">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-xs">🔍</span>
                <input
                  value={menuSearch}
                  onChange={(e) => setMenuSearch(e.target.value)}
                  placeholder="Search catalogue items..."
                  className="w-full pl-9 pr-4 py-4 bg-slate-50 rounded-xl text-[12px] font-semibold text-slate-700 outline-none border border-slate-200 focus:bg-white focus:border-rose-200 transition"
                />
              </div>
              <button
                type="button"
                onClick={refreshPosNow}
                disabled={!storeId || manualRefreshing}
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-cyan-100 bg-cyan-50 px-4 text-[11px] font-black uppercase tracking-wider text-cyan-800 shadow-sm transition hover:-translate-y-0.5 hover:border-cyan-200 hover:bg-white hover:shadow-md active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                title="Refresh POS data"
              >
                <RefreshCw size={15} className={manualRefreshing ? "animate-spin" : ""} />
                Refresh
              </button>
            </div>

            {/* Product tile grid with category dropdown selection */}
            {loading ? (
              <div className="py-24 text-center"><div className="w-8 h-8 border-4 border-rose-200 border-t-[#FC687D] animate-spin rounded-full mx-auto" /></div>
            ) : (
              <div data-pos-products className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-4 gap-3 max-h-[calc(100vh-190px)] overflow-y-auto pr-1">
                  {visibleMenuItems.length === 0 ? (
                    <div className="col-span-full rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-8 text-center text-xs font-semibold text-slate-500">
                      {activeCategory ? "No available items found in this category." : "No featured menu items found."}
                    </div>
                  ) : visibleMenuItems.map((item) => {
                    const orderable = isItemOrderable(item);
                    return (
                      <button
                        key={item.id}
                        disabled={!orderable}
                        onClick={() => {
                          if (!orderable) return;
                          if (!requireOpenTicketShift()) return;
                          setSelectedItemForModal(item);
                        }}
                        className={`pos-menu-item group relative border rounded-xl p-2.5 text-left transition-all duration-200 flex flex-col h-full justify-between ${
                          orderable
                            ? "bg-white border-slate-100 hover:-translate-y-0.5 hover:border-rose-200 hover:shadow-md"
                            : "cursor-not-allowed border-slate-200 bg-slate-100 opacity-70 grayscale"
                        }`}
                      >
                        {!orderable && (
                          <span className="absolute left-2 top-2 z-10 rounded-full bg-slate-800 px-2 py-1 text-[9px] font-black uppercase tracking-wider text-white shadow-sm">
                            Unavailable
                          </span>
                        )}
                        <div className="w-full">
                          <div className="pos-menu-photo w-full aspect-square bg-[#FFF9FA] border border-rose-50/50 flex items-center justify-center overflow-hidden rounded-lg relative">
                            {item.image_url ? (
                              <img src={item.image_url} alt={item.name} className="w-full h-full object-cover p-1 group-hover:scale-102 transition" />
                            ) : (
                              <img src="/branding/juja-menu-fallback.png" alt="JUJA Brew & Bites" loading="lazy" className="h-full w-full bg-white !object-contain" />
                            )}
                          </div>
                          <div className="mt-2.5 px-0.5">                            
                            <div className="flex items-center gap-1.5">
                              <p className="pos-menu-name min-w-0 flex-1 text-[14px] font-bold leading-tight text-slate-800">{item.name}</p>
                              {item.channel_price_label && (
                                <span className="rounded-full bg-cyan-50 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wide text-cyan-800">
                                  {item.channel_price_label}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        <p className="text-[14px] font-semibold text-slate-800 mt-2 px-0.5 pt-2 border-t border-slate-50 w-full">
                          {item.is_variable_price ? "Variable Price" : `₱${Number(item.price || 0).toFixed(0)}`}
                        </p>
                      </button>
                    );
                  })}
              </div>
            )}
          </div>

          {/* SIDEBAR TICKET INTERACTION LAYER PANEL */}
          <div data-pos-ticket className="hidden lg:flex flex-col min-h-0 bg-white border border-rose-100 rounded-2xl p-3 shadow-sm sticky top-4 h-[calc(100dvh-2rem)] max-h-[calc(100dvh-2rem)] overflow-hidden">
            {kdsSyncError && <p role="alert" className="mb-3 rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-900">{kdsSyncError}</p>}
            <OfflineSyncNotice offline={isOfflineMode} pending={offlineQueueCount} syncing={offlineSyncing} error={offlineSyncError} onRetry={() => void syncOfflineCharges()} />
            <TicketPanel
              ticketLocked={shiftStatus !== "open"}
              onOpenShift={() => openShiftCashModal("open")}
              cart={cart}
              customers={customers}
              customerSearch={customerSearch}
              setCustomerSearch={setCustomerSearch}
              isCustListOpen={isCustListOpen}
              setIsCustListOpen={setIsCustListOpen}
              onSearchKeyDown={onSearchKeyDown}
              handleCodeInput={handleCodeInput}
              onOpenScanner={() => setScannerOpen(true)}
              diningOptions={diningOptions}
              diningOption={diningOption}
              setDiningOption={handleDiningChange}
              diningSelectionLocked={savedTableSelectionLocked}
              occupiedDiningOptionIds={occupiedDiningOptionIds}
              grabOrderNumber={grabOrderNumber}
              setGrabOrderNumber={setGrabOrderNumber}
              showGrabOrderNumber={requiresDiningReference && !activeWebOrderId && !isVipBooking}
              bookingControl={!activeWebOrderId ? bookingControl : null}
              diningReferenceLabel={diningReferenceLabel}
              diningReferencePrefix={diningReferencePrefix}
              diningReferencePlaceholder={diningReferencePlaceholder}
              diningReferenceAllowSpaces={isVipRoomDiningOption}
              subtotal={totalDue}
              ticketTitle={ticketTitle}
              ticketSubtitle={ticketSubtitle}
              attachedCustomer={attachedCustomer}
              onRemoveCustomer={removeAttachedCustomer}
              onChangeCustomer={prepareCustomerChange}
              onViewCustomer={() => setCustomerDetailsOpen(true)}
              appliedVoucher={appliedVoucher}
              discountRules={orderDiscountRules}
              appliedDiscount={appliedDiscount}
              onApplyDiscount={handleApplyOrderDiscount}
              onRemoveDiscount={() => setAppliedDiscount(null)}
              onOpenVouchers={async () => {
                if (!attachedCustomer?.id) return showToast("error", "Attach Customer", "Scan/select a customer first.");
                const v = await fetchActiveVouchers(attachedCustomer.id);
                setVoucherModalOpen(true);
                if (v.length === 0) showToast("info", "No Vouchers", "No active vouchers for this customer.");
              }}
              onRemoveVoucher={removeAppliedVoucher}
              onApplyVoucherToLine={openVoucherPickerForLine}
              onClear={() => setConfirmOpen(true)}
              onCharge={handleChargeOrder}
              onSave={handleSaveTicket}
              onPrintBill={handlePrintBill}
              onVoidLiveTicket={handleVoidCurrentTicket}
              onOpenWebOrdersModal={openAcceptedWebOrders}
              onOpenSavedTicketsModal={async () => {
                await fetchSavedTickets(storeId);
                setSavedMode("resume");
                setSavedOpen(true);
              }}
              onOpenPosMenu={() => setPosMenuOpen(true)}
              pendingCount={pendingCount}
              charging={charging}
              savingTicket={savingTicket}
              voucherTargetCartItemId={voucherTargetCartItemId}
              splitMode={splitMode}
              splitSelected={splitSelected}
              onToggleSplit={toggleSplit}
              onMoveToNewTicket={moveToNewTicketPickType}
              onMoveToSaved={openMoveToSaved}
              moving={moving}
              onCartItemClick={(line, idx) => {
                if (splitMode) { toggleSplitSelect(line.cartItemId); return; }
                setVoucherTargetCartItemId(line.cartItemId);
                const base = items.find((i) => i.id === line.id) || null;
                if (!base) return;
                setSelectedItemForModal({ ...itemForActiveChannel(base), editData: line, editIndex: idx });
              }}
              onRemoveCartItem={removeCartItemAt}
            />
          </div>
        </div>
      </div>

      {/* MOBILE HUD INTERFACE BOTTOM FLOATING TRIGGER ACTION LAYER FOOTER */}
      <div data-pos-mobile-cart className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-rose-950 text-white shadow-[0_-8px_30px_rgba(252,104,125,0.22)] px-4 py-3 pb-safe border-t border-rose-800">
        <button
          onClick={() => setTicketDrawerOpen(true)}
          className="w-full h-12 bg-[#FC687D] hover:bg-rose-500 rounded-xl px-4 flex items-center justify-between transition shadow-md active:scale-[0.99]"
        >
          <div className="flex items-center gap-2.5">
            <span className="w-7 h-7 rounded-lg bg-white/20 flex items-center justify-center text-xs font-black">{itemCount}</span>
            <div className="text-left leading-tight">
              <p className="text-[10px] uppercase font-bold tracking-wider text-rose-100">Review Ticket Balance</p>
              <p className="text-sm font-black">{peso2(totalDue)}</p>
            </div>
          </div>
          <span className="text-xs font-bold uppercase tracking-wider bg-black/10 px-2.5 py-1 rounded-lg">View Cart 🛒</span>
        </button>
      </div>

      {/* MOBILE DRILLDOWN OVERLAY SLIDEUP DRAWER FOR TOUCH DEVICES */}
      {ticketDrawerOpen && (
        <div data-pos-mobile-drawer className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end lg:hidden animate-in fade-in duration-200" onClick={() => setTicketDrawerOpen(false)}>
          <div className="w-full h-[85dvh] max-h-[85dvh] bg-white rounded-t-[2rem] p-4 pb-safe overflow-hidden shadow-2xl animate-in slide-in-from-bottom duration-300 flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between pb-2 mb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <span className="text-lg">🛒</span>
                <h3 className="font-black text-slate-800 text-base">Active Order Ticket</h3>
              </div>
              <button
                onClick={() => setTicketDrawerOpen(false)}
                className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center font-bold text-slate-400"
              >
                ✕
              </button>
            </div>
            
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {kdsSyncError && <p role="alert" className="mb-3 rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-900">{kdsSyncError}</p>}
              <OfflineSyncNotice offline={isOfflineMode} pending={offlineQueueCount} syncing={offlineSyncing} error={offlineSyncError} onRetry={() => void syncOfflineCharges()} />
              <TicketPanel
                ticketLocked={shiftStatus !== "open"}
                onOpenShift={() => openShiftCashModal("open")}
                cart={cart}
                customers={customers}
                customerSearch={customerSearch}
                setCustomerSearch={setCustomerSearch}
                isCustListOpen={isCustListOpen}
                setIsCustListOpen={setIsCustListOpen}
                onSearchKeyDown={onSearchKeyDown}
                handleCodeInput={handleCodeInput}
                onOpenScanner={() => setScannerOpen(true)}
                diningOptions={diningOptions}
                diningOption={diningOption}
                setDiningOption={handleDiningChange}
                diningSelectionLocked={savedTableSelectionLocked}
                occupiedDiningOptionIds={occupiedDiningOptionIds}
                grabOrderNumber={grabOrderNumber}
                setGrabOrderNumber={setGrabOrderNumber}
                showGrabOrderNumber={requiresDiningReference && !activeWebOrderId && !isVipBooking}
              bookingControl={!activeWebOrderId ? bookingControl : null}
                diningReferenceLabel={diningReferenceLabel}
                diningReferencePrefix={diningReferencePrefix}
                diningReferencePlaceholder={diningReferencePlaceholder}
                diningReferenceAllowSpaces={isVipRoomDiningOption}
                subtotal={totalDue}
                ticketTitle={ticketTitle}
                ticketSubtitle={ticketSubtitle}
                attachedCustomer={attachedCustomer}
                onRemoveCustomer={removeAttachedCustomer}
                onChangeCustomer={prepareCustomerChange}
                onViewCustomer={() => setCustomerDetailsOpen(true)}
                appliedVoucher={appliedVoucher}
                discountRules={orderDiscountRules}
                appliedDiscount={appliedDiscount}
                onApplyDiscount={handleApplyOrderDiscount}
                onRemoveDiscount={() => setAppliedDiscount(null)}
                onOpenVouchers={async () => {
                  if (!attachedCustomer?.id) return showToast("error", "Attach Customer", "Scan/select a customer first.");
                  const v = await fetchActiveVouchers(attachedCustomer.id);
                  setVoucherModalOpen(true);
                  if (v.length === 0) showToast("info", "No Vouchers", "No active vouchers for this customer.");
                }}
                onRemoveVoucher={removeAppliedVoucher}
                onApplyVoucherToLine={openVoucherPickerForLine}
                onClear={() => setConfirmOpen(true)}
                onCharge={handleChargeOrder}
                onSave={handleSaveTicket}
                onPrintBill={handlePrintBill}
                onVoidLiveTicket={handleVoidCurrentTicket}
                onOpenWebOrdersModal={openAcceptedWebOrders}
                onOpenSavedTicketsModal={async () => {
                  await fetchSavedTickets(storeId);
                  setSavedMode("resume");
                  setSavedOpen(true);
                }}
                onOpenPosMenu={() => setPosMenuOpen(true)}
                pendingCount={pendingCount}
                charging={charging}
                savingTicket={savingTicket}
                voucherTargetCartItemId={voucherTargetCartItemId}
                splitMode={splitMode}
                splitSelected={splitSelected}
                onToggleSplit={toggleSplit}
                onMoveToNewTicket={moveToNewTicketPickType}
                onMoveToSaved={openMoveToSaved}
                moving={moving}
                onCartItemClick={(line, idx) => {
                  if (splitMode) { toggleSplitSelect(line.cartItemId); return; }
                  setVoucherTargetCartItemId(line.cartItemId);
                  const base = items.find((i) => i.id === line.id) || null;
                  if (!base) return;
                  setSelectedItemForModal({ ...itemForActiveChannel(base), editData: line, editIndex: idx });
                }}
                onRemoveCartItem={removeCartItemAt}
                onCloseMobile={() => setTicketDrawerOpen(false)}
              />
            </div>
          </div>
        </div>
      )}

      {/* PORTALS LAYER MODAL SYSTEMS OVERLAYS */}
      <IncomingOrderModal 
        open={incomingOrderModalOpen} 
        order={incomingOrder} 
        onAccept={acceptIncomingWebOrder} 
        onReject={rejectIncomingWebOrder} 
      />
      <BarcodeScannerModal open={scannerOpen} onClose={() => setScannerOpen(false)} onResult={(txt) => handleCodeInput(txt)} />
      <CustomerAccountDetailsModal
        open={customerDetailsOpen && !!attachedCustomer}
        onClose={() => setCustomerDetailsOpen(false)}
        customer={attachedCustomer}
      />
      <SavedTicketsModal
        open={savedOpen}
        onClose={() => setSavedOpen(false)}
        tickets={savedTickets}
        bookingRows={confirmedBookings}
        onRefresh={fetchSavedTickets}
        auditLogs={savedTicketAuditLogs}
        auditLoading={savedTicketAuditLoading}
        onRefreshAudit={fetchSavedTicketAuditLogs}
        mode={savedMode}
        onSelect={(t) => {
          if (savedMode === "move") moveItemsToSavedTicket(t);
          else resumeTicket(t);
        }}
        onVoid={(t) => voidTicket(t.id)}
        onVoidItem={voidSavedTicketItem}
        onReprintOrderSlip={ticket => reprintSavedTicket(ticket, "slip")}
        onReprintCupLabels={ticket => reprintSavedTicket(ticket, "labels")}
        reprintingSavedTicket={reprintingSavedTicket}
      />
      <WebOrdersModal
        open={webOrdersOpen}
        onClose={() => setWebOrdersOpen(false)}
        orders={webOrders}
        onRefresh={fetchAcceptedWebOrders}
        onEdit={editAcceptedWebOrder}
        onReady={markWebOrderReady}
        onDelivered={openWebOrderCharge}
        onRemoveItem={removeAcceptedWebOrderItem}
        onChangeOrderType={changeAcceptedWebOrderType}
        changingOrderTypeId={changingWebOrderTypeId}
      />
      <DiningOptionModal
        open={diningOptionPickOpen}
        onClose={() => setDiningOptionPickOpen(false)}
        options={diningOptions}
        onPick={createNewTicketWithItems}
        occupiedOptionIds={occupiedDiningOptionIds}
      />
      <VouchersModal
        cart={cart}
        open={voucherModalOpen}
        onClose={() => setVoucherModalOpen(false)}
        vouchers={availableVouchers}
        appliedVoucher={selectedCartItem?.appliedVoucher || selectedCartItem?.applied_voucher || null}
        selectedCartItem={selectedCartItem}
        onApply={(v) => { applyVoucherToTicket(v); setVoucherModalOpen(false); }}
        onRemove={() => { removeAppliedVoucher(voucherTargetCartItemId); setVoucherModalOpen(false); }}
      />
      
      {selectedItemForModal && (
        <AddToCartModal 
          item={selectedItemForModal} 
          onClose={() => setSelectedItemForModal(null)} 
          onAddToCart={onAddToCart} 
          discountRules={itemDiscountRules}
          categories={categories}
          onRequestDiscountBeneficiary={requestDiscountBeneficiary}
        />
      )}

      <DiscountBeneficiaryModal
        open={discountBeneficiaryModalOpen}
        loading={discountBeneficiariesLoading}
        beneficiaries={discountBeneficiaries}
        ruleName={pendingBeneficiaryRuleName}
        requiredBeneficiaryType={pendingBeneficiaryType}
        onClose={closeDiscountBeneficiaryModal}
        onSelect={selectDiscountBeneficiary}
        onSave={saveDiscountBeneficiary}
      />

      <ConfirmModal open={confirmOpen} title="Clear live workspace?" message="This will remove un-saved current entries from active memory." onCancel={() => setConfirmOpen(false)} onConfirm={clearTicket} />
      <PrinterPermissionModal
        open={!!printerPermissionRole}
        roleLabel={PRINTER_ROLE_LABELS[printerPermissionRole]}
        onCancel={handlePrinterPermissionCancel}
        onAllow={handlePrinterPermissionAllow}
      />
      {shiftCashModal}
      <PaymentModal open={paymentOpen} onClose={() => setPaymentOpen(false)} paymentTypes={paymentTypes} selectedPayment={selectedPayment} onSelect={(name) => setSelectedPayment(name)} onConfirm={confirmCharge} total={isVipBooking ? Math.max(0, totalDue - reservationCredit) : totalDue} reservationCredit={isVipBooking ? reservationCredit : 0} bookingPayment={isVipBooking} bookingBill={totalDue} paymentAmount={paymentAmount} setPaymentAmount={setPaymentAmount} storeId={getResolvedBranchId()} charging={charging} webCertificates={activeWebGcCodes} />
      <ReceiptPreviewModal open={receiptOpen} onClose={() => setReceiptOpen(false)} receiptText={receiptText} />
    </div>
  );
}
