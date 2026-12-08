import { useState, useMemo, useEffect, useRef } from "react";
import { useKopri } from "../state/KopriContext.jsx";
import { Modal, Button, Field, TextInput, NumberInput, Choice } from "./ui.jsx";
import {
  INTEREST_METHODS,
  INTEREST_COLLECTION,
  PRINCIPAL_REPAYMENT,
  LATE_RULES,
  UNPAID_INTEREST_RULES,
  UNPAID_INTEREST_LABELS,
  ACCOUNTS,
  EVENT_TYPES,
  MEMBER_ROLES,
} from "../lib/constants.js";
import {
  buildSchedule,
  deriveLoan,
  computeLateCharges,
  lateFeeFor,
  earlyClosureQuote,
  splitPayAmount,
  memberRole,
  monthlyDepositOf,
  FIRST_MONTH,
  isDepositor,
  eligibleReferrers,
  loanReferralError,
  deriveDeposits,
  addMonthsYM,
} from "../lib/calculations.js";
import { todayISO, formatINR, formatDate, formatNumber, round2, uid } from "../lib/format.js";

const rupee = (n) => formatINR(n, { precise: true });

function methodLabel(method) {
  if (method === INTEREST_METHODS.FLAT) return "Flat (on original loan principal)";
  if (method === INTEREST_METHODS.DAILY_OUTSTANDING) return "Daily outstanding (monthly rate × days in period ÷ 30)";
  return "Reducing balance (on outstanding at period start)";
}

function CalcRow({ label, value, formula, tone, strong }) {
  return (
    <div className={`calc-row${strong ? " calc-row-total" : ""}`}>
      <div>
        <div className={strong ? "" : "calc-label"}>{label}</div>
        {formula ? <div className="calc-formula">{formula}</div> : null}
      </div>
      <div className="calc-amt" style={tone ? { color: tone } : undefined}>
        {value}
      </div>
    </div>
  );
}

function InterestWorking({ loan, installment, instLeft, late, split, payMode, withLate, setWithLate, lateAmount, setLateAmount }) {
  const billedThisMonth = installment.interestDue;
  const carried = Number(installment.carriedIn) || 0;
  const periodInterest = Number(installment.periodInterest) || 0;
  const extraInterest = late?.lateInterest || 0;
  const penalty = late?.penalty || 0;
  const lateTotal = late?.total || 0;
  const totalInterest = round2(instLeft.interest + extraInterest);
  const installmentTotal = round2(instLeft.principal + instLeft.interest);
  const grand = round2(installmentTotal + lateTotal);

  return (
    <div className="calc-box">
      <div className="calc-sub">
        EMI {installment.index + 1} · due {formatDate(installment.dueDate)}
        {late?.isLate ? <span style={{ color: "var(--red)", fontWeight: 700 }}> · {late.daysLate} days late</span> : null}
      </div>
      <CalcRow label="Loan part still due" value={rupee(instLeft.principal)} />
      <CalcRow label="Interest still due" value={rupee(instLeft.interest)} />
      {lateTotal > 0.005 && <CalcRow label="Late charges" value={rupee(lateTotal)} tone="var(--amber)" />}
      <CalcRow label="Total if they pay everything" value={rupee(grand)} strong />
      {lateTotal > 0 && (
        <div style={{ marginTop: 10 }}>
          <label className="row" style={{ gap: 8, cursor: "pointer", alignItems: "flex-start" }}>
            <input type="checkbox" checked={withLate} onChange={(e) => setWithLate(e.target.checked)} style={{ marginTop: 3 }} />
            <span className="small">
              Also collect the late charges (<b>{rupee(lateTotal)}</b>)
            </span>
          </label>
          {withLate && (
            <div className="row late-amount-row" style={{ gap: 8, marginTop: 6, marginLeft: 24, flexWrap: "wrap" }}>
              <span className="small muted">Late fee to collect (₹)</span>
              <NumberInput
                value={lateAmount}
                min="0"
                onChange={(e) => setLateAmount(e.target.value)}
                style={{ maxWidth: 140 }}
                aria-label="Late fee to collect"
              />
            </div>
          )}
        </div>
      )}
      <details className="calc-details">
        <summary>How this is worked out</summary>
            <div className="calc-sub">
        Installment #{installment.index + 1} · due {formatDate(installment.dueDate)}
        {late?.asOf ? ` · paying ${formatDate(late.asOf)}` : ""}
      </div>

      <div className="calc-section-label">Scheduled interest (this installment)</div>
      <div className="small muted" style={{ marginBottom: 6 }}>
        {methodLabel(installment.interestMethod || loan.interestMethod)}
      </div>
      {installment.interestMethod === INTEREST_METHODS.FLAT || loan.interestMethod === INTEREST_METHODS.FLAT ? (
        <CalcRow
          label="This period’s interest"
          formula={`${rupee(Number(loan.principal) || 0)} original principal × ${installment.monthlyRatePct}% per month`}
          value={rupee(periodInterest)}
        />
      ) : (
        <>
          <CalcRow label="Outstanding at start of this period" value={rupee(installment.outstandingBefore)} />
          <CalcRow
            label="This period’s interest"
            formula={
              (installment.interestMethod || loan.interestMethod) === INTEREST_METHODS.DAILY_OUTSTANDING
                ? `${rupee(installment.outstandingBefore)} × ${installment.monthlyRatePct}% × ${installment.daysInPeriod} days ÷ 30`
                : `${rupee(installment.outstandingBefore)} × ${installment.monthlyRatePct}% per month`
            }
            value={rupee(periodInterest)}
          />
        </>
      )}
      {carried > 0.005 && (
        <CalcRow
          label="Plus interest accrued in earlier months of this collection"
          value={rupee(carried)}
        />
      )}
      <CalcRow label="Billed on this installment" value={rupee(billedThisMonth)} strong />
      {round2(billedThisMonth - instLeft.interest) > 0.005 && (
        <CalcRow label="Already paid on this installment" value={`− ${rupee(billedThisMonth - instLeft.interest)}`} />
      )}
      <CalcRow label="Scheduled interest still due" value={rupee(instLeft.interest)} tone="var(--text)" strong />

      {late && late.calendarDays > 0 && (
        <>
          <div className="calc-section-label">{late.isLate ? "Late period" : "Grace window"}</div>
          {late.isLate && (
            <div className="calc-late-flag">
              {late.chargeableDays} chargeable day{late.chargeableDays === 1 ? "" : "s"} past the {late.graceDays}-day grace
            </div>
          )}
          <CalcRow label="Due date" value={formatDate(late.dueDate)} />
          <CalcRow
            label={`${late.graceDays}-day grace ends`}
            value={formatDate(late.graceEnds)}
          />
          <CalcRow label="Payment date" value={formatDate(late.asOf)} />
          <CalcRow
            label="Days after due date"
            value={`${late.calendarDays} day${late.calendarDays === 1 ? "" : "s"}`}
          />
          <CalcRow label="Minus grace" value={`− ${late.graceDays}`} />
          <CalcRow
            label="Chargeable days"
            formula={`${late.chargeableDays} ÷ 30 = ${formatNumber(late.monthsLate, { precise: true })} months`}
            value={`${late.chargeableDays} days`}
            strong
          />
          <div className="small muted" style={{ margin: "6px 0 8px" }}>
            Late rule: <b>{late.lateRuleLabel}</b>
            {late.override?.mode === "waive" && <> · <b>late fee waived</b> on this installment</>}
            {late.override?.mode === "amount" && <> · late fee <b>set by hand</b> to {rupee(late.override.amount)} on this installment</>}
          </div>

          {late.isLate && late.lateRule === LATE_RULES.NORMAL_INTEREST && (
            <CalcRow
              label="Extra late interest"
              formula={`${rupee(late.principalBase)} unpaid principal × ${late.monthlyRatePct}% × ${late.chargeableDays} ÷ 30`}
              value={rupee(extraInterest)}
              tone="var(--amber)"
            />
          )}
          {late.isLate && late.lateRule === LATE_RULES.ADDITIONAL_INTEREST && (
            <CalcRow
              label="Extra late interest"
              formula={`${rupee(late.principalBase)} unpaid principal × (${late.monthlyRatePct}% + ${late.addRate}%) × ${late.chargeableDays} ÷ 30`}
              value={rupee(extraInterest)}
              tone="var(--amber)"
            />
          )}
          {late.isLate && late.lateRule === LATE_RULES.FIXED_PENALTY && (
            <CalcRow label="Fixed penalty (this installment)" value={rupee(penalty)} tone="var(--amber)" />
          )}
          {late.isLate && late.lateRule === LATE_RULES.PERCENTAGE_PENALTY && (
            <CalcRow
              label="Penalty"
              formula={`${late.pct}% × overdue ${rupee(late.penaltyBase)} (principal + interest still due)`}
              value={rupee(penalty)}
              tone="var(--amber)"
            />
          )}
          {late.lateRule === LATE_RULES.GRACE_ONLY && late.isLate && (
            <div className="small muted" style={{ marginBottom: 6 }}>
              After grace this loan does not add extra interest or a penalty. The interest figure stays the scheduled installment amount.
            </div>
          )}
          {!late.isLate && (
            <div className="small muted" style={{ marginBottom: 6 }}>
              Payment is still inside the {late.graceDays}-day grace window, so extra late interest is {rupee(0)}.
            </div>
          )}
        </>
      )}

      <div className="calc-section-label">How it adds up</div>
      <CalcRow label="Loan part still due" value={rupee(instLeft.principal)} />
      <CalcRow label="Scheduled interest still due" value={rupee(instLeft.interest)} />
      {extraInterest > 0.005 && <CalcRow label="Extra late interest" value={rupee(extraInterest)} tone="var(--amber)" />}
      {penalty > 0.005 && <CalcRow label="Late penalty" value={rupee(penalty)} tone="var(--amber)" />}
      <CalcRow
        label="Total interest this payment"
        formula={
          extraInterest > 0.005
            ? `${rupee(instLeft.interest)} scheduled + ${rupee(extraInterest)} extra late`
            : undefined
        }
        value={rupee(totalInterest)}
        strong
      />
      <CalcRow
        label="EMI (loan part + interest)"
        value={rupee(installmentTotal)}
        strong
      />
      {late?.alreadyCollected > 0.005 && (
        <CalcRow label="Late charges already collected on this installment" value={`− ${rupee(late.alreadyCollected)}`} />
      )}
      {lateTotal > 0.005 && (
        <CalcRow
          label="Plus late charges"
          value={rupee(lateTotal)}
          tone="var(--amber)"
        />
      )}
      <CalcRow label="To collect today if you take everything" value={rupee(grand)} strong />

      {payMode === "pi" && split && (
        <div className="small muted" style={{ marginTop: 8 }}>
          The amount field splits as <b>scheduled interest {rupee(split.interest)}</b> first, then{" "}
          <b>loan part {rupee(split.principal)}</b>
          {split.extra > 0 ? <> (includes {rupee(split.extra)} extra, counted as paying the loan early)</> : null}
          {lateTotal > 0.005 ? ". Late charges are not mixed into that split." : null}
        </div>
      )}

      </details>
    </div>
  );
}

