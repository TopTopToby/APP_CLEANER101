
import { useEffect, useState, type FormEvent } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { jsPDF } from "jspdf";
import "./App.css";

type Customer = {
  id: string;
  name: string;
  address: string;
  email: string;
  phone: string;
  billing: "Fortnightly" | "Monthly";
  billingDate: string;
  paymentTerms: string;
};

type Shift = {
  id: string;
  customerId: string;
  date: string;
  start: string;
  finish: string;
  hours: number;
  total: number;
  breakdown: string[];
  status: "Scheduled" | "Completed" | "Cancelled";
  patternId?: string;
  assignedWorkerId?: string;
  actualStart?: string;
  actualEnd?: string;
};

type ActiveClock = {
  shiftId: string;
  customerId: string;
  startedAt: string;
};

type PaymentRecord = {
  id: string;
  invoiceId: string;
  paymentDate: string;
  amount: number;
  paymentMethod: string;
  reference: string;
  notes: string;
};

type InvoiceRecord = {
  id: string;
  invoiceNumber: string;
  customerId: string;
  periodStart: string;
  periodEnd: string;
  invoiceDate: string;
  dueDate: string;
  shiftIds: string[];
  total: number;
  status: "Draft" | "Approved" | "Open" | "Paid";
  paidDate?: string;
  createdAt: string;
  deletedAt?: string;
};

type BusinessSettings = {
  businessName: string;
  personalWorkerName: string;
  email: string;
  phone: string;
  address: string;
  vatRegistered: boolean;
  vatNumber: string;
  defaultPaymentTermsDays: number;
  invoicePrefix: string;
  nextInvoiceNumber: number;
  emailProvider: "Not set up" | "Gmail" | "Microsoft 365 / Outlook" | "Other provider (SMTP)";
};

type StaffMember = {
  id: string;
  name: string;
  email: string;
  phone: string;
  active: boolean;
  userId?: string;
};

type ShiftCoverRecord = {
  id: string;
  shiftId: string | null;
  customerId: string | null;
  coverDate: string;
  originalWorker: string;
  coverWorker: string;
  reason: string;
  notes: string;
};

type RotaPattern = {
  id: string;
  customerId: string;
  weekType: "A" | "B";
  weekday: number;
  start: string;
  finish: string;
  active?: boolean;
};

const EMPTY_CUSTOMER = {
  name: "",
  address: "",
  email: "",
  phone: "",
  billing: "Monthly" as "Monthly" | "Fortnightly",
  billingDate: "",
  paymentTerms: "14 days",
};

const DEFAULT_BUSINESS_SETTINGS: BusinessSettings = {
  businessName: "My Business",
  personalWorkerName: "",
  email: "",
  phone: "",
  address: "",
  vatRegistered: false,
  vatNumber: "",
  defaultPaymentTermsDays: 14,
  invoicePrefix: "INV-",
  nextInvoiceNumber: 1,
  emailProvider: "Not set up",
};

const EMPTY_SHIFT = {
  customerId: "",
  assignedWorkerId: "",
  date: "2026-12-07",
  start: "09:00",
  finish: "17:00",
};

const EMPTY_PATTERN = {
  customerId: "",
  weekType: "A" as "A" | "B",
  weekday: "0",
  start: "09:00",
  finish: "17:00",
};

const ROTA_START = new Date(2026, 11, 7, 12, 0, 0);

const WEEKDAYS = [
  "Monday", "Tuesday", "Wednesday", "Thursday",
  "Friday", "Saturday", "Sunday",
];

function readSaved<T,>(key: string): T[] {
  try {
    const saved = localStorage.getItem(key);
    return saved ? (JSON.parse(saved) as T[]) : [];
  } catch {
    return [];
  }
}

function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getWeekType(dateString: string): "A" | "B" {
  const date = new Date(`${dateString}T12:00:00`);
  const monday = new Date(date);

  monday.setDate(
    monday.getDate() - ((monday.getDay() + 6) % 7)
  );

  const difference = Math.round(
    (monday.getTime() - ROTA_START.getTime()) / 86400000
  );

  const weekNumber = Math.floor(difference / 7);

  return ((weekNumber % 2) + 2) % 2 === 0 ? "A" : "B";
}

function calculateShift(date: string, start: string, finish: string, allowOutOfHoursStart = false) {
  if (!date || !start || !finish) {
    throw new Error("Please complete all shift details.");
  }

  const startDate = new Date(`${date}T${start}:00`);
  const endDate = new Date(`${date}T${finish}:00`);

  if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
    throw new Error("Please enter valid dates and times.");
  }

  if (endDate.getTime() === startDate.getTime()) {
    throw new Error("Start and finish times cannot be identical.");
  }

  // A shift may finish after midnight, so move the finish into the next day.
  if (endDate < startDate) {
    endDate.setDate(endDate.getDate() + 1);
  }

  const actualMinutes =
    (endDate.getTime() - startDate.getTime()) / 60000;

  if (actualMinutes > 24 * 60) {
    throw new Error("A shift cannot exceed 24 hours.");
  }

  const startDay = startDate.getDay();
  const startHour = startDate.getHours();
  const weekendStart = startDay === 0 || startDay === 6;

  // The business does not work before 7am on weekdays or 6am at weekends.
  if (!allowOutOfHoursStart && !weekendStart && startHour < 7) {
    throw new Error("Weekday shifts cannot start before 7:00am.");
  }

  if (!allowOutOfHoursStart && weekendStart && startHour < 6) {
    throw new Error("Weekend shifts cannot start before 6:00am.");
  }

  // Visits lasting less than 45 minutes are charged at the fixed
  // 30-minute minimum fee. The visit's start time selects the fee band.
  if (actualMinutes < 45) {
    let minimumCharge: number;

    if (weekendStart) {
      minimumCharge = startHour >= 18 ? 20 : 18;
    } else {
      minimumCharge = startHour >= 18 ? 18 : 16;
    }

    return {
      hours: 0.5,
      total: minimumCharge,
      breakdown: [
        `30-minute minimum charge (£${minimumCharge.toFixed(2)})`,
      ],
    };
  }

  // Visits of 45 minutes or longer use the normal hourly rates.
  // Round the actual duration down to the nearest 15 minutes.
  const billableMinutes =
    Math.floor(actualMinutes / 15) * 15;

  const breakdown: Record<number, number> = {};

  for (let i = 0; i < billableMinutes; i++) {
    const minute = new Date(
      startDate.getTime() + i * 60000
    );

    const day = minute.getDay();
    const hour = minute.getHours();
    const weekend = day === 0 || day === 6;

    let rate: number;

    if (weekend) {
      rate = hour < 6 || hour >= 18 ? 26 : 24;
    } else {
      rate = hour >= 18 ? 24 : 22;
    }

    breakdown[rate] = (breakdown[rate] || 0) + 1;
  }

  const total = Object.entries(breakdown).reduce(
    (sum, [rate, minutes]) =>
      sum + (Number(rate) * minutes) / 60,
    0
  );

  return {
    hours: billableMinutes / 60,
    total,
    breakdown: Object.entries(breakdown).map(
      ([rate, minutes]) =>
        `${(minutes / 60).toFixed(2)} hours at £${rate}/hour`
    ),
  };
}

type BusinessAppProps = {
  onSignOut: () => Promise<void>;
  signedInUser: User;
  businessName: string;
  userRole: string;
  businessId: string;
};

