// ---------------------------------------------------------------------------
// Kopri Store — pure root state for a multi-Kopri ("multi-tenant") app.
//
// Root shape:
//   {
//     version: 2,
//     settings: { theme },
//     activeKopriId,
//     kopris: [ Book, ... ]      // one Book per Kopri (future: one tenant schema)
//   }
//
// A Book is exactly what the single-Kopri app used to persist:
//   { id, name, rules, members, loans, events, yearEnds }
//
// No React here — pure functions, unit-testable, portable to the backend.
// ---------------------------------------------------------------------------

import { DEFAULT_RULES } from "../lib/constants.js";
import { uid, todayISO, round2, formatDate } from "../lib/format.js";
import { buildDemoState } from "../lib/demoData.js";
import {
  loanReferralError,
  unpaidInterestEvents,
  effectiveChange,
  pickDepositRules,
  depositRulesChanged,
  FIRST_MONTH,
} from "../lib/calculations.js";

const INTEREST_TREATMENT_TYPES = ["INTEREST_CAPITALIZED", "INTEREST_TO_ARREARS", "INTEREST_WAIVED"];

export const ROOT_VERSION = 2;
export const DEFAULT_KOPRI_NAME = "My Kopri";

// ---------------------------------------------------------------------------
// Book construction
// ---------------------------------------------------------------------------

export function createBook({ name = DEFAULT_KOPRI_NAME, template = "empty" } = {}) {
  const base = { id: uid("k"), name, createdAt: todayISO() };
  if (template === "demo") {
    const demo = buildDemoState(name);
    return normalizeBook({ ...base, ...demo });
  }
  const rules = { ...DEFAULT_RULES, kopriName: name };
  return { ...base, rules, members: [], loans: [], events: [], yearEnds: [] };
}

export function demoBook(name = "Sunrise Kopri") {
  const demo = buildDemoState(name);
  return normalizeBook({ id: uid("k"), name, createdAt: todayISO(), ...demo });
}

// ---------------------------------------------------------------------------
// Migration — legacy single-Kopri state → root shape
// ---------------------------------------------------------------------------

export function isRoot(raw) {
  return !!raw && typeof raw === "object" && Array.isArray(raw.kopris) && raw.kopris.length > 0;
}

export function migrateRoot(raw) {
  // Already root-shaped (v2)?
  if (isRoot(raw)) {
    return sanitizeRoot(raw);
  }
  // Legacy single-Kopri state (v1): { version, rules, members, loans, events, yearEnds, settings }
  if (raw && typeof raw === "object" && Array.isArray(raw.events)) {
    const name = raw.rules?.kopriName || raw.name || DEFAULT_KOPRI_NAME;
    const book = {
      id: raw.kopriId || uid("k"),
      name,
      rules: raw.rules || { ...DEFAULT_RULES, kopriName: name },
      members: raw.members || [],
      loans: raw.loans || [],
      events: raw.events || [],
      yearEnds: raw.yearEnds || [],
    };
    return sanitizeRoot({
      version: ROOT_VERSION,
      settings: raw.settings || { theme: "light" },
      activeKopriId: book.id,
      kopris: [book],
    });
  }
  return null;
}

export function sanitizeRoot(root) {
  if (!root || !Array.isArray(root.kopris) || root.kopris.length === 0) return null;
  const kopris = root.kopris.map((b) => normalizeBook({ ...b, name: b.name || b.rules?.kopriName || DEFAULT_KOPRI_NAME }));
  const activeKopriId = kopris.some((k) => k.id === root.activeKopriId) ? root.activeKopriId : kopris[0].id;
  return {
    version: ROOT_VERSION,
    settings: root.settings || { theme: "light" },
    activeKopriId,
    kopris,
  };
}

// Fill in rules added in later versions, and give loans saved before late
// fees lived on the loan the Kopri's late-fee amounts.
const LOAN_LATE_FIELDS = ["lateAdditionalInterestRate", "lateFixedPenalty", "latePercentagePenalty"];

export function loanLateDefaults(rules) {
  return Object.fromEntries(LOAN_LATE_FIELDS.map((k) => [k, Number(rules?.[k] ?? DEFAULT_RULES[k])]));
}

export function normalizeBook(book) {
  const rules = { ...DEFAULT_RULES, ...(book.rules || {}) };
  const late = loanLateDefaults(rules);
  const loans = (book.loans || []).map((l) =>
    LOAN_LATE_FIELDS.every((k) => l[k] !== undefined) ? l : { ...late, ...l }
  );
  return { ...book, rules, loans };
}