// ------------------------------------------------------------ MemberForm
// Adds or edits a person's profile. Depositors pay a monthly deposit and share
// profit; borrowers only take loans (and need a member's referral).
function blankMember(rules, role) {
  return {
    name: "",
    role,
    phone: "",
    email: "",
    address: "",
    idProof: "",
    occupation: "",
    nominee: "",
    monthlyDeposit: String(rules?.defaultMonthlyDeposit ?? 5000),
    depositStartMonth: todayISO().slice(0, 7),
    joinedAt: todayISO(),
    status: "active",
    notes: "",
  };
}

// "From which month?" for a change to deposit rules. Months before the chosen
// one keep their old amount and dates, so they are not marked late afresh.
export function effectiveFromOptions(closedThrough) {
  const thisMonth = todayISO().slice(0, 7);
  const firstOpen = closedThrough ? addMonthsYM(closedThrough.slice(0, 7), 1) : FIRST_MONTH;
  return [
    [thisMonth, "From this month"],
    [addMonthsYM(thisMonth, 1), "From next month"],
    [firstOpen, closedThrough ? `All months since the books were closed (${formatDate(closedThrough)})` : "All months, also past ones (fixing a mistake)"],
  ];
}

export function EffectiveFromField({ value, onChange, what = "This change" }) {
  const { closedThrough } = useKopri();
  return (
    <Field label="Starts from" hint={`${what} only counts from this month. Earlier months keep what they had, so they are not marked late afresh.`}>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Starts from">
        {effectiveFromOptions(closedThrough).map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function MemberFormModal({ open, onClose, editMember = null, defaultRole = MEMBER_ROLES.DEPOSITOR, onCreated }) {
  const { state, addMember, updateMember, t } = useKopri();
  const [effectiveFrom, setEffectiveFrom] = useState(todayISO().slice(0, 7));
  const makeForm = () =>
    editMember
      ? {
          ...blankMember(state.rules, memberRole(editMember)),
          ...editMember,
          role: memberRole(editMember),
          monthlyDeposit: String(monthlyDepositOf(editMember, state.rules)),
          depositStartMonth: editMember.depositStartMonth || (editMember.joinedAt || todayISO()).slice(0, 7),
        }
      : blankMember(state.rules, defaultRole);
  const [form, setForm] = useState(makeForm);
  const [initialContribution, setInitialContribution] = useState("0");

  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setForm(makeForm());
      setInitialContribution("0");
      setEffectiveFrom(todayISO().slice(0, 7));
    }
    wasOpen.current = open;
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const deposits = form.role !== MEMBER_ROLES.BORROWER;
  const valid = form.name.trim().length > 0 && (!deposits || Number(form.monthlyDeposit) >= 0);
  // Changing the amount of someone who already pays: ask from which month.
  const amountChanged =
    !!editMember && deposits && Number(form.monthlyDeposit || 0) !== monthlyDepositOf(editMember, state.rules, todayISO().slice(0, 7));
  const hasDeposits = !!editMember && state.events.some((e) => e.memberId === editMember.id && e.type === "MEMBER_CONTRIBUTION");

  const submit = () => {
    if (!valid) return;
    const profile = {
      ...form,
      name: form.name.trim(),
      monthlyDeposit: deposits ? Number(form.monthlyDeposit) || 0 : 0,
      depositStartMonth: deposits ? form.depositStartMonth : "",
    };
    if (editMember) {
      // Leave the amount alone unless it really changed, so no history is made.
      if (!amountChanged) {
        if (editMember.monthlyDeposit === undefined) delete profile.monthlyDeposit;
        else profile.monthlyDeposit = editMember.monthlyDeposit;
      }
      if (updateMember(editMember.id, profile, amountChanged && hasDeposits ? effectiveFrom : undefined) === false) return;
    } else {
      const id = uid("m");
      addMember({ ...profile, id }, deposits ? Number(initialContribution) || 0 : 0);
      onCreated?.(id);
    }
    onClose();
  };

  const title = editMember ? "Edit details" : form.role === MEMBER_ROLES.BORROWER ? t("Add borrower") : t("Add member");

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      wide
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" onClick={submit} disabled={!valid}>
            {editMember ? t("Save") : form.role === MEMBER_ROLES.BORROWER ? t("Add borrower") : t("Add member")}
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={t("Full name")} className="grow" style={{ gridColumn: "1 / -1" }}>
          <TextInput value={form.name} onChange={set("name")} placeholder="e.g. Anita Fernandes" autoFocus />
        </Field>
        <Field
          label={t("Type")}
          className="grow"
          style={{ gridColumn: "1 / -1" }}
          hint={deposits ? t("Pays a monthly deposit and gets a share of the profit") : t("Only takes loans. A member must recommend them.")}
        >
          <Choice
            label={t("Type")}
            value={form.role}
            onChange={(v) => setForm((f) => ({ ...f, role: v }))}
            options={[
              [MEMBER_ROLES.DEPOSITOR, t("Member")],
              [MEMBER_ROLES.BOTH, t("Member + borrower")],
              [MEMBER_ROLES.BORROWER, t("Borrower only")],
            ]}
          />
        </Field>
        <Field label={t("Mobile number")} hint={t("Used for WhatsApp reminders and receipts")}>
          <input type="tel" inputMode="tel" autoComplete="tel" value={form.phone} onChange={set("phone")} placeholder="98220 12345" />
        </Field>
        {deposits && (
          <Field label={t("Monthly deposit (₹)")} hint={`Due on day ${state.rules.depositDueDay}, late after day ${state.rules.depositDeadlineDay}`}>
            <NumberInput value={form.monthlyDeposit} onChange={set("monthlyDeposit")} min="0" />
          </Field>
        )}
        {amountChanged && hasDeposits && <EffectiveFromField value={effectiveFrom} onChange={setEffectiveFrom} what="The new amount" />}
        {editMember && (
          <Field label="Status">
            <Choice
              label="Status"
              value={form.status}
              onChange={(v) => setForm((f) => ({ ...f, status: v }))}
              options={[
                ["active", "Active"],
                ["inactive", "Left the kopri"],
              ]}
            />
          </Field>
        )}

        <details className="more-options">
          <summary>{t("More details (optional)")}</summary>
          <div className="form-grid">
            {deposits && (
              <Field label="Deposits start from" hint="First month a deposit is due">
                <input type="month" value={form.depositStartMonth} onChange={set("depositStartMonth")} />
              </Field>
            )}
            {deposits && !editMember && (
              <Field label="Opening amount (₹)" hint="Optional one-off amount, not a monthly deposit">
                <NumberInput value={initialContribution} onChange={(e) => setInitialContribution(e.target.value)} min="0" />
              </Field>
            )}
            <Field label="Joined on">
              <input type="date" value={form.joinedAt} onChange={set("joinedAt")} />
            </Field>
            {deposits && (
              <Field label="Nominee">
                <TextInput value={form.nominee} onChange={set("nominee")} placeholder="Name and relation" />
              </Field>
            )}
            <Field label="Address" className="grow" style={{ gridColumn: "1 / -1" }}>
              <TextInput value={form.address} onChange={set("address")} placeholder="House, village / town, taluka" />
            </Field>
            <Field label="ID proof" hint="e.g. Aadhaar or PAN number">
              <TextInput value={form.idProof} onChange={set("idProof")} placeholder="Aadhaar XXXX 1234" />
            </Field>
            <Field label="Occupation">
              <TextInput value={form.occupation} onChange={set("occupation")} placeholder="e.g. Shop owner" />
            </Field>
            <Field label="Email">
              <input type="email" inputMode="email" value={form.email} onChange={set("email")} placeholder="name@example.com" />
            </Field>
            <Field label="Notes" className="grow" style={{ gridColumn: "1 / -1" }}>
              <TextInput value={form.notes} onChange={set("notes")} placeholder="Anything worth remembering" />
            </Field>
          </div>
        </details>
      </div>
    </Modal>
  );
}

// -------------------------------------------------------------- LoanForm
export function LoanFormModal({ open, onClose, editLoan = null, presetMemberId = "" }) {
  const { state, addLoan, updateLoan, t } = useKopri();
  const rules = state.rules;
  const [form, setForm] = useState(() =>
    editLoan
      ? { ...editLoan }
      : {
          memberId: presetMemberId || "",
          principal: "100000",
          rate: String(rules.defaultInterestRate ?? 2),
          rateUnit: rules.defaultRateUnit || "monthly",
          interestMethod: rules.defaultInterestMethod || INTEREST_METHODS.REDUCING_BALANCE,
          interestCollection: rules.defaultInterestCollection || INTEREST_COLLECTION.MONTHLY,
          principalRepayment: rules.defaultPrincipalRepayment || PRINCIPAL_REPAYMENT.MONTHLY,
          startDate: todayISO(),
          tenureMonths: "12",
          gracePeriodDays: String(rules.gracePeriodDays ?? 5),
          lateRule: rules.lateRule || LATE_RULES.NORMAL_INTEREST,
          unpaidInterestRule: rules.unpaidInterestRule || UNPAID_INTEREST_RULES.CARRY_FORWARD,
          lateAdditionalInterestRate: String(rules.lateAdditionalInterestRate ?? 1),
          lateFixedPenalty: String(rules.lateFixedPenalty ?? 100),
          latePercentagePenalty: String(rules.latePercentagePenalty ?? 2),
          referredById: "",
          security: "",
          notes: "",
          guarantorIds: [],
        }
  );
  const [showNewBorrower, setShowNewBorrower] = useState(false);
  // New loans go step by step: who → how much → check. Editing shows everything.
  const wizard = !editLoan;
  const [step, setStep] = useState(0);
  const wasOpenLoan = useRef(false);
  useEffect(() => {
    if (open && !wasOpenLoan.current) setStep(0);
    wasOpenLoan.current = open;
  }, [open]);
  const vis = (n) => (!wizard || step === n ? undefined : { display: "none" });
  const people = state.members.filter((m) => m.status === "active" || m.id === form.memberId);
  const referrers = eligibleReferrers(state.members, form.memberId);
  // Editing a loan made before the rule existed shouldn't force a referral.
  const referralNeeded = state.rules.requireReferral !== false && !(editLoan && !editLoan.referredById);
  const referralError = form.memberId && referralNeeded ? loanReferralError(form, state.members, state.rules) : "";

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // Custom repayment: one principal amount per month, which must add up to
  // the loan principal. Starts as an equal split whenever the size changes.
  const tenure = Math.max(0, Math.min(Math.floor(Number(form.tenureMonths) || 0), 600));
  const isCustom = form.principalRepayment === PRINCIPAL_REPAYMENT.CUSTOM;
  const [customRows, setCustomRows] = useState(() =>
    Array.isArray(editLoan?.customPrincipalSchedule) ? editLoan.customPrincipalSchedule.map(String) : []
  );
  useEffect(() => {
    if (!isCustom || tenure < 1 || customRows.length === tenure) return;
    const p = Number(form.principal) || 0;
    const base = Math.floor(p / tenure);
    setCustomRows(Array.from({ length: tenure }, (_, i) => String(i === tenure - 1 ? round2(p - base * (tenure - 1)) : base)));
  }, [isCustom, tenure]); // eslint-disable-line react-hooks/exhaustive-deps
  const customTotal = round2(customRows.reduce((a, v) => a + (Number(v) || 0), 0));
  const customOk = !isCustom || (customRows.length === tenure && Math.abs(customTotal - (Number(form.principal) || 0)) < 1);

  const valid = form.memberId && Number(form.principal) > 0 && Number(form.tenureMonths) > 0 && customOk && !referralError;
  const stepOk = [!!form.memberId && !referralError, Number(form.principal) > 0 && Number(form.tenureMonths) > 0, valid];

  // One plain sentence: what the borrower pays each month and in total.
  const summary = useMemo(() => {
    const p = Number(form.principal) || 0;
    if (p <= 0 || tenure < 1 || tenure > 600) return "";
    try {
      const sched = buildSchedule({
        ...form,
        principal: p,
        rate: Number(form.rate) || 0,
        tenureMonths: tenure,
        customPrincipalSchedule: isCustom ? customRows.map((v) => Number(v) || 0) : null,
      });
      if (!sched.length) return "";
      const totals = sched.map((i) => i.principalDue + i.interestDue);
      const interest = round2(sched.reduce((a, i) => a + i.interestDue, 0));
      const first = round2(totals[0]);
      const same = totals.every((t) => Math.abs(t - totals[0]) < 1);
      const name = state.members.find((m) => m.id === form.memberId)?.name.split(" ")[0] || "The borrower";
      return (same
        ? `${name} pays ${formatINR(first)} every month for ${sched.length} months. Total ${formatINR(p + interest)} (${formatINR(interest)} interest).`
        : `${name} pays ${formatINR(first)} first, ${sched.length} payments in all. Total ${formatINR(p + interest)} (${formatINR(interest)} interest).`
      ) + ` First payment due ${formatDate(sched[0].dueDate)}.`;
    } catch {
      return "";
    }
  }, [form, tenure, isCustom, customRows, state.members]);

  const submit = () => {
    if (!valid) return;
    const payload = {
      memberId: form.memberId,
      principal: Number(form.principal),
      rate: Number(form.rate),
      rateUnit: form.rateUnit,
      interestMethod: form.interestMethod,
      interestCollection: form.interestCollection,
      principalRepayment: form.principalRepayment,
      startDate: form.startDate,
      tenureMonths: Number(form.tenureMonths),
      gracePeriodDays: Number(form.gracePeriodDays) || 0,
      lateRule: form.lateRule,
      unpaidInterestRule: form.unpaidInterestRule,
      lateAdditionalInterestRate: Number(form.lateAdditionalInterestRate) || 0,
      lateFixedPenalty: Number(form.lateFixedPenalty) || 0,
      latePercentagePenalty: Number(form.latePercentagePenalty) || 0,
      referredById: form.referredById || "",
      security: form.security,
      notes: form.notes,
      guarantorIds: Array.isArray(form.guarantorIds) ? form.guarantorIds : [],
      customPrincipalSchedule: isCustom ? customRows.map((v) => Number(v) || 0) : null,
    };
    if (editLoan) {
      updateLoan(editLoan.id, payload);
    } else {
      // The loan and its disbursement are booked together.
      addLoan({ ...payload, id: uid("l") }, { account: "cash", date: form.startDate, description: "Loan disbursement" });
    }
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editLoan ? "Edit loan" : t("New loan")}
      wide
      footer={
        wizard && step < 2 ? (
          <>
            {step === 0 ? <Button onClick={onClose}>{t("Cancel")}</Button> : <Button onClick={() => setStep(step - 1)}>{t("Back")}</Button>}
            <Button variant="primary" onClick={() => setStep(step + 1)} disabled={!stepOk[step]}>
              {t("Next")}
            </Button>
          </>
        ) : (
          <>
            {wizard ? <Button onClick={() => setStep(1)}>{t("Back")}</Button> : <Button onClick={onClose}>{t("Cancel")}</Button>}
            <Button variant="primary" onClick={submit} disabled={!valid}>
              {editLoan ? "Save changes" : t("Give loan")}
            </Button>
          </>
        )
      }
    >
      {wizard && (
        <div className="wizard-steps" aria-label={`Step ${step + 1} of 3`}>
          {["Who", "How much", "Check"].map((l, i) => (
            <span key={l} className={i === step ? "on" : i < step ? "done" : ""}>
              {i + 1}. {t(l)}
            </span>
          ))}
        </div>
      )}
      <div className="form-grid" style={vis(0)}>
        <Field label={t("Who takes the loan?")} className="grow">
          <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
            <select value={form.memberId} onChange={set("memberId")} style={{ flex: 1, minWidth: 0 }}>
              <option value="">Choose who takes the loan…</option>
              {people.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {isDepositor(m) ? "" : " (borrower)"}
                </option>
              ))}
            </select>
            {!editLoan && (
              <Button type="button" size="sm" onClick={() => setShowNewBorrower(true)} title="Add a new person">
                + New
              </Button>
            )}
          </div>
        </Field>
        <Field
          label={referralNeeded ? "Recommended by (member)" : "Recommended by (optional)"}
          className="grow"
          hint={referralError && form.memberId ? referralError : "A member who vouches for the borrower"}
        >
          <select value={form.referredById || ""} onChange={set("referredById")}>
            <option value="">Choose a member…</option>
            {referrers.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="form-grid" style={vis(1)}>
        <Field label={t("Loan amount (₹)")}>
          <NumberInput value={form.principal} onChange={set("principal")} min="0" />
        </Field>
        <Field label={t("Number of months")}>
          <NumberInput value={form.tenureMonths} onChange={set("tenureMonths")} min="1" />
        </Field>

        <Field label={t("Interest (%)")}>
          <NumberInput value={form.rate} onChange={set("rate")} min="0" step="0.1" />
        </Field>
        <Field label={t("Interest per")}>
          <Choice
            label={t("Interest per")}
            value={form.rateUnit}
            onChange={(v) => setForm((f) => ({ ...f, rateUnit: v }))}
            options={[
              ["monthly", t("Month")],
              ["yearly", t("Year")],
            ]}
          />
        </Field>

        <Field label={t("Loan given on")}>
          <input type="date" value={form.startDate} onChange={set("startDate")} />
        </Field>
      </div>
      <div className="form-grid" style={vis(2)}>
        {summary && (
          <div className="loan-summary" style={{ gridColumn: "1 / -1" }}>
            {summary}
          </div>
        )}
        <details className="more-options">
          <summary>More options: interest method, late fees, guarantors</summary>
          <div className="form-grid">
        <Field label="How interest is worked out">
          <select value={form.interestMethod} onChange={set("interestMethod")}>
            <option value={INTEREST_METHODS.FLAT}>Flat: same interest every month</option>
            <option value={INTEREST_METHODS.REDUCING_BALANCE}>Reducing: only on what is still owed</option>
            <option value={INTEREST_METHODS.DAILY_OUTSTANDING}>Daily: by days, on what is still owed</option>
          </select>
        </Field>
        <Field label="Interest is paid">
          <select value={form.interestCollection} onChange={set("interestCollection")}>
            <option value={INTEREST_COLLECTION.MONTHLY}>Every month</option>
            <option value={INTEREST_COLLECTION.QUARTERLY}>Every 3 months</option>
            <option value={INTEREST_COLLECTION.AT_CLOSURE}>At the end</option>
          </select>
        </Field>
        <Field label="Loan amount is paid back">
          <select value={form.principalRepayment} onChange={set("principalRepayment")}>
            <option value={PRINCIPAL_REPAYMENT.MONTHLY}>Every month</option>
            <option value={PRINCIPAL_REPAYMENT.QUARTERLY}>Every 3 months</option>
            <option value={PRINCIPAL_REPAYMENT.LUMP_SUM}>All at the end</option>
            <option value={PRINCIPAL_REPAYMENT.CUSTOM}>My own amounts</option>
          </select>
        </Field>
        {isCustom && tenure > 0 && (
          <Field
            label="Loan part due each month (₹)"
            className="grow"
            style={{ gridColumn: "1 / -1" }}
            hint={
              customOk
                ? `Adds up to ${formatINR(customTotal)}`
                : `Adds up to ${formatINR(customTotal)}, needs to equal the loan amount ${formatINR(Number(form.principal) || 0)}`
            }
          >
            <div className="custom-schedule">
              {customRows.map((v, i) => (
                <label key={i} className="custom-schedule-cell">
                  <span className="small muted">Month {i + 1}</span>
                  <NumberInput
                    value={v}
                    min="0"
                    onChange={(e) => setCustomRows((rows) => rows.map((r, j) => (j === i ? e.target.value : r)))}
                  />
                </label>
              ))}
            </div>
          </Field>
        )}

        <Field label="Days allowed after due date">
          <NumberInput value={form.gracePeriodDays} onChange={set("gracePeriodDays")} min="0" />
        </Field>
        <Field label="If an EMI is late">
          <select value={form.lateRule} onChange={set("lateRule")}>
            <option value={LATE_RULES.GRACE_ONLY}>No late charge</option>
            <option value={LATE_RULES.NORMAL_INTEREST}>Normal interest keeps running</option>
            <option value={LATE_RULES.ADDITIONAL_INTEREST}>Extra interest</option>
            <option value={LATE_RULES.FIXED_PENALTY}>Fixed late fee</option>
            <option value={LATE_RULES.PERCENTAGE_PENALTY}>Late fee as %</option>
          </select>
        </Field>
        {form.lateRule === LATE_RULES.ADDITIONAL_INTEREST && (
          <Field label="Extra late interest (% per month)">
            <NumberInput value={form.lateAdditionalInterestRate} onChange={set("lateAdditionalInterestRate")} min="0" step="0.1" />
          </Field>
        )}
        {form.lateRule === LATE_RULES.FIXED_PENALTY && (
          <Field label="Late fee per late EMI (₹)">
            <NumberInput value={form.lateFixedPenalty} onChange={set("lateFixedPenalty")} min="0" />
          </Field>
        )}
        {form.lateRule === LATE_RULES.PERCENTAGE_PENALTY && (
          <Field label="Late fee (% of the late amount)">
            <NumberInput value={form.latePercentagePenalty} onChange={set("latePercentagePenalty")} min="0" step="0.1" />
          </Field>
        )}
        <Field label="Interest still unpaid at year end">
          <select value={form.unpaidInterestRule} onChange={set("unpaidInterestRule")}>
            {Object.entries(UNPAID_INTEREST_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Guarantors" className="grow" style={{ gridColumn: "1 / -1" }} hint="Tick everyone who stands guarantee">
          <div className="check-grid">
            {state.members
              .filter((m) => m.id !== form.memberId && m.status === "active")
              .map((m) => {
                const on = (form.guarantorIds || []).includes(m.id);
                return (
                  <label key={m.id} className={`check-chip ${on ? "on" : ""}`}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() =>
                        setForm((f) => {
                          const ids = Array.isArray(f.guarantorIds) ? f.guarantorIds : [];
                          return { ...f, guarantorIds: on ? ids.filter((x) => x !== m.id) : [...ids, m.id] };
                        })
                      }
                    />
                    {m.name}
                  </label>
                );
              })}
          </div>
        </Field>
        <Field label="Security (gold, papers…)" className="grow">
          <TextInput value={form.security} onChange={set("security")} placeholder="e.g. Gold jewellery, property papers" />
        </Field>
        <Field label="Notes" className="grow" style={{ gridColumn: "1 / -1" }}>
          <TextInput value={form.notes} onChange={set("notes")} placeholder="Purpose, terms, anything" />
        </Field>
          </div>
        </details>
      </div>
      <MemberFormModal
        open={showNewBorrower}
        onClose={() => setShowNewBorrower(false)}
        defaultRole={MEMBER_ROLES.BORROWER}
        onCreated={(id) => setForm((f) => ({ ...f, memberId: id }))}
      />
    </Modal>
  );
}