function BusinessApp({ onSignOut, signedInUser, businessName, userRole, businessId }: BusinessAppProps) {
  const [page, setPage] = useState("Dashboard");

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customersLoading, setCustomersLoading] = useState(true);
  const [customersMessage, setCustomersMessage] = useState("");

  const [shifts, setShifts] = useState<Shift[]>([]);
  const [shiftsLoaded, setShiftsLoaded] = useState(false);
  const [shiftsMessage, setShiftsMessage] = useState("");

  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [invoicesLoaded, setInvoicesLoaded] = useState(false);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [paymentsLoaded, setPaymentsLoaded] = useState(false);
  const [shiftCovers, setShiftCovers] = useState<ShiftCoverRecord[]>([]);
  const [shiftCoversLoaded, setShiftCoversLoaded] = useState(false);
  const [shiftCoverMessage, setShiftCoverMessage] = useState("");
  const [shiftCoverSaving, setShiftCoverSaving] = useState(false);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [staffLoaded, setStaffLoaded] = useState(false);
  const [staffMessage, setStaffMessage] = useState("");
  const [staffSaving, setStaffSaving] = useState(false);
  const [staffForm, setStaffForm] = useState({ name: "", email: "", phone: "" });
  const [shiftCoverForm, setShiftCoverForm] = useState({
    shiftId: "",
    originalWorker: "",
    coverWorker: "",
    reason: "",
    notes: "",
  });

  const [businessSettings, setBusinessSettings] = useState<BusinessSettings>(() => {
    try {
      const saved = localStorage.getItem("my-business-settings");
      return saved
        ? { ...DEFAULT_BUSINESS_SETTINGS, ...(JSON.parse(saved) as Partial<BusinessSettings>) }
        : DEFAULT_BUSINESS_SETTINGS;
    } catch {
      return DEFAULT_BUSINESS_SETTINGS;
    }
  });
  const [businessSettingsMessage, setBusinessSettingsMessage] = useState("");

  // Business identity and invoice settings are loaded from Supabase.
  useEffect(() => {
    let active = true;
    async function loadBusinessSettings() {
      if (!supabase) return;
      const [{ data: businessRow, error: businessError }, { data: settingsRow, error: settingsError }] = await Promise.all([
        supabase.from("businesses").select("name").eq("id", businessId).maybeSingle(),
        supabase.from("business_settings").select("business_email, business_phone, business_address, vat_registered, vat_number, default_payment_terms_days, invoice_prefix, next_invoice_number, personal_worker_name").eq("business_id", businessId).maybeSingle(),
      ]);
      if (!active) return;
      if (businessError || settingsError) {
        setBusinessSettingsMessage(`Could not load business settings: ${(businessError || settingsError)?.message}`);
        return;
      }
      setBusinessSettings((current) => ({
        ...current,
        businessName: businessRow?.name || current.businessName || "My Business",
        personalWorkerName: settingsRow?.personal_worker_name || "",
        email: settingsRow?.business_email || "",
        phone: settingsRow?.business_phone || "",
        address: settingsRow?.business_address || "",
        vatRegistered: settingsRow?.vat_registered === true,
        vatNumber: settingsRow?.vat_number || "",
        defaultPaymentTermsDays: Number(settingsRow?.default_payment_terms_days ?? 14),
        invoicePrefix: settingsRow?.invoice_prefix || "INV-",
        nextInvoiceNumber: Number(settingsRow?.next_invoice_number ?? 1),
      }));
      setBusinessSettingsMessage("");
    }
    void loadBusinessSettings();
    return () => { active = false; };
  }, [businessId]);

  const [deletedDrafts, setDeletedDrafts] = useState<InvoiceRecord[]>(
    () => readSaved<InvoiceRecord>("my-business-deleted-drafts")
  );
  const [deletedInvoices, setDeletedInvoices] = useState<InvoiceRecord[]>(
    () => readSaved<InvoiceRecord>("my-business-deleted-invoices")
  );

  const [rotaPatterns, setRotaPatterns] = useState<RotaPattern[]>([]);
  const [rotaPatternsLoaded, setRotaPatternsLoaded] = useState(false);
  const [patternExceptions, setPatternExceptions] = useState<string[]>([]);

  const [scheduleHistory, setScheduleHistory] = useState<Shift[]>(
    () => readSaved<Shift>("my-business-schedule-history")
  );

  const [activeClock, setActiveClock] = useState<ActiveClock | null>(null);

  const [clockCustomerId, setClockCustomerId] = useState(
    () => customers[0]?.id || ""
  );
  const [clockNow, setClockNow] = useState(Date.now());
  const [clockMessage, setClockMessage] = useState("");

  const [invoiceCustomerId, setInvoiceCustomerId] = useState(
    () => customers[0]?.id || ""
  );
  const [invoicePeriodStart, setInvoicePeriodStart] = useState(
    () => formatDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  );
  const [invoicePeriodEnd, setInvoicePeriodEnd] = useState(
    () => formatDate(new Date())
  );
  const [selectedInvoiceShiftIds, setSelectedInvoiceShiftIds] = useState<string[]>([]);
  const [invoiceMessage, setInvoiceMessage] = useState("");
  const [previewInvoiceId, setPreviewInvoiceId] = useState<string | null>(null);

  const [reportStartDate, setReportStartDate] = useState(
    () => formatDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  );
  const [reportEndDate, setReportEndDate] = useState(
    () => formatDate(new Date())
  );

  const [viewMonth, setViewMonth] = useState(
    new Date(2026, 11, 1)
  );

  const [selectedDate, setSelectedDate] = useState("2026-12-07");

  const [showCustomerForm, setShowCustomerForm] = useState(false);
  const [showShiftForm, setShowShiftForm] = useState(false);

  const [editingCustomer, setEditingCustomer] =
    useState<string | null>(null);

  const [customerForm, setCustomerForm] = useState(EMPTY_CUSTOMER);
  const [shiftForm, setShiftForm] = useState(EMPTY_SHIFT);
  const [patternForm, setPatternForm] = useState(EMPTY_PATTERN);

  const [error, setError] = useState("");
  const [patternMessage, setPatternMessage] = useState("");

  // Customers are stored in Supabase and scoped to the signed-in business.
  useEffect(() => {
    let active = true;
    async function loadCustomers() {
      if (!supabase) {
        setCustomersMessage("Supabase is not connected.");
        setCustomersLoading(false);
        return;
      }
      setCustomersLoading(true);
      setCustomersMessage("");
      const { data, error } = await supabase
        .from("customers")
        .select("id, name, address, email, phone, billing_cycle, first_invoice_date, payment_terms_days")
        .eq("business_id", businessId)
        .order("name", { ascending: true });
      if (!active) return;
      if (error) {
        setCustomersMessage(`Could not load customers: ${error.message}`);
      } else {
        setCustomers((data || []).map((row) => ({
          id: row.id,
          name: row.name || "",
          address: row.address || "",
          email: row.email || "",
          phone: row.phone || "",
          billing: row.billing_cycle === "fortnightly" ? "Fortnightly" : "Monthly",
          billingDate: row.first_invoice_date || "",
          paymentTerms: `${row.payment_terms_days ?? 14} days`,
        })));
      }
      setCustomersLoading(false);
    }
    void loadCustomers();
    return () => { active = false; };
  }, [businessId]);

  // Load this business's invoices and their linked shift items from Supabase.
  useEffect(() => {
    let active = true;
    setInvoicesLoaded(false);
    async function loadInvoices() {
      if (!supabase) {
        setInvoiceMessage("Supabase is not connected.");
        setInvoicesLoaded(true);
        return;
      }
      const { data: invoiceRows, error: invoiceError } = await supabase
        .from("invoices")
        .select("id, customer_id, invoice_number, invoice_date, due_date, service_period_start, service_period_end, subtotal, vat_amount, total, status, paid_date, payment_terms, notes, created_at")
        .eq("business_id", businessId)
        .order("created_at", { ascending: false });
      if (!active) return;
      if (invoiceError) {
        setInvoiceMessage(`Could not load invoices: ${invoiceError.message}`);
        setInvoicesLoaded(true);
        return;
      }
      const ids = (invoiceRows || []).map((row) => row.id);
      let itemRows: any[] = [];
      if (ids.length) {
        const { data, error: itemsError } = await supabase
          .from("invoice_items")
          .select("invoice_id, shift_id")
          .eq("business_id", businessId)
          .in("invoice_id", ids);
        if (!active) return;
        if (itemsError) {
          setInvoiceMessage(`Invoices loaded, but their shift details could not be loaded: ${itemsError.message}`);
          setInvoicesLoaded(true);
          return;
        }
        itemRows = data || [];
      }
      const loadedInvoices: InvoiceRecord[] = (invoiceRows || []).map((row) => {
        const statusText = String(row.status || "draft").toLowerCase();
        const status: InvoiceRecord["status"] = statusText === "approved" ? "Approved" : statusText === "open" ? "Open" : statusText === "paid" ? "Paid" : "Draft";
        return {
          id: row.id,
          invoiceNumber: row.invoice_number || "",
          customerId: row.customer_id,
          periodStart: row.service_period_start,
          periodEnd: row.service_period_end,
          invoiceDate: row.invoice_date,
          dueDate: row.due_date,
          shiftIds: itemRows.filter((item) => item.invoice_id === row.id && item.shift_id).map((item) => item.shift_id),
          total: Number(row.total || 0),
          status,
          ...(row.paid_date ? { paidDate: row.paid_date } : {}),
          createdAt: row.created_at || new Date().toISOString(),
        };
      });
      setInvoices(loadedInvoices);
      setInvoiceMessage("");
      setInvoicesLoaded(true);
    }
    void loadInvoices();
    return () => { active = false; };
  }, [businessId]);

  // Load payment history for this business from Supabase.
  useEffect(() => {
    let active = true;
    setPaymentsLoaded(false);
    async function loadPayments() {
      const { data, error: paymentError } = await supabase
        .from("payments")
        .select("id, invoice_id, payment_date, amount, payment_method, reference, notes")
        .eq("business_id", businessId)
        .order("payment_date", { ascending: false });
      if (!active) return;
      if (paymentError) {
        setInvoiceMessage(`Invoices loaded, but payments could not be loaded: ${paymentError.message}`);
      } else {
        setPayments((data || []).map((row) => ({
          id: row.id,
          invoiceId: row.invoice_id,
          paymentDate: row.payment_date,
          amount: Number(row.amount || 0),
          paymentMethod: row.payment_method || "",
          reference: row.reference || "",
          notes: row.notes || "",
        })));
      }
      setPaymentsLoaded(true);
    }
    void loadPayments();
    return () => { active = false; };
  }, [businessId]);

  // Load the business staff directory from Supabase.
  useEffect(() => {
    let active = true;
    async function loadStaff() {
      setStaffLoaded(false);
      const { data, error } = await supabase
        .from("staff")
        .select("id, name, email, phone, is_active, user_id")
        .eq("business_id", businessId)
        .order("name", { ascending: true });
      if (!active) return;
      if (error) {
        setStaffMessage(`Could not load staff: ${error.message}`);
      } else {
        setStaff((data || []).map((row) => ({
          id: row.id,
          name: row.name || "",
          email: row.email || "",
          phone: row.phone || "",
          active: row.is_active !== false,
          userId: row.user_id || undefined,
        })));
        setStaffMessage("");
      }
      setStaffLoaded(true);
    }
    void loadStaff();
    return () => { active = false; };
  }, [businessId]);

  // Load shift-cover history for this business from Supabase.
  useEffect(() => {
    let active = true;
    setShiftCoversLoaded(false);
    async function loadShiftCovers() {
      if (!supabase) {
        setShiftCoverMessage("Supabase is not connected.");
        setShiftCoversLoaded(true);
        return;
      }
      const { data, error: loadError } = await supabase
        .from("shift_cover")
        .select("id, shift_id, customer_id, cover_date, original_worker, cover_worker, reason, notes")
        .eq("business_id", businessId)
        .order("cover_date", { ascending: false });
      if (!active) return;
      if (loadError) {
        setShiftCoverMessage(`Could not load shift-cover records: ${loadError.message}`);
      } else {
        setShiftCovers((data || []).map((row) => ({
          id: row.id,
          shiftId: row.shift_id || null,
          customerId: row.customer_id || null,
          coverDate: row.cover_date,
          originalWorker: row.original_worker || "",
          coverWorker: row.cover_worker || "",
          reason: row.reason || "",
          notes: row.notes || "",
        })));
        setShiftCoverMessage("");
      }
      setShiftCoversLoaded(true);
    }
    void loadShiftCovers();
    return () => { active = false; };
  }, [businessId]);

  // Load repeating rota patterns from Supabase for this business.
  useEffect(() => {
    let active = true;
    setRotaPatternsLoaded(false);
    async function loadRotaPatterns() {
      if (!supabase) { console.error("Supabase is not connected."); setRotaPatternsLoaded(true); return; }
      const { data, error: loadError } = await supabase
        .from("rota_patterns")
        .select("id, customer_id, week_type, day_of_week, start_time, end_time, is_active")
        .eq("business_id", businessId);
      if (!active) return;
      if (loadError) {
        console.error("Could not load repeating rota patterns:", loadError.message);
      } else {
        setRotaPatterns((data || []).map((row) => ({
          id: row.id,
          customerId: row.customer_id,
          weekType: String(row.week_type).toUpperCase() === "B" ? "B" : "A",
          weekday: Number(row.day_of_week),
          start: String(row.start_time).slice(0, 5),
          finish: String(row.end_time).slice(0, 5),
          active: row.is_active !== false,
        })));
      }
      setRotaPatternsLoaded(true);
    }
    void loadRotaPatterns();
    return () => { active = false; };
  }, [businessId]);

  // Load dates removed from repeating patterns.
  useEffect(() => {
    let active = true;
    async function loadRotaExceptions() {
      if (!supabase) return;
      const { data, error: loadError } = await supabase
        .from("rota_exceptions")
        .select("pattern_id, exception_date")
        .eq("business_id", businessId);
      if (!active) return;
      if (loadError) {
        console.error("Could not load rota exceptions:", loadError.message);
        return;
      }
      setPatternExceptions((data || []).filter((row) => row.pattern_id)
        .map((row) => `${row.pattern_id}|${row.exception_date}`));
    }
    void loadRotaExceptions();
    return () => { active = false; };
  }, [businessId]);

  // Load this business's shifts from Supabase. Calculated charges are
  // reconstructed using the same calculation rules as the rest of the app.
  useEffect(() => {
    let active = true;
    setShiftsLoaded(false);

    async function loadShifts() {
      if (!supabase) {
        setShiftsMessage("Supabase is not connected.");
        setShiftsLoaded(true);
        return;
      }

      setShiftsMessage("");
      const { data, error: loadError } = await supabase
        .from("shifts")
        .select("id, customer_id, assigned_worker_id, shift_date, scheduled_start, scheduled_end, actual_start, actual_end, status, notes")
        .eq("business_id", businessId)
        .order("shift_date", { ascending: true });

      if (!active) return;
      if (loadError) {
        setShiftsMessage(`Could not load shifts: ${loadError.message}`);
        setShiftsLoaded(true);
        return;
      }

      const activeRow = (data || []).find((row) => String(row.status || "").toLowerCase() === "in_progress");
      if (activeRow?.actual_start) {
        setActiveClock({
          shiftId: activeRow.id,
          customerId: activeRow.customer_id,
          startedAt: activeRow.actual_start,
        });
      } else {
        setActiveClock(null);
      }

      const loaded: Shift[] = (data || []).filter((row) => String(row.status || "").toLowerCase() !== "in_progress").map((row) => {
        const statusText = String(row.status || "scheduled").toLowerCase();
        const status: Shift["status"] = statusText === "completed"
          ? "Completed"
          : statusText === "cancelled"
            ? "Cancelled"
            : "Scheduled";
        const start = row.actual_start
          ? new Date(row.actual_start).toTimeString().slice(0, 5)
          : (row.scheduled_start || "09:00").slice(0, 5);
        const finish = row.actual_end
          ? new Date(row.actual_end).toTimeString().slice(0, 5)
          : (row.scheduled_end || "17:00").slice(0, 5);
        let calculation = { hours: 0, total: 0, breakdown: [] as string[] };
        try {
          calculation = calculateShift(row.shift_date, start, finish, true);
        } catch {
          // Keep an incomplete legacy row visible without crashing the rota.
        }
        let patternId: string | undefined;
        if (row.notes) {
          try {
            const metadata = JSON.parse(row.notes) as { app?: string; patternId?: string };
            if (metadata.app === "my-business" && metadata.patternId) patternId = metadata.patternId;
          } catch {
            // Notes not written by this app are ignored by the pattern mapper.
          }
        }
        return {
          id: row.id,
          customerId: row.customer_id,
          date: row.shift_date,
          start,
          finish,
          ...calculation,
          status,
          ...(row.assigned_worker_id ? { assignedWorkerId: row.assigned_worker_id } : {}),
          ...(patternId ? { patternId } : {}),
          ...(row.actual_start ? { actualStart: row.actual_start } : {}),
          ...(row.actual_end ? { actualEnd: row.actual_end } : {}),
        };
      });

      setShifts(loaded);
      setShiftsLoaded(true);
    }

    void loadShifts();
    return () => { active = false; };
  }, [businessId]);

  // Save shifts to the cloud whenever appointments are added, changed or
  // generated from the currently loaded rota patterns.
  useEffect(() => {
    if (!shiftsLoaded || !supabase) return;

    async function saveShiftsToCloud() {
      const records = shifts.map((shift) => {
        const startLocal = new Date(`${shift.date}T${shift.start}:00`);
        const endLocal = new Date(`${shift.date}T${shift.finish}:00`);
        if (endLocal < startLocal) endLocal.setDate(endLocal.getDate() + 1);
        const completed = shift.status === "Completed";
        return {
          id: shift.id,
          business_id: businessId,
          customer_id: shift.customerId,
          assigned_worker_id: shift.assignedWorkerId || null,
          shift_date: shift.date,
          scheduled_start: shift.start,
          scheduled_end: shift.finish,
          actual_start: completed ? (shift.actualStart || startLocal.toISOString()) : null,
          actual_end: completed ? (shift.actualEnd || endLocal.toISOString()) : null,
          status: shift.status.toLowerCase(),
          notes: shift.patternId
            ? JSON.stringify({ app: "my-business", patternId: shift.patternId })
            : null,
        };
      });

      if (records.length === 0) return;
      const { error: saveError } = await supabase
        .from("shifts")
        .upsert(records, { onConflict: "id" });
      if (saveError) {
        setShiftsMessage(`Could not save shifts to the cloud: ${saveError.message}`);
      } else {
        setShiftsMessage("");
      }
    }

    void saveShiftsToCloud();
  }, [shifts, shiftsLoaded, businessId]);

  useEffect(() => {
    localStorage.setItem("my-business-settings", JSON.stringify(businessSettings));
  }, [businessSettings]);

  useEffect(() => {
    localStorage.setItem("my-business-deleted-drafts", JSON.stringify(deletedDrafts));
  }, [deletedDrafts]);

  useEffect(() => {
    localStorage.setItem("my-business-deleted-invoices", JSON.stringify(deletedInvoices));
  }, [deletedInvoices]);

  useEffect(() => {
    localStorage.setItem(
      "my-business-schedule-history",
      JSON.stringify(scheduleHistory)
    );
  }, [scheduleHistory]);

  useEffect(() => {
    if (!activeClock) return;

    const timer = window.setInterval(() => {
      setClockNow(Date.now());
    }, 1000);

    return () => window.clearInterval(timer);
  }, [activeClock]);

  useEffect(() => {
    if (
      !activeClock &&
      clockCustomerId &&
      !customers.some((customer) => customer.id === clockCustomerId)
    ) {
      setClockCustomerId(customers[0]?.id || "");
    }
  }, [customers, activeClock, clockCustomerId]);

  // Automatically create appointments for the month being viewed.
  useEffect(() => {
    if (!shiftsLoaded || !rotaPatternsLoaded) return;
    const activeCustomerIds = new Set(customers.map((customer) => customer.id));
    const activePatterns = rotaPatterns.filter(
      (pattern) => pattern.active !== false && activeCustomerIds.has(pattern.customerId)
    );

    if (activePatterns.length === 0) return;

    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const additions: Shift[] = [];

    for (let dayNumber = 1; dayNumber <= daysInMonth; dayNumber++) {
      const day = new Date(year, month, dayNumber, 12, 0, 0);
      const date = formatDate(day);
      const weekType = getWeekType(date);
      const weekday = (day.getDay() + 6) % 7;

      for (const pattern of activePatterns) {
        if (
          pattern.weekType !== weekType ||
          pattern.weekday !== weekday
        ) {
          continue;
        }

        if (patternExceptions.includes(`${pattern.id}|${date}`)) {
          continue;
        }

        // A cancelled occurrence is still an existing occurrence. Including
        // cancelled rows here prevents a removed visit from being regenerated
        // on the next render or after a refresh.
        const alreadyExists = shifts.some(
          (shift) =>
            shift.customerId === pattern.customerId &&
            shift.date === date &&
            shift.start === pattern.start &&
            shift.finish === pattern.finish
        );

        const alreadyQueued = additions.some(
          (shift) =>
            shift.customerId === pattern.customerId &&
            shift.date === date &&
            shift.start === pattern.start &&
            shift.finish === pattern.finish
        );

        if (alreadyExists || alreadyQueued) continue;

        try {
          const calculation = calculateShift(
            date,
            pattern.start,
            pattern.finish
          );

          additions.push({
            id: crypto.randomUUID(),
            customerId: pattern.customerId,
            date,
            start: pattern.start,
            finish: pattern.finish,
            ...calculation,
            status: "Scheduled",
            patternId: pattern.id,
          });
        } catch {
          // Skip invalid patterns without interrupting the calendar.
        }
      }
    }

    if (additions.length > 0) {
      setShifts((previous) => [...previous, ...additions]);
    }
  }, [viewMonth, rotaPatterns, patternExceptions, shifts, shiftsLoaded, customers, rotaPatternsLoaded]);

  const navigation = [
    { name: "Dashboard", icon: "🏠" },
    { name: "My Rota", icon: "📅" },
    { name: "General Rota", icon: "🗓️" },
    { name: "Scheduling", icon: "🔁" },
    { name: "Time Recording", icon: "⏰" },
    { name: "Customers", icon: "👥" },
    { name: "Staff", icon: "🧑‍🤝‍🧑" },
    { name: "Shift Cover", icon: "🔄" },
    { name: "Invoices", icon: "🧾" },
    { name: "Reports", icon: "📊" },
    { name: "Business Settings", icon: "⚙️" },
  ];

  const monthStart = new Date(
    viewMonth.getFullYear(),
    viewMonth.getMonth(),
    1
  );

  const calendarStart = new Date(monthStart);

  calendarStart.setDate(
    calendarStart.getDate() -
      ((calendarStart.getDay() + 6) % 7)
  );

  const calendarDays = Array.from(
    { length: 42 },
    (_, index) => {
      const date = new Date(calendarStart);
      date.setDate(calendarStart.getDate() + index);
      return date;
    }
  );

  const todayDate = formatDate(new Date());

  const elapsedSeconds = activeClock
    ? Math.max(
        0,
        Math.floor(
          (clockNow - new Date(activeClock.startedAt).getTime()) / 1000
        )
      )
    : 0;

  const elapsedHours = Math.floor(elapsedSeconds / 3600);
  const elapsedMinutes = Math.floor((elapsedSeconds % 3600) / 60);
  const elapsedRemainderSeconds = elapsedSeconds % 60;

  const elapsedDisplay = [
    String(elapsedHours).padStart(2, "0"),
    String(elapsedMinutes).padStart(2, "0"),
    String(elapsedRemainderSeconds).padStart(2, "0"),
  ].join(":");

  const selectedDateObject = new Date(
    `${selectedDate}T12:00:00`
  );

  const selectedWeekMonday = new Date(selectedDateObject);

  selectedWeekMonday.setDate(
    selectedWeekMonday.getDate() -
      ((selectedWeekMonday.getDay() + 6) % 7)
  );

  const selectedWeekDays = Array.from(
    { length: 7 },
    (_, index) => {
      const date = new Date(selectedWeekMonday);
      date.setDate(date.getDate() + index);
      return date;
    }
  );

  // A signed-in owner sees the shifts assigned to their linked Staff record.
  // Admins can continue using the business setting as their personal rota fallback.
  const linkedStaffMember = staff.find((member) => member.userId === signedInUser.id);
  const configuredPersonalName = businessSettings.personalWorkerName.trim().toLocaleLowerCase();
  const configuredPersonalStaffMember = userRole === "admin"
    ? staff.find((member) => member.name.trim().toLocaleLowerCase() === configuredPersonalName)
    : undefined;
  const personalStaffMember = linkedStaffMember || configuredPersonalStaffMember;
  const personalName = personalStaffMember?.name.trim().toLocaleLowerCase() || "";
  const shiftsForCurrentRota = page === "General Rota" ? shifts : shifts.filter((shift) => {
    const cover = shiftCovers.find((item) => item.shiftId === shift.id);
    // A covered visit appears on the cover worker's rota, not the original worker's rota.
    if (cover) return !!personalName && cover.coverWorker.trim().toLocaleLowerCase() === personalName;
    if (shift.assignedWorkerId) return !!personalStaffMember && shift.assignedWorkerId === personalStaffMember.id;
    // Keep unassigned legacy visits visible to the admin only, not to an owner account.
    return userRole === "admin" && !personalStaffMember;
  });

  const selectedDayShifts = shiftsForCurrentRota.filter(
    (shift) =>
      shift.date === selectedDate &&
      shift.status !== "Cancelled" &&
      (shift.date >= todayDate || shift.status === "Completed")
  );

  // Dashboard earnings include only completed shifts from today.
  // Scheduled shift values remain estimates and are shown on the rota.
  const actualEarningsToday = shifts
    .filter(
      (shift) =>
        shift.status === "Completed" &&
        shift.date === todayDate
    )
    .reduce((sum, shift) => sum + shift.total, 0);

  // All past and cancelled appointments are included in history.
  // Stopped future appointments are added to the same history list.
  const historyEntries = [
    ...scheduleHistory.map((shift) => ({
      ...shift,
      historyLabel: "Removed from active rota",
    })),
    ...shifts
      .filter(
        (shift) =>
          shift.date < todayDate ||
          shift.status === "Cancelled" ||
          shift.status === "Completed"
      )
      .map((shift) => ({
        ...shift,
        historyLabel:
          shift.status === "Cancelled"
            ? "Cancelled appointment"
            : shift.status === "Completed"
              ? "Completed appointment"
              : "Past appointment",
      })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  // Group history records by customer for a shorter, collapsible history list.
  const historyByCustomer = customers
    .map((customer) => ({
      customer,
      entries: historyEntries.filter(
        (shift) => shift.customerId === customer.id
      ),
    }))
    .filter((group) => group.entries.length > 0);

  function customerName(id: string) {
    return (
      customers.find((customer) => customer.id === id)?.name ||
      "Unknown customer"
    );
  }

  const reportCompletedShifts = shifts.filter(
    (shift) =>
      shift.status === "Completed" &&
      shift.date >= reportStartDate &&
      shift.date <= reportEndDate
  );

  const reportHours = reportCompletedShifts.reduce(
    (sum, shift) => sum + shift.hours,
    0
  );

  const reportEarnings = reportCompletedShifts.reduce(
    (sum, shift) => sum + shift.total,
    0
  );

  const reportInvoices = invoices.filter(
    (invoice) =>
      invoice.invoiceDate >= reportStartDate &&
      invoice.invoiceDate <= reportEndDate &&
      (invoice.status === "Open" || invoice.status === "Paid")
  );

  const reportInvoicedTotal = reportInvoices.reduce(
    (sum, invoice) => sum + invoice.total,
    0
  );

  // Payment reports use the actual payment rows from Supabase, so partial
  // payments are counted on the date they were received (not when the invoice
  // was marked Paid).
  const reportPayments = payments.filter(
    (payment) =>
      payment.paymentDate >= reportStartDate &&
      payment.paymentDate <= reportEndDate &&
      invoices.some((invoice) => invoice.id === payment.invoiceId && invoice.status !== "Draft")
  );

  const reportPaidTotal = reportPayments.reduce(
    (sum, payment) => sum + payment.amount,
    0
  );

  const reportPaidInvoices = new Set(reportPayments.map((payment) => payment.invoiceId));

  const outstandingInvoices = invoices.filter((invoice) =>
    invoice.status === "Open" &&
    Number((invoice.total - payments
      .filter((payment) => payment.invoiceId === invoice.id)
      .reduce((sum, payment) => sum + payment.amount, 0)).toFixed(2)) > 0
  );

  const outstandingTotal = outstandingInvoices.reduce((sum, invoice) => {
    const paid = payments
      .filter((payment) => payment.invoiceId === invoice.id)
      .reduce((paymentSum, payment) => paymentSum + payment.amount, 0);
    return sum + Math.max(0, invoice.total - paid);
  }, 0);

  const overdueInvoices = outstandingInvoices.filter(
    (invoice) => invoice.dueDate < todayDate
  );

  const customerReportRows = customers
    .map((customer) => {
      const customerShifts = reportCompletedShifts.filter(
        (shift) => shift.customerId === customer.id
      );
      return {
        customer,
        hours: customerShifts.reduce((sum, shift) => sum + shift.hours, 0),
        earnings: customerShifts.reduce((sum, shift) => sum + shift.total, 0),
        visits: customerShifts.length,
      };
    })
    .filter((row) => row.visits > 0)
    .sort((a, b) => b.earnings - a.earnings);

  // Active invoices always reserve their shifts. Deleted Approved invoices
  // have not been issued, so their shifts are released for a replacement invoice.
  // Deleted Open or Paid invoices remain reserved to prevent duplicate billing.
  const invoicedShiftIds = new Set([
    ...invoices.flatMap((invoice) => invoice.shiftIds),
    ...deletedInvoices
      .filter((invoice) => invoice.status === "Open" || invoice.status === "Paid")
      .flatMap((invoice) => invoice.shiftIds),
  ]);

  const availableInvoiceShifts = shifts
    .filter(
      (shift) =>
        shift.customerId === invoiceCustomerId &&
        shift.status === "Completed" &&
        shift.date >= invoicePeriodStart &&
        shift.date <= invoicePeriodEnd &&
        !invoicedShiftIds.has(shift.id)
    )
    .sort((a, b) =>
      a.date === b.date
        ? a.start.localeCompare(b.start)
        : a.date.localeCompare(b.date)
    );

  const selectedInvoiceShifts = availableInvoiceShifts.filter((shift) =>
    selectedInvoiceShiftIds.includes(shift.id)
  );

  const selectedInvoiceTotal = selectedInvoiceShifts.reduce(
    (sum, shift) => sum + shift.total,
    0
  );

  function toggleInvoiceShift(shiftId: string) {
    setSelectedInvoiceShiftIds((previous) =>
      previous.includes(shiftId)
        ? previous.filter((id) => id !== shiftId)
        : [...previous, shiftId]
    );
  }

  async function saveStaffMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStaffMessage("");
    const name = staffForm.name.trim();
    if (!name) { setStaffMessage("Please enter a staff member's name."); return; }
    if (staff.some((member) => member.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setStaffMessage("That staff member is already in the list.");
      return;
    }
    setStaffSaving(true);
    const { data, error } = await supabase
      .from("staff")
      .insert({ business_id: businessId, name, email: staffForm.email.trim() || null, phone: staffForm.phone.trim() || null, is_active: true })
      .select("id, name, email, phone, is_active")
      .single();
    setStaffSaving(false);
    if (error) { setStaffMessage(`Could not save staff member: ${error.message}`); return; }
    setStaff((previous) => [...previous, { id: data.id, name: data.name, email: data.email || "", phone: data.phone || "", active: data.is_active !== false }].sort((a, b) => a.name.localeCompare(b.name)));
    setStaffForm({ name: "", email: "", phone: "" });
    setStaffMessage("Staff member saved successfully.");
  }

  async function toggleStaffActive(member: StaffMember) {
    const nextActive = !member.active;
    const { error } = await supabase.from("staff").update({ is_active: nextActive }).eq("id", member.id).eq("business_id", businessId);
    if (error) { setStaffMessage(`Could not update staff member: ${error.message}`); return; }
    setStaff((previous) => previous.map((item) => item.id === member.id ? { ...item, active: nextActive } : item));
    setStaffMessage(`${member.name} marked ${nextActive ? "active" : "inactive"}.`);
  }

  async function saveShiftCover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setShiftCoverMessage("");
    const selectedShift = shifts.find((shift) => shift.id === shiftCoverForm.shiftId);
    if (!selectedShift || selectedShift.status !== "Scheduled") {
      setShiftCoverMessage("Please select a scheduled visit to cover.");
      return;
    }
    if (!shiftCoverForm.originalWorker.trim() || !shiftCoverForm.coverWorker.trim()) {
      setShiftCoverMessage("Please choose both the original worker and the cover worker.");
      return;
    }
    if (!supabase || !shiftCoversLoaded) {
      setShiftCoverMessage("Shift-cover records are still loading. Please try again.");
      return;
    }
    setShiftCoverSaving(true);
    const record = {
      business_id: businessId,
      shift_id: selectedShift.id,
      customer_id: selectedShift.customerId,
      cover_date: selectedShift.date,
      original_worker: shiftCoverForm.originalWorker.trim() || null,
      cover_worker: shiftCoverForm.coverWorker.trim(),
      reason: shiftCoverForm.reason.trim() || null,
      notes: shiftCoverForm.notes.trim() || null,
    };
    const { data, error: saveError } = await supabase
      .from("shift_cover")
      .insert(record)
      .select("id, shift_id, customer_id, cover_date, original_worker, cover_worker, reason, notes")
      .single();
    setShiftCoverSaving(false);
    if (saveError) {
      setShiftCoverMessage(`Could not save shift cover: ${saveError.message}`);
      return;
    }
    setShiftCovers((previous) => [{
      id: data.id,
      shiftId: data.shift_id || null,
      customerId: data.customer_id || null,
      coverDate: data.cover_date,
      originalWorker: data.original_worker || "",
      coverWorker: data.cover_worker || "",
      reason: data.reason || "",
      notes: data.notes || "",
    }, ...previous]);
    setShiftCoverForm({ shiftId: "", originalWorker: "", coverWorker: "", reason: "", notes: "" });
    setShiftCoverMessage("Shift cover saved successfully.");
  }

  async function createInvoiceDraft() {
    setInvoiceMessage("");

    const customer = customers.find((item) => item.id === invoiceCustomerId);
    if (!customer) { setInvoiceMessage("Please choose a customer."); return; }
    if (!invoicePeriodStart || !invoicePeriodEnd || invoicePeriodStart > invoicePeriodEnd) {
      setInvoiceMessage("Please choose a valid invoice period."); return;
    }
    const shiftsToInvoice = availableInvoiceShifts.filter((shift) => selectedInvoiceShiftIds.includes(shift.id));
    if (shiftsToInvoice.length === 0) {
      setInvoiceMessage("Select at least one completed shift to prepare an invoice."); return;
    }
    if (!supabase || !invoicesLoaded) {
      setInvoiceMessage("Invoices are still loading or Supabase is unavailable. Please try again."); return;
    }

    const now = new Date();
    const invoiceDate = formatDate(now);
    const termsMatch = (customer.paymentTerms || "14 days").match(/^(7|14|30) days$/);
    const daysToPay = termsMatch ? Number(termsMatch[1]) : 0;
    const due = new Date(`${invoiceDate}T12:00:00`);
    due.setDate(due.getDate() + daysToPay);

    // Reserve the next number in business settings before creating the invoice.
    const { data: settingsRow, error: settingsError } = await supabase
      .from("business_settings")
      .select("invoice_prefix, next_invoice_number")
      .eq("business_id", businessId)
      .maybeSingle();
    if (settingsError || !settingsRow) {
      setInvoiceMessage(`Could not read invoice numbering settings: ${settingsError?.message || "Business settings row not found."}`); return;
    }
    const nextNumber = Math.max(1, Number(settingsRow.next_invoice_number || 1));
    const prefix = String(settingsRow.invoice_prefix || "INV-");
    const invoiceNumber = `${prefix}${String(nextNumber).padStart(4, "0")}`;
    const { error: numberError } = await supabase
      .from("business_settings")
      .update({ next_invoice_number: nextNumber + 1, updated_at: now.toISOString() })
      .eq("business_id", businessId);
    if (numberError) { setInvoiceMessage(`Could not reserve the next invoice number: ${numberError.message}`); return; }

    const invoiceId = crypto.randomUUID();
    const total = shiftsToInvoice.reduce((sum, shift) => sum + shift.total, 0);
    const invoiceRow = {
      id: invoiceId, business_id: businessId, customer_id: customer.id,
      invoice_number: invoiceNumber, invoice_date: invoiceDate, due_date: formatDate(due),
      service_period_start: invoicePeriodStart, service_period_end: invoicePeriodEnd,
      subtotal: total, vat_amount: 0, total, status: "draft",
      paid_date: null, payment_terms: customer.paymentTerms || "14 days", notes: null,
    };
    const { error: insertError } = await supabase.from("invoices").insert(invoiceRow);
    if (insertError) { setInvoiceMessage(`Invoice number ${invoiceNumber} was reserved, but the draft could not be saved: ${insertError.message}. The number will not be reused.`); return; }

    const itemRows = shiftsToInvoice.map((shift) => ({
      business_id: businessId, invoice_id: invoiceId, shift_id: shift.id,
      description: `${shift.date} ${shift.start}–${shift.finish}${shift.breakdown.length ? ` | ${shift.breakdown.join("; ")}` : ""}`,
      quantity: shift.hours, unit_price: shift.hours > 0 ? shift.total / shift.hours : 0, line_total: shift.total,
    }));
    const { error: itemsError } = await supabase.from("invoice_items").insert(itemRows);
    if (itemsError) {
      await supabase.from("invoices").delete().eq("id", invoiceId).eq("business_id", businessId);
      setInvoiceMessage(`The invoice lines could not be saved: ${itemsError.message}. Invoice ${invoiceNumber} was not created; its number will not be reused.`);
      return;
    }

    const draft: InvoiceRecord = {
      id: invoiceId, invoiceNumber, customerId: customer.id, periodStart: invoicePeriodStart,
      periodEnd: invoicePeriodEnd, invoiceDate, dueDate: formatDate(due),
      shiftIds: shiftsToInvoice.map((shift) => shift.id), total, status: "Draft", createdAt: now.toISOString(),
    };
    setInvoices((previous) => [draft, ...previous]);
    setSelectedInvoiceShiftIds([]);
    setInvoiceMessage(`${invoiceNumber} saved to Supabase as a draft. Review it below before approving.`);
  }

  async function approveInvoice(invoiceId: string) {
    const invoice = invoices.find((item) => item.id === invoiceId);
    if (!invoice || invoice.status !== "Draft") return;
    if (!window.confirm(`Approve ${invoice.invoiceNumber} for £${invoice.total.toFixed(2)}? Its completed shifts will be reserved for this invoice.`)) return;
    const { error: updateError } = await supabase.from("invoices").update({ status: "approved" }).eq("id", invoiceId).eq("business_id", businessId);
    if (updateError) { setInvoiceMessage(`Could not approve invoice: ${updateError.message}`); return; }
    setInvoices((previous) => previous.map((item) => item.id === invoiceId ? { ...item, status: "Approved" } : item));
    setInvoiceMessage(`${invoice.invoiceNumber} approved and saved to Supabase.`);
  }

  async function deleteInvoiceDraft(invoiceId: string) {
    const invoice = invoices.find((item) => item.id === invoiceId);
    if (!invoice || invoice.status !== "Draft") return;
    if (!window.confirm(`Move draft ${invoice.invoiceNumber} to Deleted drafts? Its shifts will become available for another invoice.`)) return;
    const { error: itemsError } = await supabase.from("invoice_items").delete().eq("invoice_id", invoiceId).eq("business_id", businessId);
    if (itemsError) { setInvoiceMessage(`Could not remove draft lines: ${itemsError.message}`); return; }
    const { error: invoiceError } = await supabase.from("invoices").delete().eq("id", invoiceId).eq("business_id", businessId);
    if (invoiceError) { setInvoiceMessage(`Could not delete draft: ${invoiceError.message}`); return; }
    setInvoices((previous) => previous.filter((item) => item.id !== invoiceId));
    setDeletedDrafts((previous) => [{ ...invoice, deletedAt: new Date().toISOString() }, ...previous]);
    setInvoiceMessage("Draft deleted from Supabase. Its completed shifts are available again.");
  }

  async function issueInvoice(invoiceId: string) {
    const invoice = invoices.find((item) => item.id === invoiceId);
    if (!invoice || invoice.status !== "Approved") return;
    if (!window.confirm(`Mark ${invoice.invoiceNumber} as issued and open? This records that it has been sent to the customer.`)) return;
    const { error: updateError } = await supabase.from("invoices").update({ status: "open" }).eq("id", invoiceId).eq("business_id", businessId);
    if (updateError) { setInvoiceMessage(`Could not issue invoice: ${updateError.message}`); return; }
    setInvoices((previous) => previous.map((item) => item.id === invoiceId ? { ...item, status: "Open" } : item));
    setInvoiceMessage(`${invoice.invoiceNumber} is now marked as Open in Supabase.`);
  }

  function invoicePaidAmount(invoiceId: string) {
    return payments.filter((payment) => payment.invoiceId === invoiceId)
      .reduce((sum, payment) => sum + payment.amount, 0);
  }

  async function recordInvoicePayment(invoiceId: string) {
    const invoice = invoices.find((item) => item.id === invoiceId);
    if (!invoice || (invoice.status !== "Open" && invoice.status !== "Paid")) return;
    if (!paymentsLoaded) {
      setInvoiceMessage("Please wait until payment history has loaded before recording a payment.");
      return;
    }
    const alreadyPaid = invoicePaidAmount(invoiceId);
    const remaining = Math.max(0, Number((invoice.total - alreadyPaid).toFixed(2)));
    if (remaining <= 0) {
      setInvoiceMessage(`${invoice.invoiceNumber} is already fully paid.`);
      return;
    }
    const amountText = window.prompt(`Outstanding balance: £${remaining.toFixed(2)}\nEnter the payment amount (£):`, remaining.toFixed(2));
    if (amountText === null) return;
    const amount = Number(amountText.replace("£", "").replace(",", ".").trim());
    if (!Number.isFinite(amount) || amount <= 0) {
      setInvoiceMessage("Enter a valid payment amount greater than £0.");
      return;
    }
    if (amount > remaining + 0.001) {
      setInvoiceMessage(`Payment cannot exceed the outstanding balance of £${remaining.toFixed(2)}.`);
      return;
    }
    const methodInput = window.prompt("Payment method (for example, Bank transfer, Cash or Other):", "Bank transfer");
    if (methodInput === null) return;
    const referenceInput = window.prompt("Payment reference (optional):", "");
    if (referenceInput === null) return;
    const paymentDate = formatDate(new Date());
    const { data, error: insertError } = await supabase
      .from("payments")
      .insert({
        business_id: businessId,
        invoice_id: invoiceId,
        payment_date: paymentDate,
        amount: Number(amount.toFixed(2)),
        payment_method: methodInput.trim() || null,
        reference: referenceInput.trim() || null,
        notes: null,
      })
      .select("id, invoice_id, payment_date, amount, payment_method, reference, notes")
      .single();
    if (insertError || !data) {
      setInvoiceMessage(`Could not save payment: ${insertError?.message || "No payment record was returned."}`);
      return;
    }
    const savedPayment: PaymentRecord = {
      id: data.id,
      invoiceId: data.invoice_id,
      paymentDate: data.payment_date,
      amount: Number(data.amount),
      paymentMethod: data.payment_method || "",
      reference: data.reference || "",
      notes: data.notes || "",
    };
    const newPaidAmount = Number((alreadyPaid + savedPayment.amount).toFixed(2));
    const fullyPaid = newPaidAmount >= invoice.total - 0.001;
    if (fullyPaid) {
      const { error: updateError } = await supabase
        .from("invoices")
        .update({ status: "paid", paid_date: paymentDate })
        .eq("id", invoiceId)
        .eq("business_id", businessId);
      if (updateError) {
        setInvoiceMessage(`Payment was saved, but the invoice status could not be updated: ${updateError.message}. Please refresh before retrying.`);
        setPayments((previous) => [savedPayment, ...previous]);
        return;
      }
    }
    setPayments((previous) => [savedPayment, ...previous]);
    if (fullyPaid) {
      setInvoices((previous) => previous.map((item) => item.id === invoiceId ? { ...item, status: "Paid", paidDate: paymentDate } : item));
      setInvoiceMessage(`${invoice.invoiceNumber} is fully paid. Payment saved to Supabase.`);
    } else {
      setInvoiceMessage(`Payment of £${savedPayment.amount.toFixed(2)} saved. Remaining balance: £${(invoice.total - newPaidAmount).toFixed(2)}.`);
    }
  }

  function deleteIssuedInvoice(invoiceId: string) {
    const invoice = invoices.find((item) => item.id === invoiceId);
    if (!invoice || invoice.status === "Draft") return;
    const isUnissued = invoice.status === "Approved";
    const confirmationMessage = isUnissued
      ? `Move ${invoice.invoiceNumber} to Deleted invoices? It has not been issued, so its shifts will become available for a replacement invoice.`
      : `Move ${invoice.invoiceNumber} to Deleted invoices? Its shifts will remain reserved because this invoice was issued or paid.`;
    if (!window.confirm(confirmationMessage)) return;

    setInvoices((previous) => previous.filter((item) => item.id !== invoiceId));
    setDeletedInvoices((previous) => [{ ...invoice, deletedAt: new Date().toISOString() }, ...previous]);
    setInvoiceMessage(
      isUnissued
        ? `${invoice.invoiceNumber} deleted before issue. Its completed shifts are available again for a replacement invoice.`
        : `${invoice.invoiceNumber} moved to Deleted invoices. Its shifts remain protected from duplicate billing.`
    );
  }

  function getInvoiceDetails(invoice: InvoiceRecord) {
    const customer = customers.find((item) => item.id === invoice.customerId);
    const invoiceShifts = invoice.shiftIds
      .map((shiftId) => shifts.find((shift) => shift.id === shiftId))
      .filter((shift): shift is Shift => Boolean(shift))
      .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
    return { customer, invoiceShifts };
  }

  function downloadInvoicePdf(invoice: InvoiceRecord) {
    const { customer, invoiceShifts } = getInvoiceDetails(invoice);
    const pdf = new jsPDF({ unit: "mm", format: "a4" });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 18;
    const navy: [number, number, number] = [25, 55, 79];
    const pale: [number, number, number] = [241, 245, 249];
    const muted: [number, number, number] = [100, 116, 139];
    const money = (amount: number) => `£${amount.toFixed(2)}`;
    const dateText = (value: string) =>
      value ? new Date(`${value}T12:00:00`).toLocaleDateString("en-GB") : "";
    let y = 18;

    pdf.setFillColor(...navy);
    pdf.rect(0, 0, pageWidth, 49, "F");
    pdf.setTextColor(255, 255, 255);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(20);
    pdf.text(businessSettings.businessName.trim() || "My Business", margin, 20);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    const businessLines = [businessSettings.address, businessSettings.email, businessSettings.phone].filter(Boolean);
    if (businessLines.length) pdf.text(businessLines, margin, 28);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(22);
    pdf.text("INVOICE", pageWidth - margin, 21, { align: "right" });
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(10);
    pdf.text(invoice.invoiceNumber, pageWidth - margin, 29, { align: "right" });

    y = 61;
    pdf.setTextColor(...navy);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(9);
    pdf.text("BILL TO", margin, y);
    pdf.text("INVOICE DETAILS", pageWidth / 2 + 5, y);
    y += 7;

    pdf.setTextColor(35, 49, 63);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(11);
    pdf.text(customer?.name || "Customer", margin, y);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    const customerLines = [customer?.address || "", customer?.email || "", customer?.phone || ""].filter(Boolean);
    if (customerLines.length) pdf.text(customerLines, margin, y + 6);
    const metaX = pageWidth / 2 + 5;
    pdf.text(`Invoice date: ${dateText(invoice.invoiceDate)}`, metaX, y);
    pdf.text(`Payment due: ${dateText(invoice.dueDate)}`, metaX, y + 6);
    pdf.text(`Service period: ${dateText(invoice.periodStart)} - ${dateText(invoice.periodEnd)}`, metaX, y + 12);
    y += Math.max(27, customerLines.length * 4.5 + 10);

    const colDate = margin + 2;
    const colDetails = 48;
    const colHours = 139;
    const colAmount = pageWidth - margin - 2;
    const drawTableHeader = () => {
      pdf.setFillColor(...navy);
      pdf.rect(margin, y, pageWidth - margin * 2, 9, "F");
      pdf.setTextColor(255, 255, 255);
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(8);
      pdf.text("DATE", colDate, y + 6);
      pdf.text("VISIT DETAILS", colDetails, y + 6);
      pdf.text("HOURS", colHours, y + 6, { align: "right" });
      pdf.text("AMOUNT", colAmount, y + 6, { align: "right" });
      y += 9;
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(8);
    };
    drawTableHeader();

    let calculatedTotal = 0;
    invoiceShifts.forEach((shift, index) => {
      const detailLines = pdf.splitTextToSize(
        [`${shift.start} - ${shift.finish}`, ...shift.breakdown].join(" | "),
        83
      ) as string[];
      const rowHeight = Math.max(10, detailLines.length * 4 + 5);
      if (y + rowHeight > pageHeight - 35) {
        pdf.addPage();
        y = 20;
        drawTableHeader();
      }
      if (index % 2 === 0) {
        pdf.setFillColor(...pale);
        pdf.rect(margin, y, pageWidth - margin * 2, rowHeight, "F");
      }
      pdf.setTextColor(35, 49, 63);
      pdf.text(dateText(shift.date), colDate, y + 6);
      pdf.text(detailLines, colDetails, y + 5);
      pdf.text(shift.hours.toFixed(2), colHours, y + 6, { align: "right" });
      pdf.text(money(shift.total), colAmount, y + 6, { align: "right" });
      y += rowHeight;
      calculatedTotal += shift.total;
    });

    y += 8;
    if (y > pageHeight - 38) {
      pdf.addPage();
      y = 22;
    }
    pdf.setDrawColor(220, 226, 232);
    pdf.line(pageWidth - 75, y, pageWidth - margin, y);
    y += 8;
    pdf.setTextColor(...muted);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    pdf.text("Subtotal", pageWidth - 75, y);
    pdf.setTextColor(...navy);
    pdf.setFont("helvetica", "bold");
    pdf.text(money(calculatedTotal), pageWidth - margin, y, { align: "right" });
    y += 9;
    pdf.setFillColor(...navy);
    pdf.roundedRect(pageWidth - 82, y - 5, 64, 14, 2, 2, "F");
    pdf.setTextColor(255, 255, 255);
    pdf.setFontSize(10);
    pdf.text("TOTAL DUE", pageWidth - 78, y + 4);
    pdf.text(money(invoice.total), pageWidth - margin - 3, y + 4, { align: "right" });
    y += 22;
    pdf.setTextColor(...muted);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(8);
    pdf.text(
      customer?.paymentTerms ? `Payment terms: ${customer.paymentTerms}.` : "Please pay by the due date shown above.",
      margin,
      Math.min(y, pageHeight - 22)
    );
    pdf.text("Thank you for your business.", margin, Math.min(y + 5, pageHeight - 16));

    const pageCount = pdf.getNumberOfPages();
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      pdf.setPage(pageNumber);
      pdf.setDrawColor(226, 232, 240);
      pdf.line(margin, pageHeight - 12, pageWidth - margin, pageHeight - 12);
      pdf.setTextColor(...muted);
      pdf.setFontSize(7);
      pdf.text(`${businessSettings.businessName.trim() || "My Business"} - ${invoice.invoiceNumber}`, margin, pageHeight - 7);
      pdf.text(`Page ${pageNumber} of ${pageCount}`, pageWidth - margin, pageHeight - 7, { align: "right" });
    }
    pdf.save(`${invoice.invoiceNumber}.pdf`);
  }

  function renderInvoiceRecord(
    invoice: InvoiceRecord,
    section: "draft" | "approved" | "open" | "paid" | "deleted"
  ) {
    return (
      <article className="customer-item invoice-saved-item" key={invoice.id}>
        <div className="customer-details">
          <h3>{invoice.invoiceNumber}</h3>
          <div className="invoice-preview-prominent-actions">
            <button
              type="button"
              className="invoice-preview-primary"
              onClick={() => setPreviewInvoiceId(invoice.id)}
            >
              <span aria-hidden="true">▣</span> Preview invoice
            </button>
            <button
              type="button"
              className="invoice-download-secondary"
              onClick={() => downloadInvoicePdf(invoice)}
            >
              Download PDF
            </button>
          </div>
          <p><strong>{customerName(invoice.customerId)}</strong></p>
          <p>Period: {new Date(`${invoice.periodStart}T12:00:00`).toLocaleDateString("en-GB")} – {new Date(`${invoice.periodEnd}T12:00:00`).toLocaleDateString("en-GB")}</p>
          <p>{invoice.shiftIds.length} completed shift(s)</p>
          <div className="invoice-saved-lines">
            {invoice.shiftIds.map((shiftId) => {
              const invoicedShift = shifts.find((shift) => shift.id === shiftId);
              if (!invoicedShift) return null;
              return <p key={shiftId}>{new Date(`${invoicedShift.date}T12:00:00`).toLocaleDateString("en-GB")} · {invoicedShift.start}–{invoicedShift.finish} · £{invoicedShift.total.toFixed(2)}</p>;
            })}
          </div>
          <p>Invoice date: {new Date(`${invoice.invoiceDate}T12:00:00`).toLocaleDateString("en-GB")}</p>
          <p>Payment due: {new Date(`${invoice.dueDate}T12:00:00`).toLocaleDateString("en-GB")}</p>
          {invoice.paidDate && <p>Paid on: {new Date(`${invoice.paidDate}T12:00:00`).toLocaleDateString("en-GB")}</p>}
          <strong>£{invoice.total.toFixed(2)}</strong>
          {section !== "deleted" && (invoice.status === "Open" || invoice.status === "Paid") && <>
            <p>Received: £{invoicePaidAmount(invoice.id).toFixed(2)} · Outstanding: £{Math.max(0, invoice.total - invoicePaidAmount(invoice.id)).toFixed(2)}</p>
            {payments.filter((payment) => payment.invoiceId === invoice.id).map((payment) => (
              <p key={payment.id}>Payment: £{payment.amount.toFixed(2)} on {new Date(`${payment.paymentDate}T12:00:00`).toLocaleDateString("en-GB")}{payment.paymentMethod ? ` · ${payment.paymentMethod}` : ""}{payment.reference ? ` · Ref: ${payment.reference}` : ""}</p>
            ))}
          </>}
          <p><strong>Status: {section === "deleted" ? `Deleted (${invoice.status})` : invoice.status}</strong></p>
          {invoice.deletedAt && <p>Deleted on: {new Date(invoice.deletedAt).toLocaleDateString("en-GB")}</p>}
        </div>
        <div className="customer-actions">
          {section === "draft" && <>
            <button type="button" className="add-button" onClick={() => approveInvoice(invoice.id)}>Approve</button>
            <button type="button" className="delete-button" onClick={() => deleteInvoiceDraft(invoice.id)}>Delete draft</button>
          </>}
          {section === "approved" && <>
            <button type="button" className="add-button" onClick={() => issueInvoice(invoice.id)}>Mark as issued / open</button>
            <button type="button" className="delete-button" onClick={() => deleteIssuedInvoice(invoice.id)}>Delete invoice</button>
          </>}
          {section === "open" && <>
            <button type="button" className="add-button" onClick={() => recordInvoicePayment(invoice.id)}>Record payment</button>
            <button type="button" className="delete-button" onClick={() => deleteIssuedInvoice(invoice.id)}>Delete invoice</button>
          </>}
          {section === "paid" && <button type="button" className="delete-button" onClick={() => deleteIssuedInvoice(invoice.id)}>Delete invoice</button>}
        </div>
      </article>
    );
  }

  function changeMonth(amount: number) {
    setViewMonth((previous) =>
      new Date(
        previous.getFullYear(),
        previous.getMonth() + amount,
        1
      )
    );
  }

  function selectDate(date: Date) {
    setSelectedDate(formatDate(date));
  }

  function changeSelectedWeek(amount: number) {
    const date = new Date(`${selectedDate}T12:00:00`);
    date.setDate(date.getDate() + amount * 7);
    setSelectedDate(formatDate(date));
    setViewMonth(new Date(date.getFullYear(), date.getMonth(), 1));
  }

  function goToCurrentWeek() {
    const today = new Date();
    setSelectedDate(formatDate(today));
    setViewMonth(new Date(today.getFullYear(), today.getMonth(), 1));
  }

  function openAddCustomer() {
    setCustomerForm(EMPTY_CUSTOMER);
    setEditingCustomer(null);
    setError("");
    setShowCustomerForm(true);
  }

  function editCustomer(customer: Customer) {
    setCustomerForm({
      name: customer.name,
      address: customer.address,
      email: customer.email,
      phone: customer.phone,
      billing: customer.billing,
      billingDate: customer.billingDate,
      paymentTerms: customer.paymentTerms,
    });

    setEditingCustomer(customer.id);
    setError("");
    setShowCustomerForm(true);
  }

  async function saveCustomer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setCustomersMessage("");

    if (!customerForm.name.trim()) {
      setError("Please enter a customer name.");
      return;
    }
    if (customerForm.billing === "Fortnightly" && !customerForm.billingDate) {
      setError("Please choose the first invoice date.");
      return;
    }
    if (!supabase) {
      setError("Supabase is not connected. Please check your connection settings.");
      return;
    }

    const termsMatch = customerForm.paymentTerms.match(/^(7|14|30) days$/);
    const paymentTermsDays = termsMatch ? Number(termsMatch[1]) : 14;
    const databaseRecord = {
      business_id: businessId,
      name: customerForm.name.trim(),
      address: customerForm.address.trim() || null,
      email: customerForm.email.trim() || null,
      phone: customerForm.phone.trim() || null,
      billing_cycle: customerForm.billing === "Fortnightly" ? "fortnightly" : "monthly",
      first_invoice_date: customerForm.billing === "Fortnightly" ? customerForm.billingDate : null,
      payment_terms_days: paymentTermsDays,
    };

    const result = editingCustomer
      ? await supabase.from("customers").update(databaseRecord).eq("id", editingCustomer).eq("business_id", businessId).select("id, name, address, email, phone, billing_cycle, first_invoice_date, payment_terms_days").single()
      : await supabase.from("customers").insert(databaseRecord).select("id, name, address, email, phone, billing_cycle, first_invoice_date, payment_terms_days").single();

    if (result.error || !result.data) {
      setError(`Could not save customer: ${result.error?.message || "No customer record was returned."}`);
      return;
    }

    const row = result.data;
    const savedCustomer: Customer = {
      id: row.id,
      name: row.name || "",
      address: row.address || "",
      email: row.email || "",
      phone: row.phone || "",
      billing: row.billing_cycle === "fortnightly" ? "Fortnightly" : "Monthly",
      billingDate: row.first_invoice_date || "",
      paymentTerms: `${row.payment_terms_days ?? 14} days`,
    };
    setCustomers((previous) => editingCustomer
      ? previous.map((customer) => customer.id === editingCustomer ? savedCustomer : customer)
      : [...previous, savedCustomer].sort((a, b) => a.name.localeCompare(b.name))
    );
    setShowCustomerForm(false);
    setEditingCustomer(null);
    setCustomerForm(EMPTY_CUSTOMER);
  }

  async function deleteCustomer(id: string) {
    if (
      shifts.some((shift) => shift.customerId === id) ||
      scheduleHistory.some((shift) => shift.customerId === id) ||
      activeClock?.customerId === id
    ) {
      alert("This customer has appointments recorded. Keep their record to protect your rota and history.");
      return;
    }
    if (!window.confirm("Delete this customer?")) return;
    if (!supabase) {
      setCustomersMessage("Supabase is not connected.");
      return;
    }
    const { error: deleteError } = await supabase
      .from("customers")
      .delete()
      .eq("id", id)
      .eq("business_id", businessId);
    if (deleteError) {
      setCustomersMessage(`Could not delete customer: ${deleteError.message}`);
      return;
    }
    setCustomers((previous) => previous.filter((customer) => customer.id !== id));
    setRotaPatterns((previous) => previous.filter((pattern) => pattern.customerId !== id));
  }

  function openAddShift(date: string) {
    setShiftForm({
      ...EMPTY_SHIFT,
      date,
    });

    setError("");
    setShowShiftForm(true);
  }

  function saveShift(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");

    if (!shiftForm.customerId) {
      setError("Please select a customer.");
      return;
    }
    if (!shiftForm.assignedWorkerId) {
      setError("Please assign this shift to a staff member.");
      return;
    }

    try {
      const calculation = calculateShift(
        shiftForm.date,
        shiftForm.start,
        shiftForm.finish
      );

      setShifts((previous) => [
        ...previous,
        {
          ...shiftForm,
          ...calculation,
          id: crypto.randomUUID(),
          status: "Scheduled",
        },
      ]);

      setSelectedDate(shiftForm.date);

      const shiftDate = new Date(
        `${shiftForm.date}T12:00:00`
      );

      setViewMonth(
        new Date(
          shiftDate.getFullYear(),
          shiftDate.getMonth(),
          1
        )
      );

      setShowShiftForm(false);
      setShiftForm(EMPTY_SHIFT);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to calculate shift."
      );
    }
  }

  function cancelShift(id: string) {
    const shift = shifts.find((item) => item.id === id);
    if (!shift) return;

    if (!window.confirm("Cancel this appointment?")) return;

    // Keep the original appointment in the shifts list as Cancelled.
    // It will automatically appear in Schedule History.
    setShifts((previous) =>
      previous.map((item) =>
        item.id === id
          ? { ...item, status: "Cancelled" }
          : item
      )
    );
  }

  async function clockIn() {
    setClockMessage("");

    if (!clockCustomerId) {
      setClockMessage("Please choose a customer before clocking in.");
      return;
    }
    const nowForStartCheck = new Date();
    const isWeekendStart = nowForStartCheck.getDay() === 0 || nowForStartCheck.getDay() === 6;
    const startHour = nowForStartCheck.getHours();
    if (!isWeekendStart && startHour < 7) {
      setClockMessage("Weekday shifts cannot start before 7:00am.");
      return;
    }
    if (isWeekendStart && startHour < 6) {
      setClockMessage("Weekend shifts cannot start before 6:00am.");
      return;
    }
    if (activeClock) {
      setClockMessage("You are already clocked in. Please clock out first.");
      return;
    }
    if (!supabase) {
      setClockMessage("Cloud connection is unavailable. Please try again.");
      return;
    }

    const { data: existingActive, error: activeCheckError } = await supabase
      .from("shifts")
      .select("id, customer_id, actual_start")
      .eq("business_id", businessId)
      .eq("status", "in_progress")
      .not("actual_start", "is", null)
      .limit(1);

    if (activeCheckError) {
      setClockMessage(`Could not check for an existing clock-in: ${activeCheckError.message}`);
      return;
    }
    if (existingActive && existingActive.length > 0) {
      const existing = existingActive[0];
      setActiveClock({
        shiftId: existing.id,
        customerId: existing.customer_id,
        startedAt: existing.actual_start,
      });
      setClockMessage("An active clock-in already exists. The timer has been restored.");
      return;
    }

    const started = new Date();
    const startedAt = started.toISOString();
    const shiftId = crypto.randomUUID();
    const { error: insertError } = await supabase.from("shifts").insert({
      id: shiftId,
      business_id: businessId,
      customer_id: clockCustomerId,
      shift_date: formatDate(started),
      scheduled_start: started.toTimeString().slice(0, 5),
      scheduled_end: started.toTimeString().slice(0, 5),
      actual_start: startedAt,
      actual_end: null,
      status: "in_progress",
      notes: JSON.stringify({ app: "my-business", source: "time-recording" }),
    });

    if (insertError) {
      setClockMessage(`Could not save clock-in: ${insertError.message}`);
      return;
    }

    setActiveClock({ shiftId, customerId: clockCustomerId, startedAt });
    setClockNow(Date.now());
    setClockMessage(`Clocked in for ${customerName(clockCustomerId)}.`);
  }

  async function clockOut() {
    if (!activeClock) {
      setClockMessage("You are not currently clocked in.");
      return;
    }
    if (!supabase) {
      setClockMessage("Cloud connection is unavailable. Please try again.");
      return;
    }

    const startDate = new Date(activeClock.startedAt);
    const finishDate = new Date();
    const startTime = startDate.toTimeString().slice(0, 5);
    const finishTime = finishDate.toTimeString().slice(0, 5);
    const shiftDate = formatDate(startDate);

    try {
      const calculation = calculateShift(shiftDate, startTime, finishTime, true);
      const { error: updateError } = await supabase
        .from("shifts")
        .update({
          actual_end: finishDate.toISOString(),
          status: "completed",
          scheduled_end: finishTime,
        })
        .eq("id", activeClock.shiftId)
        .eq("business_id", businessId);

      if (updateError) {
        setClockMessage(`Could not save clock-out: ${updateError.message}`);
        return;
      }

      const completedShift: Shift = {
        id: activeClock.shiftId,
        customerId: activeClock.customerId,
        date: shiftDate,
        start: startTime,
        finish: finishTime,
        ...calculation,
        status: "Completed",
        actualStart: activeClock.startedAt,
        actualEnd: finishDate.toISOString(),
      };

      setShifts((previous) => [...previous.filter((item) => item.id !== completedShift.id), completedShift]);
      setSelectedDate(shiftDate);
      setViewMonth(new Date(startDate.getFullYear(), startDate.getMonth(), 1));
      setClockMessage(
        `Shift saved for ${customerName(activeClock.customerId)}. ${calculation.hours} billable hours · £${calculation.total.toFixed(2)}.`
      );
      setActiveClock(null);
      setClockNow(Date.now());
    } catch (err) {
      setClockMessage(err instanceof Error ? err.message : "Unable to save this recorded shift.");
    }
  }

  async function saveRotaPattern(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPatternMessage("");
    if (!patternForm.customerId) { setPatternMessage("Please choose a customer."); return; }
    if (patternForm.start === patternForm.finish) { setPatternMessage("Start and finish times cannot be identical."); return; }
    const duplicate = rotaPatterns.some((pattern) => pattern.active !== false &&
      pattern.customerId === patternForm.customerId && pattern.weekType === patternForm.weekType &&
      pattern.weekday === Number(patternForm.weekday) && pattern.start === patternForm.start && pattern.finish === patternForm.finish);
    if (duplicate) { setPatternMessage("That repeating shift is already saved."); return; }
    if (!supabase) { setPatternMessage("Supabase is not connected."); return; }
    const newId = crypto.randomUUID();
    const { data, error: saveError } = await supabase.from("rota_patterns").insert({
      id: newId,
      business_id: businessId,
      customer_id: patternForm.customerId,
      week_type: patternForm.weekType,
      day_of_week: Number(patternForm.weekday),
      start_time: patternForm.start,
      end_time: patternForm.finish,
      is_active: true,
    }).select("id").single();
    if (saveError || !data) {
      setPatternMessage(`Could not save repeating pattern: ${saveError?.message || "No record returned."}`);
      return;
    }
    setRotaPatterns((previous) => [...previous, {
      id: data.id, customerId: patternForm.customerId, weekType: patternForm.weekType,
      weekday: Number(patternForm.weekday), start: patternForm.start, finish: patternForm.finish, active: true,
    }]);
    setPatternForm(EMPTY_PATTERN);
    setPatternMessage("Repeating shift saved to the cloud. It will populate the calendar automatically.");
  }

  async function removePatternOccurrence(shift: Shift) {
    if (!shift.patternId) {
      cancelShift(shift.id);
      return;
    }

    if (
      !window.confirm(
        "Remove this visit only? Other repeating visits will remain."
      )
    ) {
      return;
    }

    const exceptionKey = `${shift.patternId}|${shift.date}`;
    if (!patternExceptions.includes(exceptionKey)) {
      if (!supabase) { setPatternMessage("Supabase is not connected."); return; }
      const { error: exceptionError } = await supabase.from("rota_exceptions").insert({
        business_id: businessId,
        customer_id: shift.customerId,
        pattern_id: shift.patternId,
        exception_date: shift.date,
        exception_type: "removed",
        notes: "Removed from repeating rota in My Business",
      });
      if (exceptionError) { setPatternMessage(`Could not save rota exception: ${exceptionError.message}`); return; }
      setPatternExceptions((previous) => [...previous, exceptionKey]);
    }

    // Keep the appointment as cancelled so it appears in history.
    setShifts((previous) =>
      previous.map((item) =>
        item.id === shift.id
          ? { ...item, status: "Cancelled" }
          : item
      )
    );
  }

  async function stopRotaPattern(id: string) {
    const pattern = rotaPatterns.find((item) => item.id === id);
    if (!pattern || pattern.active === false) return;

    if (!window.confirm(
      "Stop this repeating pattern? Future scheduled visits will be cancelled. Past and completed records will be kept."
    )) return;

    if (!supabase) { setPatternMessage("Supabase is not connected."); return; }

    const { error: stopError } = await supabase.from("rota_patterns")
      .update({ is_active: false }).eq("id", id).eq("business_id", businessId);
    if (stopError) {
      setPatternMessage(`Could not stop repeating pattern: ${stopError.message}`);
      return;
    }

    const today = formatDate(new Date());
    const futureShifts = shifts.filter((shift) =>
      shift.patternId === id && shift.date >= today && shift.status === "Scheduled"
    );

    if (futureShifts.length > 0) {
      const { error: cancelError } = await supabase.from("shifts")
        .update({ status: "cancelled" })
        .eq("business_id", businessId)
        .in("id", futureShifts.map((shift) => shift.id));
      if (cancelError) {
        setPatternMessage(`The pattern was stopped, but its future visits could not be cancelled: ${cancelError.message}`);
        // Still mark the pattern inactive locally so no new occurrences are generated.
        setRotaPatterns((previous) => previous.map((item) =>
          item.id === id ? { ...item, active: false } : item
        ));
        return;
      }

      setScheduleHistory((previous) => [
        ...previous,
        ...futureShifts.map((shift) => ({ ...shift, status: "Cancelled" as const })),
      ]);
      setShifts((previous) => previous.map((shift) =>
        futureShifts.some((future) => future.id === shift.id)
          ? { ...shift, status: "Cancelled" as const }
          : shift
      ));
    }

    setRotaPatterns((previous) => previous.map((item) =>
      item.id === id ? { ...item, active: false } : item
    ));
    setPatternMessage("Repeating pattern stopped. Future visits have been cancelled and will not be regenerated.");
  }

  async function stopAllCustomerPatterns(customerId: string) {
    const active = rotaPatterns.filter((pattern) =>
      pattern.customerId === customerId && pattern.active !== false
    );
    if (active.length === 0) return;

    if (!window.confirm(
      `Stop all ${active.length} active repeating pattern(s) for ${customerName(customerId)}? Future scheduled visits will be cancelled. Past and completed records will be kept.`
    )) return;

    if (!supabase) { setPatternMessage("Supabase is not connected."); return; }
    const ids = new Set(active.map((pattern) => pattern.id));
    const idList = [...ids];
    const { error: stopError } = await supabase.from("rota_patterns")
      .update({ is_active: false }).eq("business_id", businessId).in("id", idList);
    if (stopError) {
      setPatternMessage(`Could not stop repeating patterns: ${stopError.message}`);
      return;
    }

    const today = formatDate(new Date());
    const futureShifts = shifts.filter((shift) =>
      !!shift.patternId && ids.has(shift.patternId) &&
      shift.date >= today && shift.status === "Scheduled"
    );

    if (futureShifts.length > 0) {
      const { error: cancelError } = await supabase.from("shifts")
        .update({ status: "cancelled" })
        .eq("business_id", businessId)
        .in("id", futureShifts.map((shift) => shift.id));
      if (cancelError) {
        setRotaPatterns((previous) => previous.map((pattern) =>
          ids.has(pattern.id) ? { ...pattern, active: false } : pattern
        ));
        setPatternMessage(`Patterns were stopped, but some future visits could not be cancelled: ${cancelError.message}`);
        return;
      }

      setScheduleHistory((previous) => [
        ...previous,
        ...futureShifts.map((shift) => ({ ...shift, status: "Cancelled" as const })),
      ]);
      setShifts((previous) => previous.map((shift) =>
        futureShifts.some((future) => future.id === shift.id)
          ? { ...shift, status: "Cancelled" as const }
          : shift
      ));
    }

    setRotaPatterns((previous) => previous.map((pattern) =>
      ids.has(pattern.id) ? { ...pattern, active: false } : pattern
    ));
    setPatternMessage(`All repeating patterns for ${customerName(customerId)} have been stopped. Future visits will not be regenerated.`);
  }

  return (
    <div className="app">
      <header className="header">
        <div className="logo">
          {(businessSettings.businessName.trim() || "My Business")
            .split(/\\s+/)
            .filter(Boolean)
            .slice(0, 2)
            .map((word) => word[0].toUpperCase())
            .join("")}
        </div>
        <div className="header-business-title">
          <h1>{businessSettings.businessName.trim() || businessName || "My Business"}</h1>
          <p>Business Management</p>
          <span className="signed-in-details">{signedInUser.email} · {userRole}</span>
        </div>
        <button type="button" className="sign-out-button" onClick={() => void onSignOut()}>
          Sign out
        </button>
      </header>

      <nav className="navigation">
        {navigation.map((item) => (
          <button
            key={item.name}
            className={
              page === item.name
                ? "nav-button active"
                : "nav-button"
            }
            onClick={() => {
              setPage(item.name);
              setShowCustomerForm(false);
              setShowShiftForm(false);
            }}
          >
            {item.icon} {item.name}
          </button>
        ))}
      </nav>

      {page === "Dashboard" && (
        <>
          <section className="welcome">
            <h2>Welcome back!</h2>
            <p>Here's your business overview.</p>
          </section>

          <section className="summary">
            <p>Customers</p>
            <h2>{customers.length}</h2>
            <p>Actual earned today</p>
            <h2>£{actualEarningsToday.toFixed(2)}</h2>
          </section>

          <section className="dashboard">
            {navigation.slice(1).map((item) => (
              <button
                className="card"
                key={item.name}
                onClick={() => setPage(item.name)}
              >
                <span>{item.icon}</span>
                <h3>{item.name}</h3>
                <p>
                  {item.name === "Customers"
                    ? `${customers.length} customers`
                    : item.name === "My Rota"
                      ? `${shifts.filter((s) => s.status === "Scheduled" && s.date >= formatDate(new Date())).length} scheduled shifts`
                      : item.name === "Scheduling"
                        ? `${rotaPatterns.filter((p) => p.active !== false).length} active patterns`
                        : "Open " + item.name}
                </p>
              </button>
            ))}
          </section>
        </>
      )}

      {page === "Customers" && (
        <section className="panel customer-page">
          <div className="section-heading">
            <div>
              <h2>Customers</h2>
              <p>Manage customer details and billing.</p>
            </div>

            <button className="add-button" onClick={openAddCustomer}>
              + Add customer
            </button>
          </div>

          <p className="customer-count">
            {customersLoading ? "Loading customers…" : `${customers.length} customers saved`}
          </p>
          {customersMessage && <p className="error" role="alert">{customersMessage}</p>}

          {showCustomerForm && (
            <form className="customer-form" onSubmit={saveCustomer}>
              <h3>
                {editingCustomer ? "Edit customer" : "New customer"}
              </h3>

              <label>Customer name *</label>
              <input
                value={customerForm.name}
                onChange={(e) =>
                  setCustomerForm({
                    ...customerForm,
                    name: e.target.value,
                  })
                }
                required
              />

              <label>Address</label>
              <textarea
                value={customerForm.address}
                onChange={(e) =>
                  setCustomerForm({
                    ...customerForm,
                    address: e.target.value,
                  })
                }
                rows={3}
              />

              <label>Email address</label>
              <input
                type="email"
                value={customerForm.email}
                onChange={(e) =>
                  setCustomerForm({
                    ...customerForm,
                    email: e.target.value,
                  })
                }
              />

              <label>Telephone</label>
              <input
                type="tel"
                value={customerForm.phone}
                onChange={(e) =>
                  setCustomerForm({
                    ...customerForm,
                    phone: e.target.value,
                  })
                }
              />

              <label>Invoice frequency</label>
              <select
                value={customerForm.billing}
                onChange={(e) =>
                  setCustomerForm({
                    ...customerForm,
                    billing: e.target.value as "Monthly" | "Fortnightly",
                  })
                }
              >
                <option value="Monthly">Monthly</option>
                <option value="Fortnightly">Fortnightly</option>
              </select>

              {customerForm.billing === "Fortnightly" && (
                <>
                  <label>First invoice date *</label>
                  <input
                    type="date"
                    value={customerForm.billingDate}
                    onChange={(e) =>
                      setCustomerForm({
                        ...customerForm,
                        billingDate: e.target.value,
                      })
                    }
                    required
                  />
                  <p className="help-text">
                    Further invoice periods repeat every 14 days.
                  </p>
                </>
              )}

              <label>Payment terms</label>
              <select
                value={customerForm.paymentTerms}
                onChange={(e) =>
                  setCustomerForm({
                    ...customerForm,
                    paymentTerms: e.target.value,
                  })
                }
              >
                <option>7 days</option>
                <option>14 days</option>
                <option>30 days</option>
                <option>Due on receipt</option>
              </select>

              {error && <p className="error">{error}</p>}

              <div className="form-actions">
                <button type="submit">Save customer</button>
                <button
                  type="button"
                  className="cancel-button"
                  onClick={() => setShowCustomerForm(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {customers.length === 0 && !showCustomerForm && (
            <div className="empty-state">
              <span>👥</span>
              <h3>No customers added yet</h3>
              <p>Add a customer before creating your rota.</p>
              <button onClick={openAddCustomer}>
                Add your first customer
              </button>
            </div>
          )}

          <div className="customer-list">
            {customers.map((customer) => (
              <article className="customer-item" key={customer.id}>
                <div className="customer-details">
                  <h3>{customer.name}</h3>
                  <p>{customer.email || "No email added"}</p>
                  <p><strong>Billing frequency:</strong> {customer.billing}</p>
                  {customer.billing === "Fortnightly" ? (
                    <p>
                      <strong>First invoice date:</strong>{" "}
                      {customer.billingDate
                        ? new Date(`${customer.billingDate}T12:00:00`).toLocaleDateString("en-GB", {
                            day: "numeric",
                            month: "long",
                            year: "numeric",
                          })
                        : "Not set"}
                    </p>
                  ) : (
                    <p><strong>Invoice period:</strong> Calendar month (month end)</p>
                  )}
                  <p>
                    <strong>Payment terms:</strong>{" "}
                    {customer.paymentTerms || "Not set"}
                  </p>
                </div>

                <div className="customer-actions">
                  <button
                    className="edit-button"
                    onClick={() => editCustomer(customer)}
                  >
                    Edit
                  </button>
                  <button
                    className="delete-button"
                    onClick={() => deleteCustomer(customer.id)}
                  >
                    Delete
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {(page === "My Rota" || page === "General Rota") && (
        <section className="panel rota-page">
          <div className="section-heading">
            <div>
              <h2>{page === "General Rota" ? "General Rota" : "My Rota"}</h2>
              <p>{page === "General Rota" ? "All business visits, including assigned and covered shifts." : "Your personal week, shown one week at a time."}</p>
            </div>

          </div>
          {shiftsMessage && <p className="error" role="alert">{shiftsMessage}</p>}

          {page === "General Rota" ? (
            <>
          <div className="month-controls">
            <button className="month-arrow" onClick={() => changeMonth(-1)} aria-label="Previous month">‹</button>
            <h3>{viewMonth.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</h3>
            <button className="month-arrow" onClick={() => changeMonth(1)} aria-label="Next month">›</button>
          </div>

          <div className="calendar-grid">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(
              (day) => (
                <div className="calendar-heading" key={day}>
                  {day}
                </div>
              )
            )}

            {calendarDays.map((day) => {
              const date = formatDate(day);
              const isCurrentMonth =
                day.getMonth() === viewMonth.getMonth();

              const count = shiftsForCurrentRota.filter(
                (shift) =>
                  shift.date === date &&
                  shift.status !== "Cancelled" &&
                  (shift.date >= todayDate || shift.status === "Completed")
              ).length;

              return (
                <button
                  key={date}
                  className={[
                    "calendar-day",
                    isCurrentMonth ? "" : "outside-month",
                    selectedDate === date ? "selected" : "",
                  ].join(" ")}
                  onClick={() => selectDate(day)}
                >
                  <strong>{day.getDate()}</strong>
                  <small>Week {getWeekType(date)}</small>
                  {count > 0 && (
                    <em>
                      {count} {count === 1 ? "shift" : "shifts"}
                    </em>
                  )}
                </button>
              );
            })}
          </div>

          <div className="week-legend">
            <span>Week A: starts 7 December 2026</span>
            <span>Week B: alternating week</span>
          </div>
            </>
          ) : (
            <div className="month-controls" aria-label="Choose week">
              <button className="month-arrow" onClick={() => changeSelectedWeek(-1)} aria-label="Previous week">‹</button>
              <h3>{selectedWeekDays[0].toLocaleDateString("en-GB", { day: "numeric", month: "short" })} – {selectedWeekDays[6].toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</h3>
              <button className="month-arrow" onClick={() => changeSelectedWeek(1)} aria-label="Next week">›</button>
              <button type="button" className="cancel-button" onClick={goToCurrentWeek}>Today</button>
            </div>
          )}

          {page === "General Rota" && <div className="selected-date-heading">
            <div>
              <h3>
                {selectedDateObject.toLocaleDateString("en-GB", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                })}
              </h3>
              <p>Week {getWeekType(selectedDate)}</p>
            </div>

          </div>}

          {customers.length === 0 && (
            <div className="empty-state">
              <h3>Add a customer first</h3>
              <p>Your shifts need to be linked to a customer.</p>
              <button onClick={() => setPage("Customers")}>
                Go to customers
              </button>
            </div>
          )}


          {page === "General Rota" && <div className="selected-day-shifts">
            <h3>Shifts on selected date</h3>

            {selectedDayShifts.length === 0 && (
              <p className="no-shifts">
                No upcoming shifts scheduled for this date.
              </p>
            )}

            {selectedDayShifts.map((shift) => (
              <article className="rota-shift" key={shift.id}>
                <div>
                  <strong>{customerName(shift.customerId)}</strong>
                  <p>{shift.start} – {shift.finish}</p>
                  {shift.assignedWorkerId && <p>Assigned to: {staff.find((member) => member.id === shift.assignedWorkerId)?.name || "Staff member"}</p>}
                  {(() => { const cover = shiftCovers.find((item) => item.shiftId === shift.id); return cover ? <p><strong>Covered by: {cover.coverWorker}</strong></p> : null; })()}
                  <p>{shift.hours} billable hours</p>
                  {shift.breakdown.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                  <strong>
                    {shift.status === "Scheduled" ? "Estimated value: " : "Shift value: "}
                    £{shift.total.toFixed(2)}
                  </strong>
                </div>

                <button
                  className="delete-button"
                  onClick={() =>
                    shift.patternId
                      ? removePatternOccurrence(shift)
                      : cancelShift(shift.id)
                  }
                >
                  {shift.patternId ? "Remove this visit" : "Cancel shift"}
                </button>
              </article>
            ))}
          </div>}

          <div className="weekly-list">
            <h3>{page === "My Rota" ? "Your week" : "Full selected week"}</h3>

            {selectedWeekDays.map((day) => {
              const date = formatDate(day);
              const dayShifts = shiftsForCurrentRota.filter(
                (shift) =>
                  shift.date === date &&
                  shift.status !== "Cancelled" &&
                  (shift.date >= todayDate || shift.status === "Completed")
              );

              return (
                <article className="rota-day" key={date}>
                  <div className="rota-day-heading">
                    <div>
                      <strong>
                        {day.toLocaleDateString("en-GB", {
                          weekday: "long",
                          day: "numeric",
                          month: "short",
                        })}
                      </strong>
                      <p>
                        Week {getWeekType(date)} · {dayShifts.length} shifts
                      </p>
                    </div>

                  </div>

                  {dayShifts.map((shift) => (
                    <div className="rota-shift" key={shift.id}>
                      <div>
                        <strong>{customerName(shift.customerId)}</strong>
                        <p>{shift.start} – {shift.finish}</p>
                        {shift.assignedWorkerId && <p>Assigned to: {staff.find((member) => member.id === shift.assignedWorkerId)?.name || "Staff member"}</p>}
                        {(() => { const cover = shiftCovers.find((item) => item.shiftId === shift.id); return cover ? <p><strong>Covered by: {cover.coverWorker}</strong></p> : null; })()}
                        <p>{shift.hours} billable hours</p>
                        <strong>
                          {shift.status === "Scheduled" ? "Estimated value: " : "Shift value: "}
                          £{shift.total.toFixed(2)}
                        </strong>
                      </div>

                      <button
                        className="delete-button"
                        onClick={() =>
                          shift.patternId
                            ? removePatternOccurrence(shift)
                            : cancelShift(shift.id)
                        }
                      >
                        {shift.patternId ? "Remove this visit" : "Cancel"}
                      </button>
                    </div>
                  ))}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {page === "Scheduling" && (
        <section className="panel scheduling-page">
          <div className="section-heading">
            <div>
              <h2>Scheduling</h2>
              <p>
                Create and manage your regular Week A and Week B appointments.
              </p>
            </div>
          </div>

          <section className="pattern-section">
            <div className="section-heading">
              <div>
                <h3>One-off shifts</h3>
                <p>Add an individual visit without creating a repeating pattern.</p>
              </div>
              <button
                type="button"
                className="add-button"
                onClick={() => openAddShift(selectedDate)}
                disabled={customers.length === 0 || staff.filter((member) => member.active).length === 0}
              >
                + Add shift
              </button>
            </div>
            {customers.length === 0 && (
              <p className="no-shifts">Add a customer before creating a shift.</p>
            )}
            {staff.filter((member) => member.active).length === 0 && (
              <p className="no-shifts">Add an active staff member before creating a shift.</p>
            )}
            {shiftsMessage && <p className="error" role="alert">{shiftsMessage}</p>}
            {showShiftForm && (
              <form className="customer-form" onSubmit={saveShift}>
                <h3>Add a shift</h3>

                <label>Customer *</label>
                <select
                  value={shiftForm.customerId}
                  onChange={(e) => setShiftForm({ ...shiftForm, customerId: e.target.value })}
                  required
                >
                  <option value="">Choose a customer</option>
                  {customers.map((customer) => (
                    <option key={customer.id} value={customer.id}>{customer.name}</option>
                  ))}
                </select>

                <label>Assigned worker *</label>
                <select
                  value={shiftForm.assignedWorkerId}
                  onChange={(e) => setShiftForm({ ...shiftForm, assignedWorkerId: e.target.value })}
                  required
                >
                  <option value="">Choose a staff member</option>
                  {staff.filter((member) => member.active).map((member) => (
                    <option key={member.id} value={member.id}>{member.name}</option>
                  ))}
                </select>

                <label>Shift date *</label>
                <input
                  type="date"
                  value={shiftForm.date}
                  onChange={(e) => setShiftForm({ ...shiftForm, date: e.target.value })}
                  required
                />

                <label>Start time *</label>
                <input
                  type="time"
                  value={shiftForm.start}
                  onChange={(e) => setShiftForm({ ...shiftForm, start: e.target.value })}
                  required
                />

                <label>Finish time *</label>
                <input
                  type="time"
                  value={shiftForm.finish}
                  onChange={(e) => setShiftForm({ ...shiftForm, finish: e.target.value })}
                  required
                />

                {error && <p className="error">{error}</p>}

                <div className="form-actions">
                  <button type="submit">Save shift</button>
                  <button type="button" className="cancel-button" onClick={() => setShowShiftForm(false)}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </section>

          <section className="pattern-section">
            <h3>Repeating rota patterns</h3>
            <p>
              Save regular shifts for Week A or Week B. Active patterns
              populate each month as you view it.
            </p>

            {customers.length > 0 ? (
              <form className="customer-form" onSubmit={saveRotaPattern}>
                <h4>Add a repeating shift</h4>

                <label>Customer *</label>
                <select
                  value={patternForm.customerId}
                  onChange={(e) =>
                    setPatternForm({
                      ...patternForm,
                      customerId: e.target.value,
                    })
                  }
                  required
                >
                  <option value="">Choose a customer</option>
                  {customers.map((customer) => (
                    <option key={customer.id} value={customer.id}>
                      {customer.name}
                    </option>
                  ))}
                </select>

                <label>Rota week *</label>
                <select
                  value={patternForm.weekType}
                  onChange={(e) =>
                    setPatternForm({
                      ...patternForm,
                      weekType: e.target.value as "A" | "B",
                    })
                  }
                >
                  <option value="A">Week A</option>
                  <option value="B">Week B</option>
                </select>

                <label>Day of the week *</label>
                <select
                  value={patternForm.weekday}
                  onChange={(e) =>
                    setPatternForm({
                      ...patternForm,
                      weekday: e.target.value,
                    })
                  }
                >
                  <option value="0">Monday</option>
                  <option value="1">Tuesday</option>
                  <option value="2">Wednesday</option>
                  <option value="3">Thursday</option>
                  <option value="4">Friday</option>
                  <option value="5">Saturday</option>
                  <option value="6">Sunday</option>
                </select>

                <label>Start time *</label>
                <input
                  type="time"
                  value={patternForm.start}
                  onChange={(e) =>
                    setPatternForm({
                      ...patternForm,
                      start: e.target.value,
                    })
                  }
                  required
                />

                <label>Finish time *</label>
                <input
                  type="time"
                  value={patternForm.finish}
                  onChange={(e) =>
                    setPatternForm({
                      ...patternForm,
                      finish: e.target.value,
                    })
                  }
                  required
                />

                <div className="form-actions">
                  <button type="submit">Save repeating pattern</button>
                </div>
              </form>
            ) : (
              <p className="no-shifts">
                Add a customer before creating a repeating pattern.
              </p>
            )}

            {patternMessage && (
              <p className="pattern-message">{patternMessage}</p>
            )}

            <div className="pattern-list">
              <h4>Saved patterns</h4>

              {rotaPatterns.length === 0 && (
                <p className="no-shifts">
                  No repeating patterns saved yet.
                </p>
              )}

              {rotaPatterns.map((pattern) => (
                <article className="pattern-item" key={pattern.id}>
                  <div>
                    <strong>{customerName(pattern.customerId)}</strong>
                    <p>
                      Week {pattern.weekType} ·{" "}
                      {WEEKDAYS[pattern.weekday]} · {pattern.start}–{pattern.finish}
                    </p>
                  </div>

                  {pattern.active === false ? (
                    <span className="help-text">Stopped</span>
                  ) : (
                    <button
                      type="button"
                      className="delete-button"
                      onClick={() => stopRotaPattern(pattern.id)}
                    >
                      Stop repeating
                    </button>
                  )}
                </article>
              ))}

              {[
                ...new Set(
                  rotaPatterns
                    .filter((pattern) => pattern.active !== false)
                    .map((pattern) => pattern.customerId)
                ),
              ].map((customerId) => (
                <button
                  key={customerId}
                  type="button"
                  className="delete-button stop-customer-patterns"
                  onClick={() => stopAllCustomerPatterns(customerId)}
                >
                  Stop all patterns for {customerName(customerId)}
                </button>
              ))}
            </div>
          </section>

          <section className="pattern-section schedule-history">
            <h3>Schedule History</h3>
            <p>
              Your record of past appointments, completed appointments,
              cancelled appointments and future appointments removed
              when a repeating schedule was stopped.
            </p>

            {historyEntries.length === 0 ? (
              <p className="no-shifts">
                No appointments in your history yet.
              </p>
            ) : (
              <div className="pattern-list">
                {historyByCustomer.map(({ customer, entries }) => (
                  <details className="history-customer-group" key={customer.id}>
                    <summary>
                      <strong>{customer.name}</strong>
                      <span>
                        {entries.length} {entries.length === 1 ? "record" : "records"}
                      </span>
                    </summary>

                    <div className="history-customer-entries">
                      {entries.map((shift) => (
                        <article className="pattern-item" key={shift.id}>
                          <div>
                            <strong>
                              {new Date(`${shift.date}T12:00:00`).toLocaleDateString(
                                "en-GB",
                                {
                                  weekday: "long",
                                  day: "numeric",
                                  month: "long",
                                  year: "numeric",
                                }
                              )}
                            </strong>
                            <p>
                              {shift.start}–{shift.finish} · {shift.hours} billable
                              hours · £{shift.total.toFixed(2)}
                            </p>
                            <span className="help-text">
                              {shift.historyLabel}
                            </span>
                          </div>
                        </article>
                      ))}
                    </div>
                  </details>
                ))}
              </div>
            )}
          </section>
        </section>
      )}

      {page === "Time Recording" && (
        <section className="panel time-recording-page">
          <div className="section-heading">
            <div>
              <h2>Time Recording</h2>
              <p>Clock in when you arrive and clock out when your visit is finished.</p>
            </div>
          </div>

          <div className="time-clock-card">
            <p className="time-clock-label">
              {activeClock ? "TIME ELAPSED" : "READY TO RECORD"}
            </p>
            <div className="time-clock-display" aria-live="off">
              {elapsedDisplay}
            </div>
            {activeClock ? (
              <p className="time-clock-status">
                Clocked in for <strong>{customerName(activeClock.customerId)}</strong>
                <br />
                Started at{" "}
                {new Date(activeClock.startedAt).toLocaleTimeString("en-GB", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </p>
            ) : (
              <p className="time-clock-status">
                Choose a customer and press Clock In to start the timer.
              </p>
            )}
          </div>

          {customers.length > 0 ? (
            <div className="clock-customer-picker">
              <label htmlFor="clock-customer">Customer</label>
              <select
                id="clock-customer"
                value={activeClock ? activeClock.customerId : clockCustomerId}
                onChange={(event) => setClockCustomerId(event.target.value)}
                disabled={Boolean(activeClock)}
              >
                <option value="">Choose a customer</option>
                {customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="empty-state">
              <h3>No customers added yet</h3>
              <p>Add a customer before you can record a visit.</p>
              <button onClick={() => setPage("Customers")}>
                Go to customers
              </button>
            </div>
          )}

          <div className="clock-actions">
            <button
              type="button"
              className="clock-action-button clock-in-button"
              onClick={clockIn}
              disabled={Boolean(activeClock) || customers.length === 0}
            >
              <span>▶</span>
              Clock In
            </button>
            <button
              type="button"
              className="clock-action-button clock-out-button"
              onClick={clockOut}
              disabled={!activeClock}
            >
              <span>■</span>
              Clock Out
            </button>
          </div>

          {clockMessage && (
            <p className="clock-message" aria-live="polite">
              {clockMessage}
            </p>
          )}

          <p className="clock-help">
            Your recorded shift is saved as completed when you clock out.
            Billable time is rounded down to the nearest 15 minutes, and the
            correct hourly rates are calculated automatically.
          </p>
        </section>
      )}

      {page === "Invoices" && (
        <section className="panel invoice-page">
          <div className="section-heading">
            <div>
              <h2>Invoices</h2>
              <p>Prepare invoices from completed shifts, review the details and approve them when you are happy.</p>
            </div>
          </div>

          <div className="empty-state invoice-notice">
            <strong>Invoice preparation only</strong>
            <p>
              Preview and download professional navy-and-white PDF invoices for saved invoice records.
              Email sending will be added separately once secure email connections are configured.
            </p>
          </div>

          {customers.length === 0 ? (
            <div className="empty-state">
              <h3>No customers added yet</h3>
              <p>Add a customer before preparing an invoice.</p>
              <button onClick={() => setPage("Customers")}>Go to customers</button>
            </div>
          ) : (
            <>
              <div className="invoice-builder">
                <h3>Prepare a new invoice</h3>

                <label htmlFor="invoice-customer">Customer</label>
                <select
                  id="invoice-customer"
                  value={invoiceCustomerId}
                  onChange={(event) => {
                    setInvoiceCustomerId(event.target.value);
                    setSelectedInvoiceShiftIds([]);
                    setInvoiceMessage("");
                  }}
                >
                  <option value="">Choose a customer</option>
                  {customers.map((customer) => (
                    <option key={customer.id} value={customer.id}>
                      {customer.name}
                    </option>
                  ))}
                </select>

                {customers.find((customer) => customer.id === invoiceCustomerId) && (
                  <div className="invoice-customer-billing">
                    <strong>
                      {customers.find((customer) => customer.id === invoiceCustomerId)?.billing} billing
                    </strong>
                    <p>
                      {customers.find((customer) => customer.id === invoiceCustomerId)?.billing === "Monthly"
                        ? "Monthly billing normally covers a calendar month. Choose the dates you want to include below."
                        : `Fortnightly billing is anchored to the first invoice date (${customers.find((customer) => customer.id === invoiceCustomerId)?.billingDate || "not set"}). Choose the dates you want to include below.`}
                    </p>
                    <p>
                      Payment terms: {customers.find((customer) => customer.id === invoiceCustomerId)?.paymentTerms || "Not set"}
                    </p>
                  </div>
                )}

                <div className="invoice-period-fields">
                  <div>
                    <label htmlFor="invoice-period-start">Period from</label>
                    <input
                      id="invoice-period-start"
                      type="date"
                      value={invoicePeriodStart}
                      onChange={(event) => {
                        setInvoicePeriodStart(event.target.value);
                        setSelectedInvoiceShiftIds([]);
                      }}
                    />
                  </div>
                  <div>
                    <label htmlFor="invoice-period-end">Period to</label>
                    <input
                      id="invoice-period-end"
                      type="date"
                      value={invoicePeriodEnd}
                      onChange={(event) => {
                        setInvoicePeriodEnd(event.target.value);
                        setSelectedInvoiceShiftIds([]);
                      }}
                    />
                  </div>
                </div>

                <h4>Completed shifts available to invoice</h4>
                <p className="help-text">
                  Only completed, clocked-out shifts are listed. Scheduled shifts are not included.
                  Shifts already saved on another draft or approved invoice cannot be selected again.
                </p>

                {availableInvoiceShifts.length === 0 ? (
                  <p className="no-shifts">
                    No uninvoiced completed shifts for this customer in the selected date range.
                  </p>
                ) : (
                  <div className="invoice-shift-list">
                    {availableInvoiceShifts.map((shift) => (
                      <label className="invoice-shift-row" key={shift.id}>
                        <input
                          type="checkbox"
                          checked={selectedInvoiceShiftIds.includes(shift.id)}
                          onChange={() => toggleInvoiceShift(shift.id)}
                        />
                        <span>
                          <strong>
                            {new Date(`${shift.date}T12:00:00`).toLocaleDateString("en-GB", {
                              weekday: "short",
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                            })}
                          </strong>
                          <small>{shift.start}–{shift.finish} · {shift.hours} billable hours</small>
                          <small>{shift.breakdown.join(" · ")}</small>
                        </span>
                        <strong>£{shift.total.toFixed(2)}</strong>
                      </label>
                    ))}
                  </div>
                )}

                <div className="invoice-selection-total">
                  <span>{selectedInvoiceShifts.length} shift(s) selected</span>
                  <strong>Selected total: £{selectedInvoiceTotal.toFixed(2)}</strong>
                </div>

                <button
                  type="button"
                  className="add-button"
                  onClick={createInvoiceDraft}
                  disabled={selectedInvoiceShifts.length === 0}
                >
                  Save invoice draft
                </button>
              </div>

              {invoiceMessage && <p className="clock-message">{invoiceMessage}</p>}

              <div className="invoice-saved-list">
                <h3>Invoice records</h3>
                <details className="invoice-group" open>
                  <summary>Draft invoices ({invoices.filter((invoice) => invoice.status === "Draft").length})</summary>
                  {invoices.filter((invoice) => invoice.status === "Draft").length === 0 ? <p className="no-shifts">No draft invoices.</p> : invoices.filter((invoice) => invoice.status === "Draft").map((invoice) => renderInvoiceRecord(invoice, "draft"))}
                </details>
                <details className="invoice-group">
                  <summary>Approved – awaiting issue ({invoices.filter((invoice) => invoice.status === "Approved").length})</summary>
                  {invoices.filter((invoice) => invoice.status === "Approved").length === 0 ? <p className="no-shifts">No approved invoices awaiting issue.</p> : invoices.filter((invoice) => invoice.status === "Approved").map((invoice) => renderInvoiceRecord(invoice, "approved"))}
                </details>
                <details className="invoice-group">
                  <summary>Open invoices ({invoices.filter((invoice) => invoice.status === "Open").length})</summary>
                  {invoices.filter((invoice) => invoice.status === "Open").length === 0 ? <p className="no-shifts">No open invoices.</p> : invoices.filter((invoice) => invoice.status === "Open").map((invoice) => renderInvoiceRecord(invoice, "open"))}
                </details>
                <details className="invoice-group">
                  <summary>Paid invoices ({invoices.filter((invoice) => invoice.status === "Paid").length})</summary>
                  {invoices.filter((invoice) => invoice.status === "Paid").length === 0 ? <p className="no-shifts">No paid invoices.</p> : invoices.filter((invoice) => invoice.status === "Paid").map((invoice) => renderInvoiceRecord(invoice, "paid"))}
                </details>
                <details className="invoice-group">
                  <summary>Deleted drafts ({deletedDrafts.length})</summary>
                  {deletedDrafts.length === 0 ? <p className="no-shifts">No deleted drafts.</p> : deletedDrafts.map((invoice) => renderInvoiceRecord(invoice, "deleted"))}
                </details>
                <details className="invoice-group">
                  <summary>Deleted invoices ({deletedInvoices.length})</summary>
                  {deletedInvoices.length === 0 ? <p className="no-shifts">No deleted invoices.</p> : deletedInvoices.map((invoice) => renderInvoiceRecord(invoice, "deleted"))}
                </details>
              </div>
            </>
          )}
        </section>
      )}

      {page === "Business Settings" && (
        <section className="panel business-settings-page">
          <div className="section-heading">
            <div>
              <h2>Business Settings</h2>
              <p>Enter the business contact details that will appear on future invoices.</p>
            </div>
          </div>

          <form
            className="business-settings-form"
            onSubmit={async (event) => {
              event.preventDefault();
              setBusinessSettingsMessage("Saving business settings…");
              if (!supabase) {
                setBusinessSettingsMessage("Supabase is not connected. Settings were not saved.");
                return;
              }
              const cleanName = businessSettings.businessName.trim() || "My Business";
              const { error: businessSaveError } = await supabase
                .from("businesses")
                .update({ name: cleanName })
                .eq("id", businessId);
              if (businessSaveError) {
                setBusinessSettingsMessage(`Could not save business name: ${businessSaveError.message}`);
                return;
              }
              const { error: settingsSaveError } = await supabase
                .from("business_settings")
                .update({
                  business_email: businessSettings.email.trim(),
                  business_phone: businessSettings.phone.trim(),
                  business_address: businessSettings.address.trim(),
                  personal_worker_name: businessSettings.personalWorkerName.trim() || null,
                  vat_registered: businessSettings.vatRegistered,
                  vat_number: businessSettings.vatRegistered ? businessSettings.vatNumber.trim() : null,
                  default_payment_terms_days: businessSettings.defaultPaymentTermsDays,
                  invoice_prefix: businessSettings.invoicePrefix.trim() || "INV-",
                  updated_at: new Date().toISOString(),
                })
                .eq("business_id", businessId);
              if (settingsSaveError) {
                setBusinessSettingsMessage(`Business name saved, but other settings could not be saved: ${settingsSaveError.message}`);
                return;
              }
              const savedSettings = { ...businessSettings, businessName: cleanName, invoicePrefix: businessSettings.invoicePrefix.trim() || "INV-" };
              setBusinessSettings(savedSettings);
              localStorage.setItem("my-business-settings", JSON.stringify(savedSettings));
              setBusinessSettingsMessage("Business settings saved to the cloud successfully.");
            }}
          >
            <div className="business-settings-section">
              <h3>Business details</h3>
              <p className="help-text">You can use temporary details now and update them when your friend confirms the business information.</p>

              <label htmlFor="personal-worker-name">My name (for personal rota)</label>
              <input
                id="personal-worker-name"
                value={businessSettings.personalWorkerName}
                onChange={(event) => setBusinessSettings({ ...businessSettings, personalWorkerName: event.target.value })}
                placeholder="Enter your friend's name"
              />

              <label htmlFor="business-name">Business name</label>
              <input
                id="business-name"
                type="text"
                value={businessSettings.businessName}
                onChange={(event) => setBusinessSettings({ ...businessSettings, businessName: event.target.value })}
                placeholder="My Business"
              />

              <label htmlFor="business-email">Business email address</label>
              <input
                id="business-email"
                type="email"
                value={businessSettings.email}
                onChange={(event) => setBusinessSettings({ ...businessSettings, email: event.target.value })}
                placeholder="business@example.com"
              />

              <label htmlFor="business-phone">Business phone number</label>
              <input
                id="business-phone"
                type="tel"
                value={businessSettings.phone}
                onChange={(event) => setBusinessSettings({ ...businessSettings, phone: event.target.value })}
                placeholder="Business phone number"
              />

              <label htmlFor="business-address">Business address</label>
              <textarea
                id="business-address"
                rows={3}
                value={businessSettings.address}
                onChange={(event) => setBusinessSettings({ ...businessSettings, address: event.target.value })}
                placeholder="Business address (optional for now)"
              />

              <h3>VAT settings</h3>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={businessSettings.vatRegistered}
                  onChange={(event) => setBusinessSettings({ ...businessSettings, vatRegistered: event.target.checked })}
                />
                Business is VAT registered
              </label>
              {businessSettings.vatRegistered && (
                <>
                  <label htmlFor="vat-number">VAT registration number</label>
                  <input
                    id="vat-number"
                    type="text"
                    value={businessSettings.vatNumber}
                    onChange={(event) => setBusinessSettings({ ...businessSettings, vatNumber: event.target.value })}
                    placeholder="VAT registration number"
                  />
                  <p className="help-text">VAT registration details are saved, but VAT is not yet added to invoice totals.</p>
                </>
              )}

              <h3>Invoice and payment defaults</h3>
              <label htmlFor="default-payment-terms">Default payment terms</label>
              <select
                id="default-payment-terms"
                value={String(businessSettings.defaultPaymentTermsDays)}
                onChange={(event) => setBusinessSettings({ ...businessSettings, defaultPaymentTermsDays: Number(event.target.value) })}
              >
                <option value="7">7 days</option>
                <option value="14">14 days</option>
                <option value="30">30 days</option>
              </select>

              <label htmlFor="invoice-prefix">Invoice number prefix</label>
              <input
                id="invoice-prefix"
                type="text"
                value={businessSettings.invoicePrefix}
                onChange={(event) => setBusinessSettings({ ...businessSettings, invoicePrefix: event.target.value })}
                placeholder="INV-"
                maxLength={20}
              />
              <label htmlFor="next-invoice-number">Next invoice number</label>
              <input id="next-invoice-number" type="number" value={businessSettings.nextInvoiceNumber} readOnly />
              <p className="help-text">The next number is managed automatically and is never reused.</p>
            </div>

            <div className="business-settings-section email-connection-section">
              <h3>Email integration</h3>
              <p className="help-text">Choose the provider you expect to use. This records your preference only; it does not connect an account or send emails yet.</p>

              <label htmlFor="email-provider">Preferred email provider</label>
              <select
                id="email-provider"
                value={businessSettings.emailProvider}
                onChange={(event) => setBusinessSettings({
                  ...businessSettings,
                  emailProvider: event.target.value as BusinessSettings["emailProvider"],
                })}
              >
                <option>Not set up</option>
                <option>Gmail</option>
                <option>Microsoft 365 / Outlook</option>
                <option>Other provider (SMTP)</option>
              </select>

              <div className="email-connection-status">
                <span className="status-dot" />
                <div>
                  <strong>Not connected</strong>
                  <p>Secure email authorisation will be configured after the app has secure online hosting and a server-side connection.</p>
                </div>
              </div>

              <p className="security-note">
                Security note: do not enter or save email passwords, SMTP passwords, app passwords or API keys here. This screen is not designed to store credentials.
              </p>
            </div>

            {businessSettingsMessage && (
              <p className="settings-success-message" role="status">{businessSettingsMessage}</p>
            )}

            <div className="form-actions">
              <button type="submit" className="add-button">Save business settings</button>
            </div>
          </form>
        </section>
      )}

      {page === "Reports" && (
        <section className="panel reports-page">
          <div className="section-heading">
            <div>
              <h2>Business Reports</h2>
              <p>Review completed work, earnings and invoice payments for a selected period.</p>
            </div>
          </div>

          <div className="report-date-filter">
            <div>
              <label htmlFor="report-start-date">From</label>
              <input
                id="report-start-date"
                type="date"
                value={reportStartDate}
                max={reportEndDate}
                onChange={(event) => setReportStartDate(event.target.value)}
              />
            </div>
            <div>
              <label htmlFor="report-end-date">To</label>
              <input
                id="report-end-date"
                type="date"
                value={reportEndDate}
                min={reportStartDate}
                onChange={(event) => setReportEndDate(event.target.value)}
              />
            </div>
            <button
              type="button"
              className="cancel-button"
              onClick={() => {
                const now = new Date();
                setReportStartDate(formatDate(new Date(now.getFullYear(), now.getMonth(), 1)));
                setReportEndDate(formatDate(now));
              }}
            >
              This month
            </button>
            <button
              type="button"
              className="cancel-button"
              onClick={() => {
                setReportStartDate("2000-01-01");
                setReportEndDate(formatDate(new Date()));
              }}
            >
              All time
            </button>
          </div>

          <div className="report-period-label">
            Showing {new Date(`${reportStartDate}T12:00:00`).toLocaleDateString("en-GB")}
            {" "}to{" "}
            {new Date(`${reportEndDate}T12:00:00`).toLocaleDateString("en-GB")}
          </div>

          <div className="report-metric-grid">
            <article className="report-metric">
              <span>Completed work value</span>
              <strong>£{reportEarnings.toFixed(2)}</strong>
              <small>From completed shifts in this period</small>
            </article>
            <article className="report-metric">
              <span>Hours worked</span>
              <strong>{reportHours.toFixed(2)}</strong>
              <small>{reportCompletedShifts.length} completed visit(s)</small>
            </article>
            <article className="report-metric">
              <span>Invoices raised</span>
              <strong>£{reportInvoicedTotal.toFixed(2)}</strong>
              <small>{reportInvoices.length} issued invoice(s) dated in this period</small>
            </article>
            <article className="report-metric">
              <span>Payments received</span>
              <strong>£{reportPaidTotal.toFixed(2)}</strong>
              <small>{reportPaidInvoices.size} invoice(s) with payments in this period</small>
            </article>
          </div>

          <div className="report-payment-overview">
            <div>
              <span>Currently outstanding</span>
              <strong>£{outstandingTotal.toFixed(2)}</strong>
              <small>{outstandingInvoices.length} open invoice(s), across all dates</small>
            </div>
            <div>
              <span>Overdue invoices</span>
              <strong>{overdueInvoices.length}</strong>
              <small>Open invoices past their due date</small>
            </div>
          </div>

          <div className="report-section">
            <div className="report-section-heading">
              <div>
                <h3>Customer breakdown</h3>
                <p>Completed visits and their value during the selected period.</p>
              </div>
            </div>

            {customerReportRows.length === 0 ? (
              <p className="no-shifts">No completed shifts were found for this period.</p>
            ) : (
              <div className="report-table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Visits</th>
                      <th>Hours</th>
                      <th>Work value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {customerReportRows.map((row) => (
                      <tr key={row.customer.id}>
                        <td>{row.customer.name}</td>
                        <td>{row.visits}</td>
                        <td>{row.hours.toFixed(2)}</td>
                        <td>£{row.earnings.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th>Total</th>
                      <th>{reportCompletedShifts.length}</th>
                      <th>{reportHours.toFixed(2)}</th>
                      <th>£{reportEarnings.toFixed(2)}</th>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

          <div className="report-section">
            <div className="report-section-heading">
              <div>
                <h3>Outstanding invoice list</h3>
                <p>Open invoices that still need payment.</p>
              </div>
            </div>
            {outstandingInvoices.length === 0 ? (
              <p className="no-shifts">There are no outstanding invoices.</p>
            ) : (
              <div className="report-invoice-list">
                {outstandingInvoices
                  .slice()
                  .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
                  .map((invoice) => (
                    <div className="report-invoice-row" key={invoice.id}>
                      <div>
                        <strong>{invoice.invoiceNumber}</strong>
                        <span>{customerName(invoice.customerId)}</span>
                        <small>Due {new Date(`${invoice.dueDate}T12:00:00`).toLocaleDateString("en-GB")}</small>
                      </div>
                      <div className="report-invoice-amount">
                        <strong>£{Math.max(0, invoice.total - payments
                          .filter((payment) => payment.invoiceId === invoice.id)
                          .reduce((sum, payment) => sum + payment.amount, 0)).toFixed(2)}</strong>
                        {invoice.dueDate < todayDate && <span className="overdue-label">Overdue</span>}
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </div>

          {(!shiftsLoaded || !invoicesLoaded || !paymentsLoaded) ? (
            <p className="report-footnote">Loading report data from the cloud…</p>
          ) : (
            <p className="report-footnote">
              Reports use completed shifts, issued invoice records and payment records loaded from Supabase.
              Partial payments are counted on the date received. Draft invoices are excluded.
            </p>
          )}
        </section>
      )}

      {page === "Staff" && (
        <section className="panel">
          <div className="section-heading">
            <div><h2>Staff Management</h2><p>Manage the workers available for scheduling and shift cover. Staff members do not need their own login.</p></div>
          </div>
          <form className="customer-form" onSubmit={saveStaffMember}>
            <div className="form-grid">
              <div className="form-field"><label htmlFor="staff-name">Staff member name</label><input id="staff-name" value={staffForm.name} onChange={(event) => setStaffForm((current) => ({ ...current, name: event.target.value }))} required placeholder="Full name" /></div>
              <div className="form-field"><label htmlFor="staff-email">Email (optional)</label><input id="staff-email" type="email" value={staffForm.email} onChange={(event) => setStaffForm((current) => ({ ...current, email: event.target.value }))} placeholder="name@example.com" /></div>
              <div className="form-field"><label htmlFor="staff-phone">Phone (optional)</label><input id="staff-phone" value={staffForm.phone} onChange={(event) => setStaffForm((current) => ({ ...current, phone: event.target.value }))} placeholder="Phone number" /></div>
            </div>
            <div className="form-actions"><button type="submit" className="add-button" disabled={staffSaving || !staffLoaded}>{staffSaving ? "Saving…" : "Add staff member"}</button></div>
            {staffMessage && <p role="status" className="settings-success-message">{staffMessage}</p>}
          </form>
          <div className="report-section">
            <div className="report-section-heading"><div><h3>Staff list</h3><p>Inactive staff are kept for historical records but are removed from the Shift Cover dropdowns.</p></div></div>
            {!staffLoaded ? <p className="no-shifts">Loading staff…</p> : staff.length === 0 ? <p className="no-shifts">No staff members added yet.</p> : (
              <div className="report-table-wrap"><table className="report-table"><thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Status</th><th>Action</th></tr></thead><tbody>
                {staff.map((member) => <tr key={member.id}><td>{member.name}</td><td>{member.email || "—"}</td><td>{member.phone || "—"}</td><td>{member.active ? "Active" : "Inactive"}</td><td><button type="button" className="cancel-button" onClick={() => void toggleStaffActive(member)}>{member.active ? "Deactivate" : "Reactivate"}</button></td></tr>)}
              </tbody></table></div>
            )}
          </div>
        </section>
      )}

      {page === "Shift Cover" && (
        <section className="panel">
          <div className="section-heading">
            <div>
              <h2>Shift Cover</h2>
              <p>Record who is covering a scheduled customer visit and why.</p>
            </div>
          </div>

          <form className="customer-form" onSubmit={saveShiftCover}>
            <div className="form-grid">
              <div className="form-field">
                <label htmlFor="cover-shift">Scheduled visit</label>
                <select
                  id="cover-shift"
                  value={shiftCoverForm.shiftId}
                  onChange={(event) => setShiftCoverForm((current) => ({ ...current, shiftId: event.target.value }))}
                  required
                >
                  <option value="">Choose a scheduled visit</option>
                  {shifts.filter((shift) => shift.status === "Scheduled").sort((a, b) => a.date.localeCompare(b.date)).map((shift) => (
                    <option key={shift.id} value={shift.id}>
                      {customerName(shift.customerId)} — {new Date(`${shift.date}T12:00:00`).toLocaleDateString("en-GB")} ({shift.start}–{shift.finish})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="cover-original-worker">Original worker</label>
                <select id="cover-original-worker" required value={shiftCoverForm.originalWorker} onChange={(event) => setShiftCoverForm((current) => ({ ...current, originalWorker: event.target.value }))}>
                  <option value="">Choose original worker</option>
                  {staff.filter((member) => member.active).map((member) => <option key={member.id} value={member.name}>{member.name}</option>)}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="cover-worker">Cover worker</label>
                <select id="cover-worker" required value={shiftCoverForm.coverWorker} onChange={(event) => setShiftCoverForm((current) => ({ ...current, coverWorker: event.target.value }))}>
                  <option value="">Choose cover worker</option>
                  {staff.filter((member) => member.active).map((member) => <option key={member.id} value={member.name}>{member.name}</option>)}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="cover-reason">Reason for cover</label>
                <input id="cover-reason" value={shiftCoverForm.reason} onChange={(event) => setShiftCoverForm((current) => ({ ...current, reason: event.target.value }))} placeholder="e.g. Holiday, sickness, emergency" />
              </div>
              <div className="form-field" style={{ gridColumn: "1 / -1" }}>
                <label htmlFor="cover-notes">Notes</label>
                <textarea id="cover-notes" value={shiftCoverForm.notes} onChange={(event) => setShiftCoverForm((current) => ({ ...current, notes: event.target.value }))} rows={3} placeholder="Additional details (optional)" />
              </div>
            </div>
            <div className="form-actions">
              <button type="submit" className="add-button" disabled={shiftCoverSaving || !shiftCoversLoaded}>
                {shiftCoverSaving ? "Saving…" : "Save shift cover"}
              </button>
            </div>
            {shiftCoverMessage && <p role="status" className="settings-success-message">{shiftCoverMessage}</p>}
          </form>

          <div className="report-section">
            <div className="report-section-heading">
              <div><h3>Cover history</h3><p>Previous cover arrangements for this business.</p></div>
            </div>
            {!shiftCoversLoaded ? (
              <p className="no-shifts">Loading cover history…</p>
            ) : shiftCovers.length === 0 ? (
              <p className="no-shifts">No shift-cover arrangements have been recorded yet.</p>
            ) : (
              <div className="report-table-wrap">
                <table className="report-table">
                  <thead><tr><th>Date</th><th>Customer</th><th>Original worker</th><th>Cover worker</th><th>Reason</th><th>Notes</th></tr></thead>
                  <tbody>
                    {shiftCovers.map((cover) => (
                      <tr key={cover.id}>
                        <td>{new Date(`${cover.coverDate}T12:00:00`).toLocaleDateString("en-GB")}</td>
                        <td>{cover.customerId ? customerName(cover.customerId) : "—"}</td>
                        <td>{cover.originalWorker || "—"}</td>
                        <td>{cover.coverWorker}</td>
                        <td>{cover.reason || "—"}</td>
                        <td>{cover.notes || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {page !== "Dashboard" &&
        page !== "Customers" &&
        page !== "My Rota" &&
        page !== "General Rota" &&
        page !== "Scheduling" &&
        page !== "Time Recording" &&
        page !== "Invoices" &&
        page !== "Reports" &&
        page !== "Business Settings" &&
        page !== "Shift Cover" &&
        page !== "Staff" && (
          <section className="panel">
            <h2>{page}</h2>
            <p>This section will be developed in a later stage.</p>
            <button onClick={() => setPage("Dashboard")}>
              Back to dashboard
            </button>
          </section>
        )}

      <footer>My Business © 2026</footer>

      {previewInvoiceId && (() => {
        const previewInvoice = [...invoices, ...deletedDrafts, ...deletedInvoices]
          .find((invoice) => invoice.id === previewInvoiceId);
        if (!previewInvoice) return null;
        const { customer: previewCustomer, invoiceShifts: previewShifts } = getInvoiceDetails(previewInvoice);
        return (
          <div className="invoice-preview-backdrop" role="presentation" onClick={() => setPreviewInvoiceId(null)}>
            <section
              className="invoice-preview-dialog"
              role="dialog"
              aria-modal="true"
              aria-label={`Preview ${previewInvoice.invoiceNumber}`}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="invoice-preview-toolbar">
                <div><strong>Invoice preview</strong><span>{previewInvoice.invoiceNumber}</span></div>
                <div>
                  <button type="button" className="add-button" onClick={() => downloadInvoicePdf(previewInvoice)}>Download PDF</button>
                  <button type="button" className="cancel-button" onClick={() => setPreviewInvoiceId(null)}>Close</button>
                </div>
              </div>
              <div className="invoice-paper">
                <header className="invoice-paper-header">
                  <div>
                    <h2>{businessSettings.businessName.trim() || "My Business"}</h2>
                    {businessSettings.address && <p>{businessSettings.address}</p>}
                    {businessSettings.email && <p>{businessSettings.email}</p>}
                    {businessSettings.phone && <p>{businessSettings.phone}</p>}
                  </div>
                  <div className="invoice-paper-heading"><strong>INVOICE</strong><span>{previewInvoice.invoiceNumber}</span></div>
                </header>
                <div className="invoice-paper-meta">
                  <div>
                    <span className="invoice-paper-label">BILL TO</span>
                    <strong>{previewCustomer?.name || "Customer"}</strong>
                    {previewCustomer?.address && <span>{previewCustomer.address}</span>}
                    {previewCustomer?.email && <span>{previewCustomer.email}</span>}
                    {previewCustomer?.phone && <span>{previewCustomer.phone}</span>}
                  </div>
                  <div>
                    <span><b>Invoice date:</b> {new Date(`${previewInvoice.invoiceDate}T12:00:00`).toLocaleDateString("en-GB")}</span>
                    <span><b>Payment due:</b> {new Date(`${previewInvoice.dueDate}T12:00:00`).toLocaleDateString("en-GB")}</span>
                    <span><b>Service period:</b> {new Date(`${previewInvoice.periodStart}T12:00:00`).toLocaleDateString("en-GB")} – {new Date(`${previewInvoice.periodEnd}T12:00:00`).toLocaleDateString("en-GB")}</span>
                  </div>
                </div>
                <div className="invoice-paper-table-wrap">
                  <table className="invoice-paper-table">
                    <thead><tr><th>Date</th><th>Visit details</th><th>Hours</th><th>Amount</th></tr></thead>
                    <tbody>
                      {previewShifts.map((shift) => (
                        <tr key={shift.id}>
                          <td>{new Date(`${shift.date}T12:00:00`).toLocaleDateString("en-GB")}</td>
                          <td><strong>{shift.start}–{shift.finish}</strong><small>{shift.breakdown.join(" · ")}</small></td>
                          <td>{shift.hours.toFixed(2)}</td>
                          <td>£{shift.total.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="invoice-paper-total">
                  <span>Subtotal</span><strong>£{previewShifts.reduce((sum, shift) => sum + shift.total, 0).toFixed(2)}</strong>
                  <span className="invoice-paper-grand-label">Total due</span><strong className="invoice-paper-grand-total">£{previewInvoice.total.toFixed(2)}</strong>
                </div>
                <div className="invoice-paper-footer">
                  <strong>Payment terms</strong>
                  <p>{previewCustomer?.paymentTerms || "Please pay by the due date shown above."}</p>
                  <p>Thank you for your business.</p>
                </div>
              </div>
            </section>
          </div>
        );
      })()}

    </div>
  );
}

type BusinessAccess = {
  businessId: string;
  businessName: string;
  role: "admin" | "owner";
};

function LoginScreen() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");

    if (!supabase) {
      setMessage("Supabase settings are missing. Check the VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY values in your .env file, then restart the development server.");
      return;
    }

    setBusy(true);
    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    setBusy(false);

    if (error) setMessage(error.message);
  }

  return (
    <main className="auth-page">
      <section className="auth-card">
        <div className="auth-logo">MB</div>
        <p className="auth-eyebrow">BUSINESS MANAGEMENT</p>
        <h1>Welcome back</h1>
        <p className="auth-intro">Sign in securely to access My Business.</p>
        <form className="auth-form" onSubmit={signIn}>
          <label htmlFor="login-email">Email address</label>
          <input
            id="login-email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
            required
          />
          <label htmlFor="login-password">Password</label>
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Enter your password"
            required
          />
          {message && <p className="auth-error" role="alert">{message}</p>}
          <button className="auth-submit" type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <p className="auth-security-note">Your sign-in is handled by Supabase. Your password is not stored in this app.</p>
      </section>
    </main>
  );
}

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [accessLoading, setAccessLoading] = useState(false);
  const [access, setAccess] = useState<BusinessAccess | null>(null);
  const [accessError, setAccessError] = useState("");

  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return;
    }

    let active = true;
    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) setAccessError(error.message);
      setSession(data.session);
      setAuthLoading(false);
    });

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession);
      if (!nextSession) {
        setAccess(null);
        setAccessError("");
        setAccessLoading(false);
      }
    });

    return () => {
      active = false;
      authListener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!supabase || !session?.user) {
      setAccess(null);
      return;
    }

    let active = true;
    async function checkBusinessAccess() {
      setAccessLoading(true);
      setAccessError("");

      const { data: profile, error: profileError } = await supabase!
        .from("profiles")
        .select("role")
        .eq("id", session!.user.id)
        .maybeSingle();

      if (profileError) throw profileError;
      if (!profile || !["admin", "owner"].includes(profile.role)) {
        throw new Error("Your account does not have an authorised business role. Please contact the administrator.");
      }

      const { data: memberships, error: membershipError } = await supabase!
        .from("business_members")
        .select("business_id")
        .eq("user_id", session!.user.id);

      if (membershipError) throw membershipError;
      if (!memberships || memberships.length === 0) {
        throw new Error("Your login is valid, but it is not linked to a business yet. Please contact the administrator.");
      }

      const businessIds = memberships.map((item) => item.business_id);
      const { data: businesses, error: businessError } = await supabase!
        .from("businesses")
        .select("id, name")
        .in("id", businessIds);

      if (businessError) throw businessError;
      if (!businesses || businesses.length === 0) {
        throw new Error("Your business membership could not be verified. Please contact the administrator.");
      }

      if (active) {
        setAccess({
          businessId: businesses[0].id,
          businessName: businesses[0].name || "My Business",
          role: profile.role as "admin" | "owner",
        });
        setAccessLoading(false);
      }
    }

    checkBusinessAccess().catch((error: unknown) => {
      if (!active) return;
      setAccess(null);
      setAccessError(error instanceof Error ? error.message : "Unable to verify your business access.");
      setAccessLoading(false);
    });

    return () => { active = false; };
  }, [session]);

  async function signOut() {
    if (!supabase) return;
    const { error } = await supabase.auth.signOut();
    if (error) setAccessError(error.message);
  }

  if (authLoading || (session && accessLoading)) {
    return <main className="auth-page"><section className="auth-card auth-loading"><div className="auth-logo">MB</div><h1>My Business</h1><p>Checking your secure sign-in…</p></section></main>;
  }

  if (!session) return <LoginScreen />;

  if (!access) {
    return (
      <main className="auth-page">
        <section className="auth-card">
          <div className="auth-logo">MB</div>
          <h1>Business access needed</h1>
          <p className="auth-intro">{accessError || "We could not verify your business membership."}</p>
          <button className="auth-submit" type="button" onClick={() => void signOut()}>Sign out</button>
        </section>
      </main>
    );
  }

  return <BusinessApp onSignOut={signOut} signedInUser={session.user} businessName={access.businessName} userRole={access.role} businessId={access.businessId} />;
}

export default App;