export function seedRoot() {
  const book = demoBook();
  return sanitizeRoot({ version: ROOT_VERSION, settings: { theme: "light" }, activeKopriId: book.id, kopris: [book] });
}


// ---------------------------------------------------------------------------
// Closed years
//
// A financial year is closed once its profit split is saved on the Year End
// page. From then on nothing dated in that year (or earlier) can be added,
// changed or deleted, and the year's own payout entries stay as they are.
// "Reopen year" (latest closed year first) undoes the split and payouts so
// the year can be corrected and closed again.
// ---------------------------------------------------------------------------

const YEAR_END_TYPES = ["PROFIT_ALLOCATION", "MEMBER_SETTLEMENT", "MANAGER_PAYOUT"];

// The last date that is locked, or "" when no year is closed.
export function closedThrough(book) {
  return (book?.yearEnds || []).reduce((max, y) => (y.yearEndDate && y.yearEndDate > max ? y.yearEndDate : max), "");
}

export function latestClosedYear(book) {
  const through = closedThrough(book);
  return (book?.yearEnds || []).find((y) => y.yearEndDate === through) || null;
}

// Which year-end an entry was made by (payouts are dated on the day they
// were paid, after the year itself).
function yearEndTag(e) {
  if (e.yearEnd) return String(e.yearEnd);
  if (YEAR_END_TYPES.includes(e.type)) {
    const m = /^FY (\d{4})\b/.exec(e.description || "");
    if (m) return m[1];
  }
  return "";
}

export function isEventLocked(book, e) {
  if (!e) return false;
  const through = closedThrough(book);
  if (!through) return false;
  if (e.date && e.date <= through) return true;
  const tag = yearEndTag(e);
  return !!tag && (book.yearEnds || []).some((y) => y.year === tag);
}

function lockMessage(book) {
  const through = closedThrough(book);
  return `The books are closed up to ${formatDate(through)}. To change anything before then, reopen the year on the Year End page.`;
}

// Why an action is refused because of a closed year, or "" when it is fine.
export function lockError(book, action) {
  const through = closedThrough(book);
  if (!book || !through) return "";
  const locked = (date) => !!date && date <= through;
  const lockedMonth = (ym) => !!ym && ym <= through.slice(0, 7);
  switch (action.type) {
    case "ADD_EVENT":
      return locked(action.event?.date || todayISO()) ? lockMessage(book) : "";
    case "UPDATE_EVENT": {
      const e = book.events.find((x) => x.id === action.id);
      return isEventLocked(book, e) || locked(action.patch?.date) ? lockMessage(book) : "";
    }
    case "DELETE_EVENT":
      return isEventLocked(book, book.events.find((x) => x.id === action.id)) ? lockMessage(book) : "";
    case "ADD_LOAN":
      return action.disbursement && locked(action.loan?.startDate || todayISO()) ? lockMessage(book) : "";
    case "UPDATE_LOAN": {
      const old = book.loans.find((l) => l.id === action.id);
      if (!old) return "";
      const p = action.patch || {};
      const moves = ["principal", "startDate", "memberId"].some((k) => k in p && String(p[k]) !== String(old[k]));
      return moves && (locked(old.startDate) || locked(p.startDate)) ? lockMessage(book) : "";
    }
    case "UPDATE_RULES":
      return depositRulesChanged(book.rules, action.rules) && lockedMonth(action.effectiveFrom)
        ? `Deposit rules can't change for a closed year. Pick a month after ${formatDate(through)}.`
        : "";
    case "UPDATE_MEMBER": {
      const m = book.members.find((x) => x.id === action.id);
      const p = action.patch || {};
      const changes = m && "monthlyDeposit" in p && String(p.monthlyDeposit ?? "") !== String(m.monthlyDeposit ?? "");
      return changes && lockedMonth(action.effectiveFrom)
        ? `The deposit amount can't change for a closed year. Pick a month after ${formatDate(through)}.`
        : "";
    }
    case "SAVE_YEAR_END":
      return locked(action.yearEnd?.yearEndDate) ? `FY ${action.yearEnd.year} is already closed. Reopen it first.` : "";
    case "REOPEN_YEAR_END": {
      const latest = latestClosedYear(book);
      if (!latest) return "";
      return latest.year !== String(action.year) ? `Reopen FY ${latest.year} first. Years reopen newest first.` : "";
    }
    default:
      return "";
  }
}

