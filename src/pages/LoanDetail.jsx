import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useKopri } from "../state/KopriContext.jsx";
import { deriveLoan, deriveMember } from "../lib/calculations.js";
import { formatINR, formatDate, round2, todayISO } from "../lib/format.js";
import { Card, StatCard, StatusBadge, Button, Badge, MemberCell, Avatar, Progress, EmptyState, ConfirmModal, Modal, Field, NumberInput, toast } from "../components/ui.jsx";
import { LoanFormModal, EventFormModal, InstallmentLateFeeModal, EarlyCloseModal } from "../components/modals.jsx";
import { IconArrow, IconPlus, IconEdit, IconTrash } from "../components/Icons.jsx";
import { EVENT_TYPES, UNPAID_INTEREST_LABELS, UNPAID_INTEREST_RULES } from "../lib/constants.js";

const PAY_LABEL = {
  [EVENT_TYPES.PRINCIPAL_PAYMENT]: "Principal",
  [EVENT_TYPES.INTEREST_PAYMENT]: "Interest",
  [EVENT_TYPES.LATE_FEE]: "Late fee",
  [EVENT_TYPES.LOAN_WRITE_OFF]: "Write-off",
};

const PAYMENT_TYPES = [EVENT_TYPES.PRINCIPAL_PAYMENT, EVENT_TYPES.INTEREST_PAYMENT, EVENT_TYPES.LATE_FEE];