// ------------------------------------------------------------ EventForm

// How a contribution counts toward the monthly deposit schedule:
// "auto" = oldest unpaid month, "lump" = one-off (not monthly), or "YYYY-MM".
function depositForOf(e) {
  if (e?.depositMonth) return e.depositMonth;
  return e?.lumpSum ? "lump" : "auto";
}

const monthName = (ym) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "short", year: "numeric" });
};

export function EventFormModal({ open, onClose, preset = {}, editEvent = null, onDelete = null }) {
  const { state, addEvent, updateEvent, t } = useKopri();

  function makeForm() {
    if (editEvent) {
      // Edit mode: load the event verbatim so payment events keep their
      // installmentIndex / member / loan tagging while being edited.
      return { ...editEvent, amount: String(editEvent.amount ?? ""), depositFor: depositForOf(editEvent) };
    }
    return {
      type: EVENT_TYPES.CONTRIBUTION,
      date: todayISO(),
      amount: "",
      memberId: "",
      loanId: "",
      account: ACCOUNTS.CASH,
      description: "",
      sign: "positive",
      from: ACCOUNTS.CASH,
      to: ACCOUNTS.BANK,
      ...preset,
      depositFor: depositForOf(preset),
    };
  }

  const [form, setForm] = useState(makeForm);
  const [payMode, setPayMode] = useState("pi"); // quick-pay mode: "pi" | "p" | "i"

  // Re-seed the form each time the modal transitions closed → open, so a fresh
  // preset object from the calling page always wins.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setForm(makeForm());
      setPayMode("pi");
      setWithLate(true);
    }
    wasOpen.current = open;
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // --- quick-pay: record a payment against one specific installment ---
  const isQuickPay = !editEvent && !!preset.quickPay && !!form.loanId;

  const loan = useMemo(
    () => (isQuickPay ? state.loans.find((l) => l.id === form.loanId) || null : null),
    [isQuickPay, form.loanId, state.loans]
  );
  // The installment as the ledger stands (payments, prepayments and any
  // year-end interest treatment already applied).
  const loanView = useMemo(() => (loan ? deriveLoan(loan, state.events) : null), [loan, state.events]);
  const targetIndex = preset.installmentIndex ?? -1;
  const installment = targetIndex >= 0 ? loanView?.installments[targetIndex] || null : null;

  const instLeft = useMemo(
    () => (installment ? { principal: installment.principalLeft, interest: installment.interestLeft } : { principal: 0, interest: 0 }),
    [installment]
  );

  // Late-payment charges on this installment as of the payment date, less any
  // late fee already collected on it (e.g. with an earlier part-payment).
  const late = useMemo(() => {
    if (!isQuickPay || !installment) return null;
    const c = computeLateCharges(loan, installment, instLeft.principal, instLeft.interest, form.date);
    const already = round2(installment.lateFeePaid || 0);
    const override = installment.lateFeeOverride || null;
    const charges = lateFeeFor(override, c.total);
    const lateInterest = override ? 0 : c.lateInterest;
    const penalty = override ? charges : c.penalty;
    return { ...c, override, lateInterest, penalty, alreadyCollected: already, total: round2(Math.max(0, charges - already)) };
  }, [isQuickPay, installment, loan, instLeft.principal, instLeft.interest, form.date]);

  // In "Principal + interest" mode, show how the entered amount splits.
  const split = useMemo(
    () => (isQuickPay && payMode === "pi" && installment ? splitPayAmount(Number(form.amount) || 0, instLeft.principal, instLeft.interest) : null),
    [isQuickPay, payMode, installment, form.amount, instLeft.principal, instLeft.interest]
  );

  // A late fee on a monthly deposit (not on a loan) is tagged with its month.
  const isDepositFee = form.type === EVENT_TYPES.LATE_FEE && !!form.depositMonth && !form.loanId;
  const isContribution = form.type === EVENT_TYPES.CONTRIBUTION;
  const needsMember = [EVENT_TYPES.CONTRIBUTION, EVENT_TYPES.WITHDRAWAL].includes(form.type) || isDepositFee;
  const isLoanPayment =
    !isDepositFee && [EVENT_TYPES.PRINCIPAL_PAYMENT, EVENT_TYPES.INTEREST_PAYMENT, EVENT_TYPES.LATE_FEE, EVENT_TYPES.LOAN_WRITE_OFF].includes(form.type);

  // Months the contribution can be put toward: the member's schedule so far
  // plus the next two months (advance deposits).
  const depositMember = isContribution ? state.members.find((m) => m.id === form.memberId) : null;
  const depositMonths = useMemo(() => {
    if (!depositMember || !isDepositor(depositMember)) return [];
    const d = deriveDeposits(depositMember, state.events, state.rules);
    const rows = d.months.slice(-12).map((m) => ({ month: m.month, left: m.left, status: m.status }));
    const last = rows.length ? rows[rows.length - 1].month : todayISO().slice(0, 7);
    for (let i = 1; i <= 2; i++) rows.push({ month: addMonthsYM(last, i), left: d.amount, status: "upcoming" });
    if (form.depositFor && /^\d{4}-\d{2}$/.test(form.depositFor) && !rows.some((r) => r.month === form.depositFor)) {
      rows.unshift({ month: form.depositFor, left: 0, status: "" });
    }
    return rows.reverse();
  }, [depositMember, state.events, state.rules, form.depositFor]);
  const isTransfer = form.type === EVENT_TYPES.TRANSFER;
  const isAdjustment = form.type === EVENT_TYPES.ADJUSTMENT;

  // Collect late charges with the installment payment? The amount starts at
  // what the rule (or the installment's override) works out and can be edited.
  const [withLate, setWithLate] = useState(true);
  const [lateAmount, setLateAmount] = useState("");
  const lateWorked = late?.total || 0;
  useEffect(() => {
    setLateAmount(lateWorked > 0 ? String(lateWorked) : "");
  }, [lateWorked]);
  const lateToCollect = round2(Math.max(0, Number(lateAmount) || 0));

  const valid =
    Number(form.amount) > 0 &&
    (isQuickPay
      ? !!installment
      : (isTransfer || isAdjustment || !needsMember || !!form.memberId) &&
        (isTransfer || isAdjustment || !isLoanPayment || !!form.loanId));

  const submit = () => {
    if (!valid) return;

    // Quick-pay against a specific installment. "Principal + interest" books
    // two linked events so the schedule, FIFO logic and reports stay exact.
    if (isQuickPay && installment) {
      const amt = Number(form.amount) || 0;
      const memberId = loan?.memberId || "";
      const desc = (form.description || "").trim() || `Installment ${installment.index + 1}`;
      const base = {
        date: form.date,
        account: form.account,
        memberId,
        loanId: form.loanId,
        installmentIndex: installment.index,
      };
      if (payMode === "pi") {
        const { principal, interest } = splitPayAmount(amt, instLeft.principal, instLeft.interest);
        if (principal > 0) {
          addEvent({ ...base, type: EVENT_TYPES.PRINCIPAL_PAYMENT, amount: principal, description: `${desc} — principal` });
        }
        if (interest > 0) {
          addEvent({ ...base, type: EVENT_TYPES.INTEREST_PAYMENT, amount: interest, description: `${desc} — interest` });
        }
      } else {
        addEvent({
          ...base,
          type: payMode === "p" ? EVENT_TYPES.PRINCIPAL_PAYMENT : EVENT_TYPES.INTEREST_PAYMENT,
          amount: amt,
          description: desc,
        });
      }
      // Late charges booked as a separate LATE_FEE event so reports stay clean.
      if (withLate && late && late.total > 0 && lateToCollect > 0) {
        const edited = Math.abs(lateToCollect - late.total) > 0.005;
        addEvent({
          ...base,
          type: EVENT_TYPES.LATE_FEE,
          amount: lateToCollect,
          description: edited
            ? `Late fee (${late.daysLate}d late, set by hand)`
            : late.override?.mode === "amount"
            ? `Late fee (set for this installment)`
            : late.penalty > 0 && late.lateInterest > 0
            ? `Late charges: ${late.daysLate}d late — interest ${formatINR(late.lateInterest)} + penalty ${formatINR(late.penalty)}`
            : late.penalty > 0
              ? `Late penalty (${late.daysLate}d late)`
              : `Late interest (${late.daysLate}d @ ${late.rateLabel})`,
        });
      }
      onClose();
      return;
    }

    const base = {
      date: form.date,
      amount: Number(form.amount),
      account: isTransfer ? form.from : form.account,
      memberId: needsMember || isLoanPayment ? form.memberId : "",
      loanId: isLoanPayment ? form.loanId : "",
      description: form.description || (isTransfer ? "Transfer" : ""),
    };
    if (isContribution) {
      base.lumpSum = form.depositFor === "lump";
      base.depositMonth = /^\d{4}-\d{2}$/.test(form.depositFor || "") ? form.depositFor : "";
    } else if (isDepositFee) {
      base.depositMonth = form.depositMonth;
    }
    // Keep a payment tied to its installment (edits, or a fee collected from
    // the loan page for one installment).
    if (isLoanPayment && form.installmentIndex !== undefined && form.installmentIndex !== null && form.installmentIndex !== "") {
      base.installmentIndex = Number(form.installmentIndex);
    }
    const payload = isTransfer
      ? { ...base, type: EVENT_TYPES.TRANSFER, from: form.from, to: form.to }
      : isAdjustment
        ? { ...base, type: EVENT_TYPES.ADJUSTMENT, sign: form.sign }
        : { ...base, type: form.type };

    // A date in a closed year is refused (the reason shows as a message); keep the form open then.
    const saved = editEvent ? updateEvent(editEvent.id, payload) : addEvent(payload);
    if (saved !== false) onClose();
  };

  const typeOptions = [
    [EVENT_TYPES.CONTRIBUTION, "Deposit from a member"],
    [EVENT_TYPES.PRINCIPAL_PAYMENT, "Loan repayment (loan part)"],
    [EVENT_TYPES.INTEREST_PAYMENT, "Interest received on a loan"],
    [EVENT_TYPES.LATE_FEE, "Late fee"],
    [EVENT_TYPES.EXPENSE, "Money spent (expense)"],
    [EVENT_TYPES.OTHER_INCOME, "Other money received"],
    [EVENT_TYPES.WITHDRAWAL, "Money returned to a member"],
    [EVENT_TYPES.TRANSFER, "Move money between cash and bank"],
    [EVENT_TYPES.LOAN_DISBURSEMENT, "Loan given (better: use New loan)"],
    [EVENT_TYPES.ADJUSTMENT, "Correction"],
    [EVENT_TYPES.LOAN_WRITE_OFF, "Loan can't be recovered"],
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        editEvent
          ? "Edit entry"
          : isQuickPay
            ? t("Record EMI payment")
            : isDepositFee
              ? `Deposit late fee · ${monthName(form.depositMonth)}`
              : isContribution && preset.depositMonth
                ? `Deposit · ${monthName(preset.depositMonth)}`
                : t("Record money in or out")
      }
      footer={
        <>
          {editEvent && onDelete && (
            <Button
              variant="danger"
              onClick={() => onDelete(editEvent)}
              style={{ marginRight: "auto" }}
            >
              Delete
            </Button>
          )}
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" onClick={submit} disabled={!valid}>
            {editEvent ? "Save changes" : isQuickPay ? t("Save payment") : t("Save")}
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={isQuickPay ? t("What did they pay?") : "What is it?"} className="grow" style={{ gridColumn: "1 / -1" }}>
          {isQuickPay ? (
            <>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                {[
                  { key: "pi", label: "Full EMI", amount: instLeft.principal + instLeft.interest },
                  { key: "p", label: "Loan part only", amount: instLeft.principal },
                  { key: "i", label: "Interest only", amount: instLeft.interest },
                ].map((m) => (
                  <Button
                    key={m.key}
                    type="button"
                    size="sm"
                    variant={payMode === m.key ? "primary" : "ghost"}
                    onClick={() => {
                      setPayMode(m.key);
                      setForm((f) => ({ ...f, amount: String(round2(Math.max(m.amount, 0))) }));
                    }}
                  >
                    {t(m.label)}
                  </Button>
                ))}
              </div>
              {installment ? (
                late?.isLate || instLeft.interest > 0 || instLeft.principal > 0 ? (
                  <InterestWorking
                    loan={loan}
                    installment={installment}
                    instLeft={instLeft}
                    late={late}
                    split={split}
                    payMode={payMode}
                    withLate={withLate}
                    setWithLate={setWithLate}
                    lateAmount={lateAmount}
                    setLateAmount={setLateAmount}
                  />
                ) : (
                  <div className="small muted" style={{ marginTop: 6 }}>
                    Installment #{installment.index + 1} is already fully paid.
                  </div>
                )
              ) : (
                <div className="small muted" style={{ marginTop: 6 }}>
                  This loan is fully repaid.
                </div>
              )}
            </>
          ) : (
            <select value={form.type} onChange={set("type")}>
              {typeOptions.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t("Date")}>
          <input type="date" value={form.date} onChange={set("date")} />
        </Field>
        <Field label={t("Amount (₹)")}>
          <NumberInput value={form.amount} onChange={set("amount")} min="0" placeholder="0" />
        </Field>

        {isAdjustment && (
          <Field label="Direction">
            <select value={form.sign} onChange={set("sign")}>
              <option value="positive">Add money (+)</option>
              <option value="negative">Take money off (−)</option>
            </select>
          </Field>
        )}

        {isTransfer ? (
          <>
            <Field label="From">
              <select value={form.from} onChange={set("from")}>
                <option value={ACCOUNTS.CASH}>Cash</option>
                <option value={ACCOUNTS.BANK}>Bank</option>
              </select>
            </Field>
            <Field label="To">
              <select value={form.to} onChange={set("to")}>
                <option value={ACCOUNTS.BANK}>Bank</option>
                <option value={ACCOUNTS.CASH}>Cash</option>
              </select>
            </Field>
          </>
        ) : (
          <Field label={t("Cash or bank")}>
            <Choice
              label={t("Cash or bank")}
              value={form.account}
              onChange={(v) => setForm((f) => ({ ...f, account: v }))}
              options={[
                [ACCOUNTS.CASH, t("Cash")],
                [ACCOUNTS.BANK, t("Bank / UPI")],
              ]}
            />
          </Field>
        )}

        {needsMember && (
          <Field label="Person">
            <select value={form.memberId} onChange={set("memberId")}>
              <option value="">Choose a person…</option>
              {state.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
        )}

        {isContribution && depositMonths.length > 0 && (
          <Field label="For which month">
            <select value={form.depositFor} onChange={set("depositFor")}>
              <option value="auto">Oldest unpaid month first</option>
              {depositMonths.map((m) => (
                <option key={m.month} value={m.month}>
                  {monthName(m.month)}
                  {m.left > 0.5 && m.status !== "upcoming" ? ` (${formatINR(m.left)} left)` : m.status === "paid" || m.status === "paid_late" ? " (paid)" : ""}
                </option>
              ))}
              <option value="lump">Extra one-off amount (not a monthly deposit)</option>
            </select>
          </Field>
        )}

        {isLoanPayment && !isQuickPay && (
          <Field label="Loan" className="grow">
            <select
              value={form.loanId}
              onChange={(e) => {
                const loanId = e.target.value;
                const l = state.loans.find((x) => x.id === loanId);
                setForm((f) => ({ ...f, loanId, memberId: l ? l.memberId : f.memberId }));
              }}
            >
              <option value="">Choose a loan…</option>
              {state.loans.map((l) => (
                <option key={l.id} value={l.id}>
                  {state.members.find((m) => m.id === l.memberId)?.name} · {formatINR(l.principal)} from {formatDate(l.startDate)}
                </option>
              ))}
            </select>
          </Field>
        )}

        <Field label={t("Note (optional)")} className="grow" style={{ gridColumn: "1 / -1" }}>
          <TextInput value={form.description} onChange={set("description")} placeholder="e.g. paid by son, UPI ref 1234" />
        </Field>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ Late fee for one installment
// Decide what happens with the late fee on a single EMI: follow the loan's
// late rule, set a fixed fee by hand (it stays owed until collected), or
// waive it. Stored on the loan as lateFeeOverrides[index].
export function InstallmentLateFeeModal({ open, onClose, loan, installment }) {
  const { updateLoan } = useKopri();
  const current = installment?.lateFeeOverride || null;
  const [mode, setMode] = useState("rule");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setMode(current?.mode || "rule");
      setAmount(current?.mode === "amount" ? String(current.amount) : String(installment?.lateFeeRule || loan?.lateFixedPenalty || ""));
      setNote(current?.note || "");
    }
    wasOpen.current = open;
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!loan || !installment) return null;

  const valid = mode !== "amount" || Number(amount) >= 0;
  const save = () => {
    const next = { ...(loan.lateFeeOverrides || {}) };
    if (mode === "rule") delete next[installment.index];
    else next[installment.index] = { mode, amount: mode === "amount" ? round2(Number(amount) || 0) : 0, note: note.trim(), setOn: todayISO() };
    updateLoan(loan.id, { lateFeeOverrides: next });
    onClose(mode);
  };
  const opt = (key, label, hint) => (
    <label className="choice-row" key={key}>
      <input type="radio" name="late-mode" checked={mode === key} onChange={() => setMode(key)} />
      <span>
        <b>{label}</b>
        <span className="small muted" style={{ display: "block" }}>{hint}</span>
      </span>
    </label>
  );

  return (
    <Modal
      open={open}
      onClose={() => onClose(null)}
      title={`Late fee · EMI #${installment.index + 1}`}
      footer={
        <>
          <Button onClick={() => onClose(null)}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={!valid}>
            Save
          </Button>
        </>
      }
    >
      <div className="small muted" style={{ marginBottom: 10 }}>
        Due {formatDate(installment.dueDate)} · loan rule: <b>{(loan.lateRule || "").replace(/_/g, " ")}</b>
        {installment.lateFeeRule > 0.005 ? <> · works out to <b>{formatINR(installment.lateFeeRule, { precise: true })}</b> today</> : null}
        {installment.lateFeePaid > 0.005 ? <> · {formatINR(installment.lateFeePaid, { precise: true })} already collected</> : null}
      </div>
      <div className="stack" style={{ gap: 8 }}>
        {opt("rule", "Follow the loan's late rule", "The fee builds up while this EMI is overdue, as set in the loan terms.")}
        {opt("amount", "Set a late fee for this EMI", "A fixed fee that stays owed on this EMI until it is collected or waived.")}
        {opt("waive", "Waive the late fee", "No late fee on this EMI, however late it is paid.")}
      </div>
      <div className="form-grid" style={{ marginTop: 12 }}>
        {mode === "amount" && (
          <Field label="Late fee (₹)">
            <NumberInput value={amount} min="0" onChange={(e) => setAmount(e.target.value)} />
          </Field>
        )}
        {mode !== "rule" && (
          <Field label="Reason (optional)" className="grow" style={{ gridColumn: "1 / -1" }}>
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. agreed at the meeting" />
          </Field>
        )}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ Early closure
// Close a loan before its tenure ends: the borrower pays the principal still
// out plus interest up to the closing date (and any late fees). The manager
// can change the interest and late-fee amounts. Interest on the remaining
// EMIs is not charged. The payments are booked as normal ledger entries
// tagged `closure: true`, and the loan records closedOn + closure details.
export function EarlyCloseModal({ open, onClose, loan }) {
  const { state, addEvent, updateLoan } = useKopri();
  const [date, setDate] = useState(todayISO());
  const [interest, setInterest] = useState("");
  const [lateFee, setLateFee] = useState("");
  const [account, setAccount] = useState(ACCOUNTS.CASH);
  const [note, setNote] = useState("");
  const quote = useMemo(() => (loan ? earlyClosureQuote(loan, state.events, date) : null), [loan, state.events, date]);

  // Reset the editable amounts whenever the quote changes (new date).
  useEffect(() => {
    if (!quote) return;
    setInterest(String(quote.interest));
    setLateFee(String(quote.lateFees));
  }, [quote?.interest, quote?.lateFees]); // eslint-disable-line react-hooks/exhaustive-deps
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setDate(todayISO());
      setAccount(ACCOUNTS.CASH);
      setNote("");
    }
    wasOpen.current = open;
  }, [open]);
  if (!loan || !quote) return null;

  const interestAmt = round2(Math.max(0, Number(interest) || 0));
  const lateAmt = round2(Math.max(0, Number(lateFee) || 0));
  const total = round2(quote.principal + interestAmt + lateAmt);
  const valid = quote.canClose && date && date <= todayISO() && Number(interest) >= 0 && Number(lateFee) >= 0;
  const changed = Math.abs(interestAmt - quote.interest) > 0.005 || Math.abs(lateAmt - quote.lateFees) > 0.005;

  const submit = () => {
    if (!valid) return;
    const base = { date, account, memberId: loan.memberId, loanId: loan.id, closure: true };
    const tail = note.trim() ? ` (${note.trim()})` : "";
    if (quote.principal > 0) {
      addEvent({ ...base, type: EVENT_TYPES.PRINCIPAL_PAYMENT, amount: quote.principal, description: `Early closure — principal${tail}` });
    }
    const arrearsPart = round2(Math.min(interestAmt, quote.arrears));
    if (arrearsPart > 0) {
      addEvent({ ...base, type: EVENT_TYPES.INTEREST_PAYMENT, amount: arrearsPart, arrears: true, description: `Early closure — interest arrears${tail}` });
    }
    const interestPart = round2(interestAmt - arrearsPart);
    if (interestPart > 0) {
      addEvent({ ...base, type: EVENT_TYPES.INTEREST_PAYMENT, amount: interestPart, description: `Early closure — interest to ${formatDate(date)}${tail}` });
    }
    if (lateAmt > 0) {
      addEvent({ ...base, type: EVENT_TYPES.LATE_FEE, amount: lateAmt, description: `Early closure — late fees${tail}` });
    }
    updateLoan(loan.id, {
      closedOn: date,
      closure: {
        principal: quote.principal,
        interest: interestAmt,
        lateFee: lateAmt,
        quotedInterest: quote.interest,
        quotedLateFee: quote.lateFees,
        note: note.trim(),
      },
    });
    onClose(true);
  };

  const row = (label, value, opts = {}) => (
    <CalcRow label={label} value={value} formula={opts.formula} strong={opts.strong} tone={opts.tone} />
  );

  return (
    <Modal
      open={open}
      onClose={() => onClose(false)}
      title="Close loan early"
      footer={
        <>
          <Button onClick={() => onClose(false)}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={!valid}>
            Record payoff &amp; close
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Closing date">
          <input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Account">
          <select value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value={ACCOUNTS.CASH}>Cash</option>
            <option value={ACCOUNTS.BANK}>Bank</option>
          </select>
        </Field>
      </div>

      <div className="calc-box" style={{ marginTop: 12 }}>
        <div className="calc-head">Payoff on {formatDate(date)}</div>
        {row("Principal still out", rupee(quote.principal))}
        {quote.dueInterest > 0.005 && row("Interest due on EMIs already past due", rupee(quote.dueInterest))}
        {row(
          "Interest for the current period so far",
          rupee(quote.accruedInterest),
          { formula: quote.accruedDays > 0 ? `${quote.accruedDays} day${quote.accruedDays === 1 ? "" : "s"} since the last due date` : undefined }
        )}
        {quote.arrears > 0.005 && row("Interest arrears from a year end", rupee(quote.arrears))}
        {row("Interest worked out", rupee(quote.interest), { strong: true })}
        {quote.lateFees > 0.005 && row("Late fees built up", rupee(quote.lateFees), { tone: "var(--amber)" })}
        {quote.interestSaved > 0.5 && (
          <div className="small muted" style={{ marginTop: 6 }}>
            Interest on the remaining EMIs ({rupee(quote.interestSaved)}) is not charged.
          </div>
        )}
      </div>

      <div className="form-grid" style={{ marginTop: 12 }}>
        <Field label="Interest to collect (₹)" hint="Change it if the kopri agreed a different amount">
          <NumberInput value={interest} min="0" onChange={(e) => setInterest(e.target.value)} />
        </Field>
        <Field label="Late fees to collect (₹)" hint="Set 0 to waive">
          <NumberInput value={lateFee} min="0" onChange={(e) => setLateFee(e.target.value)} />
        </Field>
        <Field label="Note (optional)" className="grow" style={{ gridColumn: "1 / -1" }}>
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. paid off after selling the boat" />
        </Field>
      </div>

      <div className="alert alert-blue" style={{ marginTop: 12 }}>
        <b>Collect {rupee(total)} today</b>
        <div className="small" style={{ marginTop: 4 }}>
          {rupee(quote.principal)} principal + {rupee(interestAmt)} interest{lateAmt > 0 ? ` + ${rupee(lateAmt)} late fees` : ""}.
          {changed ? " Amounts changed from the worked-out figures." : ""} The loan is then marked closed early.
        </div>
      </div>
      {!quote.canClose && <div className="small muted" style={{ marginTop: 8 }}>Nothing is left to pay on this loan.</div>}
    </Modal>
  );
}