// ---------------------------------------------------------------------------
// Book-level reducer — the old single-Kopri reducer, unchanged semantics
// ---------------------------------------------------------------------------

function bookReducer(book, action) {
  if (lockError(book, action)) return book;
  switch (action.type) {
    case "ADD_MEMBER": {
      const member = { id: uid("m"), joinedAt: todayISO(), status: "active", role: "depositor", notes: "", phone: "", email: "", ...action.member };
      let events = book.events;
      const opening = Number(action.openingContribution) || 0;
      if (opening > 0) {
        events = [
          ...events,
          {
            id: uid("ev"),
            date: todayISO(),
            type: "MEMBER_CONTRIBUTION",
            memberId: member.id,
            amount: opening,
            account: "cash",
            reference: "",
            description: "Opening contribution",
            lumpSum: true,
            createdAt: new Date().toISOString(),
          },
        ];
      }
      return { ...book, members: [...book.members, member], events };
    }

    case "UPDATE_MEMBER": {
      const update = (m) => {
        const next = { ...m, ...action.patch };
        // A new deposit amount applies from a chosen month (this month by
        // default); earlier months keep the amount they had.
        if ("monthlyDeposit" in action.patch && String(action.patch.monthlyDeposit ?? "") !== String(m.monthlyDeposit ?? "")) {
          // No deposits yet: nothing to protect, so it applies from the start.
          const hasDeposits = book.events.some((e) => e.memberId === m.id && e.type === "MEMBER_CONTRIBUTION");
          const from = action.effectiveFrom || (hasDeposits ? todayISO().slice(0, 7) : FIRST_MONTH);
          next.depositHistory = from <= FIRST_MONTH
            ? undefined
            : effectiveChange(m.depositHistory, { monthlyDeposit: m.monthlyDeposit }, { monthlyDeposit: next.monthlyDeposit }, from);
          if (!next.depositHistory) delete next.depositHistory;
        }
        // Remember when a member stopped, so their deposit schedule ends there.
        if (next.status === "inactive" && m.status !== "inactive" && !next.inactiveSince) next.inactiveSince = todayISO();
        if (next.status === "active") delete next.inactiveSince;
        return next;
      };
      return { ...book, members: book.members.map((m) => (m.id === action.id ? update(m) : m)) };
    }

    case "DELETE_MEMBER": {
      const hasHistory = book.events.some((e) => e.memberId === action.id);
      if (hasHistory) return book; // refuse: has ledger history — mark inactive instead
      return { ...book, members: book.members.filter((m) => m.id !== action.id) };
    }

    case "ADD_LOAN": {
      const loan = {
        id: uid("l"),
        status: "active",
        guarantorIds: [],
        referredById: "",
        security: "",
        notes: "",
        gracePeriodDays: 5,
        ...loanLateDefaults(book.rules),
        ...action.loan,
      };
      // Kopri rule: no loan without a member's referral.
      if (loanReferralError(loan, book.members, book.rules)) return book;
      // The disbursement is booked together with the loan, so a refused loan
      // never leaves cash going out in the ledger.
      const events = action.disbursement
        ? [
            ...book.events,
            {
              id: uid("ev"),
              date: loan.startDate || todayISO(),
              account: "cash",
              reference: "",
              description: "Loan disbursement",
              createdAt: new Date().toISOString(),
              ...action.disbursement,
              type: "LOAN_DISBURSEMENT",
              memberId: loan.memberId,
              loanId: loan.id,
              amount: Number(loan.principal),
            },
          ]
        : book.events;
      return { ...book, loans: [...book.loans, loan], events };
    }

    case "UPDATE_LOAN": {
      const old = book.loans.find((l) => l.id === action.id);
      if (!old) return book;
      const updated = { ...old, ...action.patch };
      // Keep the loan's disbursement entry in step with its amount, date and
      // borrower. Older entries were saved without a loanId, so fall back to
      // matching the original borrower, date and amount.
      const isDisbursement = (e) =>
        e.type === "LOAN_DISBURSEMENT" &&
        (e.loanId === old.id ||
          (!e.loanId && e.memberId === old.memberId && e.date === old.startDate && Number(e.amount) === Number(old.principal)));
      const target = book.events.find(isDisbursement);
      const events = target
        ? book.events.map((e) =>
            e.id === target.id
              ? { ...e, loanId: old.id, memberId: updated.memberId, date: updated.startDate, amount: Number(updated.principal) }
              : e
          )
        : book.events;
      return { ...book, loans: book.loans.map((l) => (l.id === action.id ? updated : l)), events };
    }

    case "ADD_EVENT": {
      const ev = {
        id: uid("ev"),
        date: todayISO(),
        account: "cash",
        memberId: "",
        loanId: "",
        reference: "",
        description: "",
        createdAt: new Date().toISOString(),
        ...action.event,
      };
      return { ...book, events: [...book.events, ev] };
    }

    case "DELETE_EVENT":
      return { ...book, events: book.events.filter((e) => e.id !== action.id) };

    case "UPDATE_EVENT":
      return {
        ...book,
        events: book.events.map((e) =>
          e.id === action.id ? { ...e, ...action.patch } : e
        ),
      };

    case "UPDATE_RULES": {
      const rules = { ...book.rules, ...action.rules };
      // Deposit amount / due day / deadline / late fee changes apply from a
      // chosen month (this month by default), so past months keep their grade.
      if (depositRulesChanged(book.rules, action.rules)) {
        const hasDeposits = book.events.some((e) => e.type === "MEMBER_CONTRIBUTION");
        const from = action.effectiveFrom || (hasDeposits ? todayISO().slice(0, 7) : FIRST_MONTH);
        if (from <= FIRST_MONTH) delete rules.depositRuleHistory;
        else rules.depositRuleHistory = effectiveChange(book.rules.depositRuleHistory, pickDepositRules(book.rules), pickDepositRules(rules), from);
      }
      return { ...book, rules };
    }

    case "REOPEN_YEAR_END": {
      const y = (book.yearEnds || []).find((x) => x.year === String(action.year));
      if (!y) return book;
      const year = String(y.year);
      const madeByYear = (e) =>
        (e.type === "PROFIT_ALLOCATION" && e.date === y.yearEndDate) ||
        (INTEREST_TREATMENT_TYPES.includes(e.type) && e.yearEnd === year) ||
        (YEAR_END_TYPES.includes(e.type) && yearEndTag(e) === year);
      return {
        ...book,
        yearEnds: book.yearEnds.filter((x) => x.year !== year),
        events: book.events.filter((e) => !madeByYear(e)),
      };
    }

    case "SAVE_YEAR_END": {
      const y = action.yearEnd;
      const rest = (book.yearEnds || []).filter((x) => x.year !== y.year);
      const allocationEvents = y.allocations
        .filter((a) => Math.abs(a.profitShare) > 0.5) // a negative share books the member's part of a loss
        .map((a) => ({
          id: uid("ev"),
          date: y.yearEndDate,
          type: "PROFIT_ALLOCATION",
          memberId: a.memberId,
          amount: a.profitShare,
          account: "cash",
          reference: "",
          description: `FY ${y.year} profit allocation`,
          yearEnd: String(y.year),
          createdAt: new Date().toISOString(),
        }));
      // Unpaid interest at year end: one non-cash entry per treated loan.
      const treatmentEvents = unpaidInterestEvents(y.unpaidInterest || [], y.year, y.yearEndDate).map((e) => ({
        id: uid("ev"),
        createdAt: new Date().toISOString(),
        ...e,
      }));
      const withoutOld = book.events.filter(
        (e) =>
          !(e.type === "PROFIT_ALLOCATION" && e.date === y.yearEndDate) &&
          !(INTEREST_TREATMENT_TYPES.includes(e.type) && e.yearEnd === String(y.year))
      );
      return { ...book, yearEnds: [...rest, { ...y, settled: false }], events: [...withoutOld, ...allocationEvents, ...treatmentEvents] };
    }

    case "SETTLE_YEAR_END": {
      const y = (book.yearEnds || []).find((x) => x.year === action.year);
      if (!y || y.settled) return book;
      const settlementEvents = y.allocations
        .filter((a) => a.settlement > 0.5)
        .map((a) => ({
          id: uid("ev"),
          date: action.date || todayISO(),
          type: "MEMBER_SETTLEMENT",
          memberId: a.memberId,
          amount: a.settlement,
          account: "cash",
          reference: "",
          description: `FY ${y.year} settlement payout (capital + profit)`,
          yearEnd: String(y.year),
          createdAt: new Date().toISOString(),
        }));
      // The manager's share was taken off profit at year end; pay it out now.
      const managerShare = round2(Number(y.managerCharges) || 0);
      if (managerShare > 0.5) {
        settlementEvents.push({
          id: uid("ev"),
          date: action.date || todayISO(),
          type: "MANAGER_PAYOUT",
          memberId: "",
          loanId: "",
          amount: managerShare,
          account: "cash",
          reference: "",
          description: `FY ${y.year} manager's share (${book.rules?.managerChargesRate ?? ""}% of profit)`,
          yearEnd: String(y.year),
          createdAt: new Date().toISOString(),
        });
      }
      return {
        ...book,
        yearEnds: book.yearEnds.map((x) => (x.year === action.year ? { ...x, settled: true, settledDate: action.date || todayISO() } : x)),
        events: [...book.events, ...settlementEvents],
      };
    }

    default:
      return book;
  }
}