export default function LoanDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { state, deleteEvent, addEvent, updateLoan, isLocked } = useKopri();
  const [confirmWriteOff, setConfirmWriteOff] = useState(false);
  const [arrearsPay, setArrearsPay] = useState(null); // { amount, date } while collecting arrears
  const [showRepay, setShowRepay] = useState(null); // quick-pay preset for the event modal
  const [editEvent, setEditEvent] = useState(null); // event being edited
  const [deleteConfirm, setDeleteConfirm] = useState(null); // event pending delete
  const [showEdit, setShowEdit] = useState(false);
  const [lateFeeFor, setLateFeeFor] = useState(null); // installment index whose late fee is being set
  const [showClose, setShowClose] = useState(false);
  const [confirmReopen, setConfirmReopen] = useState(false);

  const loan = state.loans.find((l) => l.id === id);
  const view = useMemo(() => (loan ? deriveLoan(loan, state.events) : null), [loan, state.events]);
  const borrower = loan ? state.members.find((m) => m.id === loan.memberId) : null;
  const borrowerView = borrower ? deriveMember(borrower, state.events, state.loans) : null;
  const guarantors = loan ? loan.guarantorIds?.map((g) => state.members.find((m) => m.id === g)).filter(Boolean) : [];
  const referrer = loan?.referredById ? state.members.find((m) => m.id === loan.referredById) : null;

  // Payment events tagged to each installment, for per-installment edit/delete.
  const eventsByInstallment = useMemo(() => {
    const map = new Map(); // installmentIndex -> [events]
    if (!loan) return map;
    for (const e of state.events) {
      if (e.loanId !== loan.id || !PAYMENT_TYPES.includes(e.type)) continue;
      if (e.installmentIndex === undefined || e.installmentIndex === null) continue;
      const arr = map.get(e.installmentIndex) || [];
      arr.push(e);
      map.set(e.installmentIndex, arr);
    }
    return map;
  }, [loan, state.events]);

  // Every payment on this loan, newest first, for the payment history.
  const payments = useMemo(() => {
    if (!loan) return [];
    return state.events
      .filter((e) => e.loanId === loan.id && (PAYMENT_TYPES.includes(e.type) || e.type === EVENT_TYPES.LOAN_WRITE_OFF))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (a.createdAt || "") < (b.createdAt || "") ? 1 : -1));
  }, [loan, state.events]);

  if (!loan || !view) {
    return (
      <div>
        <EmptyState icon="🔍" title="Loan not found" />
        <div style={{ textAlign: "center" }}>
          <Button onClick={() => navigate("/loans")}>← Back to loans</Button>
        </div>
      </div>
    );
  }

  const totals = view.schedule.reduce(
    (a, i) => ({
      principal: a.principal + i.principalDue,
      interest: a.interest + i.interestDue,
    }),
    { principal: 0, interest: 0 }
  );

  const nextDue = view.installments.find((i) => i.status === "due" || i.status === "overdue");
  const nextDueAmount = nextDue ? Math.max(nextDue.principalLeft + nextDue.interestLeft, 0) : 0;

  // Open quick-pay for one installment (principal + interest by default).
  const openQuickPay = (inst) => {
    setShowRepay({
      quickPay: true,
      memberId: loan.memberId,
      loanId: loan.id,
      installmentIndex: inst.index,
      amount: String(round2(Math.max(inst.principalLeft + inst.interestLeft, 0))),
      date: todayISO(),
      description: `Installment ${inst.index + 1}`,
    });
  };

  // Open quick-pay for the next due installment (header button).
  const openNextDuePay = () => {
    if (nextDue) {
      openQuickPay(nextDue);
    } else {
      setShowRepay({
        type: EVENT_TYPES.PRINCIPAL_PAYMENT,
        memberId: loan.memberId,
        loanId: loan.id,
        amount: String(round2(Math.max(view.outstandingPrincipal, 1))),
        date: todayISO(),
        description: "Repayment — principal",
      });
    }
  };

  return (
    <div className="stack">
      <div className="spread">
        <Link to="/loans" className="btn btn-ghost btn-sm page-back">
          <IconArrow style={{ transform: "rotate(180deg)" }} /> Loans
        </Link>
        <div className="row">
          <Button size="sm" variant="ghost" onClick={() => setShowEdit(true)}>
            Edit terms
          </Button>
          {!view.isWrittenOff && !view.closure && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const next = loan.status === "defaulted" ? "active" : "defaulted";
                updateLoan(loan.id, { status: next });
                toast(next === "defaulted" ? "Loan marked as not paying." : "Loan marked as active again.");
              }}
            >
              {loan.status === "defaulted" ? "Mark as paying again" : "Mark as not paying"}
            </Button>
          )}
          {view.outstandingPrincipal > 0.5 && !view.closure && (
            <Button size="sm" variant="ghost" onClick={() => setConfirmWriteOff(true)}>
              Can't recover
            </Button>
          )}
          {view.closure ? (
            <Button size="sm" variant="ghost" onClick={() => setConfirmReopen(true)}>
              Undo early close
            </Button>
          ) : (
            !view.isWrittenOff &&
            view.outstandingPrincipal > 0.5 && (
              <Button size="sm" variant="ghost" onClick={() => setShowClose(true)}>
                Close early
              </Button>
            )
          )}
          <Button
            size="sm"
            variant="primary"
            disabled={view.outstandingPrincipal <= 0.5}
            onClick={openNextDuePay}
          >
            <IconPlus /> Record repayment
          </Button>
        </div>
      </div>

      <Card>
        <div className="spread">
          <div className="row" style={{ gap: 16 }}>
            <Avatar name={borrower?.name || "?"} id={loan.memberId} size="lg" />
            <div>
              <div style={{ fontSize: 19, fontWeight: 750 }}>
                {borrower?.name || "Unknown borrower"}
                <span className="mono muted" style={{ fontSize: 13, marginLeft: 8 }}>
                  {loan.id.toUpperCase()}
                </span>
              </div>
              <div className="small muted">
                {formatINR(loan.principal)} @ {loan.rate}%/{loan.rateUnit === "yearly" ? "yr" : "mo"} · {loan.interestMethod.replace("_", " ")} ·{" "}
                {loan.tenureMonths} months from {formatDate(loan.startDate)}
              </div>
              <div style={{ marginTop: 6 }}>
                <StatusBadge status={view.effectiveStatus} />
                {loan.security && <Badge tone="gray" style={{ marginLeft: 5 }}>🔒 {loan.security}</Badge>}
              </div>
            </div>
          </div>
          <div className="kpi-row">
            <div className="kpi">
              <b>{formatINR(view.outstandingPrincipal)}</b>Loan still to pay
            </div>
            <div className="kpi">
              <b className={view.overduePrincipal + view.overdueInterest > 0 ? "amount-neg" : ""}>
                {formatINR(view.overduePrincipal + view.overdueInterest)}
              </b>
              Late
            </div>
            <div className="kpi">
              <b>{formatINR(view.interestPaid)}</b>Interest paid
            </div>
            <div className="kpi">
              <b>{formatINR(totals.interest)}</b>Total interest due
            </div>
          </div>
        </div>
        {view.closure && (
          <div className="alert alert-blue" style={{ marginTop: 14 }}>
            <b>Closed early on {formatDate(view.closure.date)}.</b>{" "}
            Paid off {formatINR(view.closure.principal || 0, { precise: true })} principal + {formatINR(view.closure.interest || 0, { precise: true })} interest
            {view.closure.lateFee > 0.005 ? <> + {formatINR(view.closure.lateFee, { precise: true })} late fees</> : null}.
            {view.interestForgiven > 0.5 ? <> Interest not charged on the remaining EMIs: {formatINR(view.interestForgiven, { precise: true })}.</> : null}
            {view.closure.note ? <> Note: {view.closure.note}</> : null}
          </div>
        )}
        {nextDue && !view.closure && (
          <div className={`alert ${nextDue.status === "overdue" ? "alert-red" : "alert-blue"}`} style={{ marginTop: 14 }}>
            {nextDue.status === "overdue" ? (
              <b>
                EMI {nextDue.index + 1} is {nextDue.overdueDays} days late — {formatINR(nextDue.principalLeft + nextDue.interestLeft)} due
                {view.lateFeesDue > 0.005 ? <>, plus {formatINR(view.lateFeesDue)} late fees built up so far</> : null}.
              </b>
            ) : (
              <b>
                Next EMI ({nextDue.index + 1}) due {formatDate(nextDue.dueDate)} — {formatINR(nextDue.totalDue)}.
              </b>
            )}
          </div>
        )}
      </Card>

      <div className="stat-grid">
        <StatCard
          label="Loan amount paid back"
          value={formatINR(view.principalPaid)}
          foot={`${Math.round(view.paidRatio * 100)}% of ${formatINR(view.totalPrincipal)}${view.interestCapitalized > 0.5 ? " (incl. unpaid interest added)" : ""}`}
          color="var(--teal)"
        />
        <StatCard label="Interest received" value={formatINR(view.interestPaid)} foot={`of ${formatINR(totals.interest)} scheduled`} color="var(--green)" />
        <StatCard
          label="Late fees due"
          value={formatINR(view.lateFeesDue)}
          foot={`${formatINR(view.lateFeesPaid)} collected so far · ${loan.lateRule.replace(/_/g, " ")}`}
          color="var(--amber)"
        />
        <StatCard label="Borrower's deposits" value={formatINR(borrowerView?.capital || 0)} foot="Security against this loan" color="var(--violet)" />
      </div>

      {view.interestCapitalized + view.interestToArrears + view.interestWaived > 0.5 && (
        <div className={`alert ${view.interestArrears > 0.5 ? "alert-amber" : "alert-blue"} spread`} style={{ flexWrap: "wrap", gap: 10 }}>
          <span>
            Year-end unpaid interest:{" "}
            {[
              view.interestCapitalized > 0.5 && `${formatINR(view.interestCapitalized, { precise: true })} added to the loan`,
              view.interestToArrears > 0.5 &&
                `${formatINR(view.interestToArrears, { precise: true })} kept aside as interest owed (${formatINR(view.interestArrears, { precise: true })} still owed)`,
              view.interestWaived > 0.5 && `${formatINR(view.interestWaived, { precise: true })} forgiven`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {view.interestArrears > 0.5 && (
            <Button size="sm" onClick={() => setArrearsPay({ amount: String(view.interestArrears), date: todayISO() })}>
              Collect interest owed
            </Button>
          )}
        </div>
      )}

      <div className="row" style={{ alignItems: "flex-start" }}>
        <Card title="EMI schedule" sub={`${view.installments.length} EMIs · ${loan.principalRepayment.replace("_", " ")} principal · ${loan.interestCollection} interest`} pad={false} className="grow">
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Due date</th>
                  <th className="num">Loan part</th>
                  <th className="num">Interest</th>
                  <th className="num">Total</th>
                  <th className="num">Paid</th>
                  <th>Status</th>
                  <th className="num" style={{ textAlign: "center" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {view.installments.map((i) => {
                  const recorded = eventsByInstallment.get(i.index) || [];
                  return (
                    <tr key={i.index}>
                      <td className="muted mono">{i.index + 1}</td>
                      <td className="muted">
                        {formatDate(i.dueDate)}
                        {i.status === "overdue" && (
                          <div className="small" style={{ color: "var(--red)" }}>
                            {i.overdueDays}d late
                            {i.lateFeeDue > 0.005 && <> · +{formatINR(i.lateFeeDue, { precise: true })} late fee</>}
                          </div>
                        )}
                      </td>
                      <td className="num">{formatINR(i.principalDue)}</td>
                      <td className="num">
                        {formatINR(i.interestDue)}
                        {i.interestForgiven > 0.005 && (
                          <div className="small muted">{formatINR(i.interestForgiven, { precise: true })} not charged (closed early)</div>
                        )}
                        {i.interestCleared > 0.005 && (
                          <div className="small muted" title="Unpaid interest treated at a year end (capitalized, moved to arrears or waived)">
                            {formatINR(i.interestCleared, { precise: true })} settled at year end
                          </div>
                        )}
                      </td>
                      <td className="num" style={{ fontWeight: 650 }}>{formatINR(i.totalDue)}</td>
                      <td className="num mono">{formatINR(i.principalPaid + i.interestPaid)}</td>
                      <td>
                        <StatusBadge status={i.status} />
                        {i.lateFeeOverride?.mode === "waive" && <div className="small muted">Late fee waived</div>}
                        {i.lateFeeOverride?.mode === "amount" && (
                          <div className="small muted">Late fee {formatINR(i.lateFeeOverride.amount, { precise: true })} (set)</div>
                        )}
                        {i.lateFeePaid > 0.005 && <div className="small muted">{formatINR(i.lateFeePaid, { precise: true })} fee paid</div>}
                        {!view.closure && !view.isWrittenOff && (
                          <button type="button" className="link-btn" onClick={() => setLateFeeFor(i.index)} title="Follow the rule, set a fee or waive it for this EMI">
                            Late fee…
                          </button>
                        )}
                      </td>
                      <td className="num" style={{ whiteSpace: "nowrap" }}>
                        <div className="row" style={{ justifyContent: "flex-end", gap: 4 }}>
                          {i.status !== "paid" && i.status !== "closed" && (
                            <Button size="sm" variant="ghost" onClick={() => openQuickPay(i)} title="Record payment for this installment">
                              Pay
                            </Button>
                          )}
                          {i.status === "paid" && i.lateFeeDue > 0.005 && (
                            <Button
                              size="sm"
                              variant="ghost"
                              title="Collect the late fee still owed on this installment"
                              onClick={() =>
                                setShowRepay({
                                  type: EVENT_TYPES.LATE_FEE,
                                  memberId: loan.memberId,
                                  loanId: loan.id,
                                  installmentIndex: i.index,
                                  amount: String(i.lateFeeDue),
                                  date: todayISO(),
                                  description: `Late fee, installment ${i.index + 1}`,
                                })
                              }
                            >
                              Collect fee
                            </Button>
                          )}
                          {recorded.map((ev) => isLocked(ev) ? (
                            <span key={ev.id} className="lock-mark" title="Closed year: reopen the year on Year End to change this">🔒</span>
                          ) : (
                            <span key={ev.id} className="row" style={{ gap: 2 }}>
                              <button
                                className="btn btn-sm btn-ghost"
                                onClick={() => setEditEvent(ev)}
                                title={`Edit ${ev.type === EVENT_TYPES.INTEREST_PAYMENT ? "interest" : ev.type === EVENT_TYPES.LATE_FEE ? "late fee" : "principal"} payment (${formatINR(ev.amount)})`}
                                style={{ padding: "4px 8px", borderRadius: 8 }}
                              >
                                <IconEdit width={13} height={13} />
                              </button>
                              <button
                                className="btn btn-sm btn-ghost"
                                onClick={() => setDeleteConfirm(ev)}
                                title="Delete this payment"
                                style={{ padding: "4px 8px", borderRadius: 8, color: "var(--red)" }}
                              >
                                <IconTrash width={13} height={13} />
                              </button>
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="small faint" style={{ padding: "8px 14px" }}>
            ✎ edits a payment recorded against that installment · 🗑 removes it · Pay lets you pay principal, interest or both, in full or in part, plus any late fee · Late fee… sets, waives or resets the fee on one EMI
          </div>
        </Card>

        <div style={{ width: 300, flexShrink: 0 }}>
          <Card title="Loan Terms" pad>
            <div className="stack" style={{ gap: 8 }}>
              {[
                ["Loan amount", formatINR(loan.principal)],
                ["Rate", `${loan.rate}% / ${loan.rateUnit === "yearly" ? "year" : "month"}`],
                ["Interest method", loan.interestMethod.replace("_", " ")],
                ["Interest collected", loan.interestCollection],
                ["Loan repaid", loan.principalRepayment.replace("_", " ")],
                ["Months", `${loan.tenureMonths} months`],
                ["Days allowed after due date", `${loan.gracePeriodDays} days`],
                ["Late rule", loan.lateRule.replace(/_/g, " ")],
                ...(loan.lateRule === "fixed_penalty" ? [["Late fee", `${formatINR(loan.lateFixedPenalty)} / installment`]] : []),
                ...(loan.lateRule === "percentage_penalty" ? [["Late fee", `${loan.latePercentagePenalty}% of overdue`]] : []),
                ...(loan.lateRule === "additional_interest" ? [["Extra late interest", `${loan.lateAdditionalInterestRate}% / month`]] : []),
                ...(Object.keys(loan.lateFeeOverrides || {}).length
                  ? [["Late fee changed on", `${Object.keys(loan.lateFeeOverrides).length} EMI${Object.keys(loan.lateFeeOverrides).length === 1 ? "" : "s"}`]]
                  : []),
                ...(view.closure ? [["Closed early", formatDate(view.closure.date)]] : []),
                ["Unpaid interest at year end", UNPAID_INTEREST_LABELS[loan.unpaidInterestRule || state.rules.unpaidInterestRule || UNPAID_INTEREST_RULES.CARRY_FORWARD]],
              ].map(([k, v]) => (
                <div className="spread" key={k}>
                  <span className="small muted">{k}</span>
                  <span className="small" style={{ fontWeight: 650, textAlign: "right" }}>
                    {v}
                  </span>
                </div>
              ))}
            </div>
          </Card>

          <Card title="Referral, Guarantors & Security" pad style={{ marginTop: 14 }}>
            {!referrer && guarantors.length === 0 && !loan.security ? (
              <div className="small muted">None recorded.</div>
            ) : (
              <div className="stack" style={{ gap: 10 }}>
                {referrer && (
                  <Link to={`/members/${referrer.id}`} className="row" style={{ gap: 10 }}>
                    <Avatar name={referrer.name} id={referrer.id} size="sm" />
                    <div>
                      <div style={{ fontWeight: 650, fontSize: 13.5 }}>{referrer.name}</div>
                      <div className="small faint">Referred this loan</div>
                    </div>
                  </Link>
                )}
                {guarantors.map((g) => (
                  <Link to={`/members/${g.id}`} key={g.id} className="row" style={{ gap: 10 }}>
                    <Avatar name={g.name} id={g.id} size="sm" />
                    <div>
                      <div style={{ fontWeight: 650, fontSize: 13.5 }}>{g.name}</div>
                      <div className="small faint">Guarantor</div>
                    </div>
                  </Link>
                ))}
                {loan.security && (
                  <div className="small" style={{ background: "var(--bg-soft)", borderRadius: 8, padding: "8px 10px" }}>
                    🔒 {loan.security}
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>
      </div>

      <Card title="Payments recorded" sub={`${payments.length} entr${payments.length === 1 ? "y" : "ies"} · every EMI payment, late fee and payoff on this loan`} pad={false}>
        {payments.length === 0 ? (
          <div className="small muted" style={{ padding: 14 }}>No payments recorded yet.</div>
        ) : (
          <div className="pay-list">
            {payments.map((ev) => (
              <div className="pay-item" key={ev.id}>
                <div className="pay-item-main">
                  <div className="pay-item-title">
                    {PAY_LABEL[ev.type]}
                    {ev.arrears ? " (arrears)" : ""}
                    <span className="muted" style={{ fontWeight: 500 }}>
                      {" · "}
                      {ev.closure
                        ? "early closure"
                        : ev.installmentIndex !== undefined && ev.installmentIndex !== null
                          ? `EMI #${ev.installmentIndex + 1}`
                          : "not tied to an EMI"}
                    </span>
                  </div>
                  <div className="small muted">
                    {formatDate(ev.date)} · {ev.account === "bank" ? "Bank" : "Cash"}
                    {ev.description ? ` · ${ev.description}` : ""}
                  </div>
                </div>
                <div className="pay-item-amt">{formatINR(ev.amount, { precise: true })}</div>
                {isLocked(ev) && <span className="lock-mark" title="Closed year: reopen the year on Year End to change this">🔒</span>}
                {ev.type !== EVENT_TYPES.LOAN_WRITE_OFF && !ev.closure && !isLocked(ev) && (
                  <div className="pay-item-actions">
                    <button className="btn btn-sm btn-ghost" onClick={() => setEditEvent(ev)} title="Edit this payment" style={{ padding: "4px 8px", borderRadius: 8 }}>
                      <IconEdit width={13} height={13} />
                    </button>
                    <button
                      className="btn btn-sm btn-ghost"
                      onClick={() => setDeleteConfirm(ev)}
                      title="Delete this payment"
                      style={{ padding: "4px 8px", borderRadius: 8, color: "var(--red)" }}
                    >
                      <IconTrash width={13} height={13} />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <InstallmentLateFeeModal
        open={lateFeeFor !== null}
        loan={loan}
        installment={lateFeeFor !== null ? view.installments[lateFeeFor] : null}
        onClose={(mode) => {
          setLateFeeFor(null);
          if (mode) toast(mode === "waive" ? "Late fee waived on this EMI." : mode === "amount" ? "Late fee set for this EMI." : "This EMI follows the loan's late rule again.");
        }}
      />
      <EarlyCloseModal
        open={showClose}
        loan={loan}
        onClose={(done) => {
          setShowClose(false);
          if (done) toast("Loan closed early.");
        }}
      />
      <ConfirmModal
        open={confirmReopen}
        onClose={() => setConfirmReopen(false)}
        onConfirm={() => {
          const payoff = state.events.filter((e) => e.loanId === loan.id && e.closure);
          setConfirmReopen(false);
          if (payoff.some(isLocked)) {
            toast("This early close is in a closed year. Reopen the year on Year End first.", { duration: 7000 });
            return;
          }
          for (const e of payoff) deleteEvent(e.id);
          updateLoan(loan.id, { closedOn: null, closure: null });
          toast("Early close undone. The loan is open again.");
        }}
        title="Undo early close?"
        confirmLabel="Undo early close"
        danger
      >
        <p className="muted">
          This removes the payoff payments booked when the loan was closed early on {formatDate(view.closure?.date)} and opens the loan again
          with its original schedule.
        </p>
      </ConfirmModal>

      <EventFormModal
        open={!!showRepay}
        onClose={() => setShowRepay(null)}
        preset={showRepay || {}}
      />
      <EventFormModal
        open={!!editEvent}
        onClose={() => setEditEvent(null)}
        editEvent={editEvent}
        onDelete={(ev) => {
          if (deleteEvent(ev.id)) toast("Payment deleted.");
        }}
      />
      <ConfirmModal
        open={!!deleteConfirm}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={() => {
          if (deleteConfirm) {
            if (deleteEvent(deleteConfirm.id)) toast("Payment deleted.");
          }
          setDeleteConfirm(null);
        }}
        title="Delete payment?"
        confirmLabel="Delete"
        danger
      >
        <p className="muted">
          This removes the {deleteConfirm?.type === EVENT_TYPES.INTEREST_PAYMENT ? "interest" : deleteConfirm?.type === EVENT_TYPES.LATE_FEE ? "late fee" : "principal"} payment
          {" "}<b>{formatINR(deleteConfirm?.amount || 0)}</b> recorded on {formatDate(deleteConfirm?.date)}.
          <br /><br />
          The installment status will re-derive automatically. This cannot be undone.
        </p>
      </ConfirmModal>
      <ConfirmModal
        open={confirmWriteOff}
        onClose={() => setConfirmWriteOff(false)}
        onConfirm={() => {
          addEvent({
            type: EVENT_TYPES.LOAN_WRITE_OFF,
            date: todayISO(),
            memberId: loan.memberId,
            loanId: loan.id,
            amount: view.outstandingPrincipal,
            description: "Bad debt write-off (remaining principal)",
          });
          setConfirmWriteOff(false);
          toast("Loan written off.");
        }}
        title="Mark this loan as can't be recovered?"
        confirmLabel="Yes, can't be recovered"
        danger
      >
        <p className="muted">
          Records a <b>bad debt write-off</b> of <b>{formatINR(view.outstandingPrincipal, { precise: true })}</b> (the principal still
          outstanding). The loan closes as defaulted and the amount is deducted from this year's profit. No cash moves. You can undo it by
          deleting the write-off from the ledger.
        </p>
      </ConfirmModal>
      <Modal
        open={!!arrearsPay}
        onClose={() => setArrearsPay(null)}
        title="Collect interest owed"
        footer={
          <>
            <Button onClick={() => setArrearsPay(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!(Number(arrearsPay?.amount) > 0)}
              onClick={() => {
                addEvent({
                  type: EVENT_TYPES.INTEREST_PAYMENT,
                  date: arrearsPay.date,
                  memberId: loan.memberId,
                  loanId: loan.id,
                  amount: Number(arrearsPay.amount),
                  arrears: true,
                  description: "Interest arrears payment",
                });
                setArrearsPay(null);
                toast("Interest owed payment recorded.");
              }}
            >
              Record payment
            </Button>
          </>
        }
      >
        <p className="muted" style={{ marginTop: 0 }}>
          {formatINR(view.interestArrears, { precise: true })} of interest arrears is still owed. This payment is counted as interest income
          in the year it's received.
        </p>
        <div className="form-grid">
          <Field label="Date">
            <input type="date" value={arrearsPay?.date || ""} onChange={(e) => setArrearsPay((p) => ({ ...p, date: e.target.value }))} />
          </Field>
          <Field label="Amount (₹)">
            <NumberInput value={arrearsPay?.amount || ""} min="0" onChange={(e) => setArrearsPay((p) => ({ ...p, amount: e.target.value }))} />
          </Field>
        </div>
      </Modal>
      {showEdit && <LoanFormModal open={showEdit} onClose={() => setShowEdit(false)} editLoan={loan} />}
    </div>
  );
}