// ---------------------------------------------------------------------------
// Root reducer
// ---------------------------------------------------------------------------

export function rootReducer(root, action) {
  switch (action.type) {
    // --- Tenant (Kopri) management ---

    case "ADD_KOPRI": {
      const book = createBook({ name: action.name, template: action.template });
      return {
        ...root,
        activeKopriId: book.id,
        kopris: [...root.kopris, book],
      };
    }

    case "SET_ACTIVE_KOPRI": {
      if (!root.kopris.some((k) => k.id === action.id)) return root;
      return { ...root, activeKopriId: action.id };
    }

    case "RENAME_KOPRI": {
      return {
        ...root,
        kopris: root.kopris.map((k) => (k.id === action.id ? { ...k, name: action.name, rules: { ...k.rules, kopriName: action.name } } : k)),
      };
    }

    case "DELETE_KOPRI": {
      if (root.kopris.length <= 1) return root; // always keep at least one Kopri
      const kopris = root.kopris.filter((k) => k.id !== action.id);
      const activeKopriId = root.activeKopriId === action.id ? kopris[0].id : root.activeKopriId;
      return { ...root, kopris, activeKopriId };
    }

    case "RESET_KOPRI_DEMO": {
      // Replace the contents of one Kopri with fresh demo data (keep id + name)
      return {
        ...root,
        kopris: root.kopris.map((k) => {
          if (k.id !== action.id) return k;
          const demo = buildDemoState(k.name);
          return normalizeBook({ id: k.id, name: k.name, createdAt: k.createdAt, ...demo });
        }),
      };
    }

    case "WIPE_ALL": {
      const book = createBook({ name: DEFAULT_KOPRI_NAME, template: "empty" });
      return sanitizeRoot({ version: ROOT_VERSION, settings: root.settings, activeKopriId: book.id, kopris: [book] });
    }

    // --- Global settings ---

    case "SET_THEME":
      return { ...root, settings: { ...root.settings, theme: action.theme } };

    case "SET_SETTINGS":
      return { ...root, settings: { ...root.settings, ...action.patch } };

    case "RESTORE_ROOT": {
      // Replace every Kopri with the ones from a backup file; this device
      // keeps its own theme and language.
      const incoming = sanitizeRoot(action.root);
      if (!incoming) return root;
      return { ...incoming, settings: { ...(incoming.settings || {}), ...(root.settings || {}) } };
    }

    case "LOAD_FROM_TAB": {
      // Cross-tab update: take incoming kopris but keep this tab's theme preference
      const incoming = sanitizeRoot(action.root);
      if (!incoming) return root;
      return { ...incoming, settings: { ...incoming.settings, theme: root.settings.theme } };
    }

    default: {
      // Kopri-scoped actions: resolve target book (action.kopriId ?? active) and apply
      const targetId = action.kopriId ?? root.activeKopriId;
      return {
        ...root,
        kopris: root.kopris.map((k) => (k.id === targetId ? bookReducer(k, action) : k)),
      };
    }
  }
}

export function activeBook(root) {
  return root?.kopris?.find((k) => k.id === root.activeKopriId) || root?.kopris?.[0] || null;
}

export function dataHash(root) {
  let h = 5381;
  const s = (root?.kopris || [])
    .map((k) => `${k.id}:${k.events.length}|${k.members.length}|${k.loans.length}|${(k.yearEnds || []).length}`)
    .join(",");
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}