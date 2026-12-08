import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useKopri } from "../state/KopriContext.jsx";
import { computeYearEnd, financialYearBounds, financialYearOf, deriveAccounts, derivePortfolio } from "../lib/calculations.js";
import { formatINR, formatDate, todayISO } from "../lib/format.js";
import { Card, StatCard, Button, Badge, Avatar, EmptyState, Modal, NumberInput, toast } from "../components/ui.jsx";
import { GuideSteps } from "../components/Guide.jsx";
import { collectionList } from "../lib/collect.js";
import { PROFIT_DISTRIBUTION, UNPAID_INTEREST_RULES, UNPAID_INTEREST_LABELS } from "../lib/constants.js";

// What each treatment does to the borrower's balance, in plain words.
const ACTION_EFFECT = {
  [UNPAID_INTEREST_RULES.CARRY_FORWARD]: "Stays on the overdue installments",
  [UNPAID_INTEREST_RULES.SEPARATE_OUTSTANDING]: "Owed as interest arrears; no late charges",
  [UNPAID_INTEREST_RULES.CAPITALIZE]: "Added to principal; bears interest from next period",
  [UNPAID_INTEREST_RULES.WRITE_OFF]: "Forgiven; borrower no longer owes it",
};
const MANUAL_CHOICES = [
  UNPAID_INTEREST_RULES.CARRY_FORWARD,
  UNPAID_INTEREST_RULES.SEPARATE_OUTSTANDING,
  UNPAID_INTEREST_RULES.CAPITALIZE,
  UNPAID_INTEREST_RULES.WRITE_OFF,
];

export default function YearEnd() {
  const { state, saveYearEnd, settleYearEnd, reopenYearEnd, closedThrough } = useKopri();
  const currentFY = financialYearOf(todayISO(), state.rules.financialYearStart || "04-01");
  const [year, setYear] = useState(String(currentFY));
  const [confirmSettle, setConfirmSettle] = useState(false);
  const [confirmAllocate, setConfirmAllocate] = useState(false);
  const [confirmReopen, setConfirmReopen] = useState(false);
  // The FY starts on the configured month/day (Kopri Rules) and runs a year.
  const fyStart = state.rules.financialYearStart || "04-01";
  const fyEnd = financialYearBounds(year, fyStart).yearEndDate;
  const fyLabel = fyStart === "01-01" ? year : `${year}–${Number(year) + 1}`;

  // Choices for loans whose unpaid-interest rule is "decide at year end".
  const [interestActions, setInterestActions] = useState({});
  const computed = useMemo(() => computeYearEnd(state, fyEnd, { interestActions }), [state, fyEnd, interestActions]);
  const loanById = useMemo(() => Object.fromEntries(state.loans.map((l) => [l.id, l])), [state.loans]);
  const memberById = useMemo(() => Object.fromEntries(state.members.map((m) => [m.id, m])), [state.members]);
  const existing = state.yearEnds?.find((y) => y.year === year);

  // Custom split: profit shares typed in by hand before saving.
  const isCustom = state.rules.profitDistribution === PROFIT_DISTRIBUTION.CUSTOM;
  const [customShares, setCustomShares] = useState({});
  const editingCustom = isCustom && !existing;

  // Once saved, show the allocation exactly as recorded (later ledger entries,
  // such as the settlement payouts themselves, must not change it).
  const result = useMemo(() => {
    if (existing?.allocations) return { ...computed, allocations: existing.allocations };
    if (!editingCustom) return computed;
    const allocations = computed.allocations.map((a) => {
      const profitShare = Number(customShares[a.memberId]) || 0;
      return { ...a, profitShare, settlement: Math.round((a.capital + profitShare) * 100) / 100 };
    });
    return { ...computed, allocations };
  }, [computed, existing, editingCustom, customShares]);
  const liquid = useMemo(() => deriveAccounts(state.events).total, [state.events]);
  const totalPayout = result.allocations.reduce((s, a) => s + Math.max(0, a.settlement), 0);
  const totalShares = Math.round(result.allocations.reduce((s, a) => s + a.profitShare, 0) * 100) / 100;
  const sharesMatch = Math.abs(totalShares - result.distributable) < 1;
  // A loss year closes too: each member's part of the loss comes off their
  // balance, split the same way profit would be.
  const isLoss = result.distributable < -0.5;
  const canSave = sharesMatch && (result.allocations.length > 0 || Math.abs(result.distributable) <= 0.5);
  // Only the newest closed year can be reopened.
  const isLatestClosed = !!existing && existing.yearEndDate === closedThrough;
  const unpaid = result.unpaidInterest || [];
  const unpaidTotal = Math.round(unpaid.reduce((s, u) => s + u.amount, 0) * 100) / 100;
  const treatedCount = unpaid.filter((u) => u.action !== UNPAID_INTEREST_RULES.CARRY_FORWARD).length;

  // Year-end guide: what is left to do, in order.
  const unpaidByYearEnd = useMemo(() => {
    const list = collectionList(state, todayISO()).toCollect.filter((i) => i.dueDate <= fyEnd);
    return { count: list.length, total: list.reduce((a, i) => a + i.amount, 0) };
  }, [state, fyEnd]);
  const stuckLoans = useMemo(
    () => derivePortfolio(state).loanViews.filter((l) => !l.isWrittenOff && l.outstandingPrincipal > 0.5 && (l.effectiveStatus === "defaulted" || l.overdueDaysMax > 90)),
    [state]
  );
  const scrollTo = (id) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const guideSteps = [
    {
      title: "Collect what you can",
      text: unpaidByYearEnd.count
        ? `${unpaidByYearEnd.count} payment${unpaidByYearEnd.count === 1 ? "" : "s"} due by ${formatDate(fyEnd)} still unpaid (${formatINR(unpaidByYearEnd.total)}).`
        : "Everything due this year has been collected.",
      done: unpaidByYearEnd.count === 0 || !!existing,
      action: { label: "Open Collect", to: "/" },
    },
    {
      title: "Decide about loans that won't be paid",
      text: stuckLoans.length
        ? `${stuckLoans.length} loan${stuckLoans.length === 1 ? " is" : "s are"} more than 3 months late or marked not paying. Open the loan and tap "Can't recover" if the money is lost. This lowers the profit shared.`
        : "No loans are badly late.",
      done: stuckLoans.length === 0 || !!existing,
      action: stuckLoans.length ? { label: `Open ${stuckLoans.length === 1 ? "the loan" : "first loan"}`, to: `/loans/${stuckLoans[0].id}` } : null,
    },
    {
      title: "Check the profit and save the split",
      text: existing
        ? isLoss
          ? `Saved. The loss of ${formatINR(-result.distributable)} was shared among ${result.allocations.length} members.`
          : `Saved. ${formatINR(result.distributable)} shared among ${result.allocations.length} members.`
        : isLoss
          ? `This year made a loss of ${formatINR(-result.distributable)}. It will be shared among ${result.allocations.length} members. Check the list, then tap "Save allocation".`
          : `${formatINR(result.distributable)} to share among ${result.allocations.length} members after the reserve and manager's share. Check the list, then tap "Save allocation".`,
      done: !!existing,
      action: { label: "Show the split", onClick: () => scrollTo("ye-allocate") },
    },
    {
      title: "Pay the members",
      text: existing?.settled ? `Paid on ${formatDate(existing.settledDate)}.` : "Tap \"Settle & payout\" to record each member's money back plus profit.",
      done: !!existing?.settled,
      action: existing ? { label: "Go to payout", onClick: () => scrollTo("ye-allocate") } : null,
    },
  ];

  const distributionLabel = {
    [PROFIT_DISTRIBUTION.EQUAL]: "Equal shares",
    [PROFIT_DISTRIBUTION.CURRENT_CONTRIBUTION]: "Share of current capital",
    [PROFIT_DISTRIBUTION.AVERAGE_CONTRIBUTION]: "Share of average contribution",
    [PROFIT_DISTRIBUTION.CONTRIBUTION_X_TIME]: "Contribution × time held",
    [PROFIT_DISTRIBUTION.CUSTOM]: "Custom (manual)",
  }[state.rules.profitDistribution];

  const waterfall = [
    ["Interest collected", result.interestCollected, true],
    ["Penalties / late fees", result.penaltiesCollected, true],
    ["Other income", result.otherIncome, true],
    ["Expenses", result.expenses, false],
    ["Bad debt write-offs", result.badDebt, false],
    ["Gross profit", result.grossProfit, null],
    ["Reserve (reserve rate)", result.reserve, false],
    ["Manager's charges", result.managerCharges, false],
    [isLoss ? "Loss to share" : "Distributable profit", result.distributable, null],
  ];

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <div className="page-title">Year-End Settlement</div>
          <div className="page-sub">
            Financial year {fyLabel} · profit split: <b>{distributionLabel}</b> (change in Kopri Rules)
          </div>
        </div>
        <div className="row">
          <select value={year} onChange={(e) => setYear(e.target.value)} style={{ width: 110 }}>
            {[String(currentFY - 1), String(currentFY), String(currentFY + 1)].map((y) => (
              <option key={y} value={y}>
                FY {y}
              </option>
            ))}
          </select>
          {existing?.settled ? (
            <Badge tone="green" dot>
              Settled {formatDate(existing.settledDate)}
            </Badge>
          ) : existing ? (
            <Badge tone="amber" dot>
              Closed, not paid yet
            </Badge>
          ) : (
            <Badge tone="gray">Not yet computed</Badge>
          )}
        </div>
      </div>

      <GuideSteps title={`Year-end guide · FY ${fyLabel}`} sub="Do these in order. Green ticks show what is done." steps={guideSteps} />

      <div className="stat-grid">
        <StatCard label="Gross profit" value={formatINR(result.grossProfit)} foot={`FY ${fyLabel}`} color="var(--green)" />
        <StatCard label="Reserve held" value={formatINR(result.reserve)} foot={`${state.rules.reserveRate || 0}% of gross`} color="var(--amber)" />
        <StatCard label="Manager charges" value={formatINR(result.managerCharges)} foot={`${state.rules.managerChargesRate || 0}% of gross`} color="var(--violet)" />
        <StatCard
          label={isLoss ? "Loss to share" : "Distributable profit"}
          value={formatINR(result.distributable)}
          foot={`${result.allocations.length} members eligible`}
          color={isLoss ? "var(--red)" : "var(--primary)"}
        />
      </div>

      {existing && (
        <div className="alert alert-green year-closed-note">
          <div>
            <b>FY {fyLabel} is closed.</b> Entries up to {formatDate(existing.yearEndDate)} are locked so the books can't change by mistake.
            {isLatestClosed ? " Need to fix something? Tap \"Reopen year\" below." : " To change it, reopen the newer years first."}
          </div>
        </div>
      )}
      {!existing && isLoss && (
        <div className="alert alert-amber">
          <div>
            This year made a <b>loss of {formatINR(-result.distributable)}</b>. You can still close the year: each member's part of the loss comes off
            their balance, split the same way profit would be ({distributionLabel?.toLowerCase()}).
          </div>
        </div>
      )}

      <div className="row" style={{ alignItems: "flex-start" }}>
        <Card title="Profit Waterfall" sub="From income collected to what members split" pad className="grow">
          <div className="stack" style={{ gap: 0 }}>
            {waterfall.map(([label, value, type], i) => {
              const isTotal = type === null;
              return (
                <div
                  key={label}
                  className="spread"
                  style={{
                    padding: "9px 4px",
                    borderBottom: i < waterfall.length - 1 ? "1px solid var(--border)" : "none",
                    ...(isTotal ? { background: "var(--bg-soft)", borderRadius: 8, padding: "10px 12px", margin: "2px 0" } : {}),
                  }}
                >
                  <span style={{ fontWeight: isTotal ? 750 : 550, color: isTotal ? "var(--text)" : "var(--text-soft)" }}>{label}</span>
                  <span
                    className="mono"
                    style={{
                      fontWeight: isTotal ? 800 : 650,
                      fontSize: isTotal ? 15 : 13.5,
                      color: type === null ? "var(--text)" : type ? "var(--green)" : "var(--red)",
                    }}
                  >
                    {type === null ? "" : type ? "+ " : "− "}
                    {formatINR(value)}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="divider" />
          <div className="small muted">
            Reserve and manager charges are configurable percentages of gross profit in{" "}
            <Link to="/rules" style={{ fontWeight: 650, color: "var(--primary-text)" }}>
              Kopri Rules
            </Link>
            .
          </div>
        </Card>

        <div id="ye-allocate" className="grow" style={{ flex: 1.4, scrollMarginTop: 80 }}>
        <Card title="Profit Allocation" sub="How the distributable profit is split" pad>
          {result.allocations.length === 0 ? (
            <EmptyState icon="🎯" title="No eligible members" sub="Members need positive capital to receive a share." />
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              {result.allocations
                .slice()
                .sort((a, b) => (editingCustom ? b.capital - a.capital : b.profitShare - a.profitShare))
                .map((a) => {
                  const m = memberById[a.memberId];
                  const pct = Math.abs(result.distributable) > 0.005 ? ((a.profitShare / result.distributable) * 100).toFixed(1) : "0";
                  return (
                    <div key={a.memberId} className="spread" style={{ padding: "8px 4px", borderBottom: "1px solid var(--border)" }}>
                      <div className="member-cell">
                        <Avatar name={m?.name || "?"} id={a.memberId} size="sm" />
                        <div>
                          <div style={{ fontWeight: 650, fontSize: 13.5 }}>{m?.name || "Unknown"}</div>
                          <div className="small faint">
                            balance {formatINR(a.capital)} · avg over year {formatINR(a.averageContribution)}
                          </div>
                        </div>
                      </div>
                      {editingCustom ? (
                        <div className="num" style={{ width: 120 }}>
                          <NumberInput
                            value={customShares[a.memberId] ?? ""}
                            min={isLoss ? undefined : "0"}
                            placeholder="0"
                            onChange={(e) => setCustomShares((c) => ({ ...c, [a.memberId]: e.target.value }))}
                          />
                        </div>
                      ) : (
                        <div className="num">
                          <div style={{ fontWeight: 750 }}>{formatINR(a.profitShare)}</div>
                          <div className="small faint">{pct}% of {isLoss ? "loss" : "profit"}</div>
                        </div>
                      )}
                    </div>
                  );
                })}
              <div className="spread" style={{ padding: "10px 4px 0" }}>
                <span className="small muted">Total distributed</span>
                <b className="mono" style={sharesMatch ? undefined : { color: "var(--red)" }}>
                  {formatINR(totalShares)}
                  {sharesMatch ? "" : ` of ${formatINR(result.distributable)}`}
                </b>
              </div>
            </div>
          )}

          <div className="divider" />
          <div className="spread">
            <div className="small muted">
              {existing ? (
                existing.settled ? (
                  <>Members have been paid — settlement recorded {formatDate(existing.settledDate)}.</>
                ) : (
                  <>Allocation saved. Settle to create payouts (capital + profit) in the ledger.</>
                )
              ) : (
                <>Preview only — nothing has been recorded yet.</>
              )}
            </div>
            <div className="row">
              {!existing && (
                <Button variant="primary" onClick={() => setConfirmAllocate(true)} disabled={!canSave}>
                  Save allocation
                </Button>
              )}
              {isLatestClosed && (
                <Button onClick={() => setConfirmReopen(true)}>Reopen year</Button>
              )}
              {existing && !existing.settled && (
                <Button variant="primary" onClick={() => setConfirmSettle(true)}>
                  Settle & payout
                </Button>
              )}
            </div>
          </div>
        </Card>
        </div>
      </div>

      <Card title="Settlement Summary" sub="What each member receives at year end — capital back plus their profit share" pad>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Member</th>
                <th className="num">Capital</th>
                <th className="num">Profit share</th>
                <th className="num">Total payout</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {result.allocations
                .slice()
                .sort((a, b) => b.settlement - a.settlement)
                .map((a) => {
                  const m = memberById[a.memberId];
                  return (
                    <tr key={a.memberId}>
                      <td>
                        <Link to={`/members/${a.memberId}`} style={{ fontWeight: 650 }}>
                          {m?.name || "Unknown"}
                        </Link>
                      </td>
                      <td className="num">{formatINR(a.capital)}</td>
                      <td className="num" style={{ color: "var(--green)", fontWeight: 650 }}>
                        +{formatINR(a.profitShare)}
                      </td>
                      <td className="num" style={{ fontWeight: 750 }}>
                        {formatINR(a.settlement)}
                      </td>
                      <td>{existing?.settled ? <Badge tone="green">Paid</Badge> : <Badge tone="gray">Pending</Badge>}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card
        title="Unpaid Interest at Year End"
        sub={`Interest due by ${formatDate(fyEnd)} that borrowers haven't paid. Profit only counts interest actually received, so this doesn't change the split above; it changes what each borrower owes from now on.`}
        pad
      >
        {unpaid.length === 0 ? (
          <EmptyState icon="✅" title="No unpaid interest" sub="Every installment due by the year end has its interest paid." />
        ) : (
          <div className="table-wrap">
            <table className="data unpaid-interest">
              <thead>
                <tr>
                  <th>Loan</th>
                  <th className="num">Unpaid interest</th>
                  <th>Loan's rule</th>
                  <th>What happens</th>
                </tr>
              </thead>
              <tbody>
                {unpaid.map((u) => {
                  const m = memberById[u.memberId];
                  const isManual = u.rule === UNPAID_INTEREST_RULES.MANUAL;
                  return (
                    <tr key={u.loanId}>
                      <td>
                        <Link to={`/loans/${u.loanId}`} style={{ fontWeight: 650 }}>
                          {m?.name || "Unknown"}
                        </Link>
                        <span className="mono muted small" style={{ marginLeft: 6 }}>
                          {loanById[u.loanId] ? u.loanId.toUpperCase() : ""}
                        </span>
                      </td>
                      <td className="num" style={{ fontWeight: 650 }}>
                        {formatINR(u.amount, { precise: true })}
                      </td>
                      <td className="small">{UNPAID_INTEREST_LABELS[u.rule] || u.rule}</td>
                      <td>
                        {isManual && !existing ? (
                          <select
                            aria-label={`Unpaid interest action for ${m?.name || u.loanId}`}
                            value={u.action}
                            onChange={(e) => setInterestActions((a) => ({ ...a, [u.loanId]: e.target.value }))}
                          >
                            {MANUAL_CHOICES.map((c) => (
                              <option key={c} value={c}>
                                {UNPAID_INTEREST_LABELS[c]}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <b className="small">{UNPAID_INTEREST_LABELS[u.action]}</b>
                        )}
                        <div className="small muted">{ACTION_EFFECT[u.action]}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {unpaid.length > 0 && (
          <div className="small muted" style={{ marginTop: 10 }}>
            Total {formatINR(unpaidTotal, { precise: true })} on {unpaid.length} loan{unpaid.length === 1 ? "" : "s"}.{" "}
            {existing
              ? "Applied when the allocation was saved."
              : treatedCount > 0
                ? `Saving the allocation records ${treatedCount} non-cash ledger entr${treatedCount === 1 ? "y" : "ies"} for these (delete one in the ledger to undo it).`
                : "Every loan here carries forward, so nothing extra is recorded."}{" "}
            Change a loan's rule with <b>Edit terms</b> on the loan.
          </div>
        )}
      </Card>

      {/* Confirm allocation */}
      <Modal
        open={confirmAllocate}
        onClose={() => setConfirmAllocate(false)}
        title="Save profit allocation?"
        footer={
          <>
            <Button onClick={() => setConfirmAllocate(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                saveYearEnd({ ...result, year: String(year) });
                setConfirmAllocate(false);
                toast("Allocation saved — profit events added to the ledger.");
              }}
            >
              Save allocation
            </Button>
          </>
        }
      >
        <p className="muted">
          {isLoss ? (
            <>
              This takes the loss of <b>{formatINR(-result.distributable)}</b> off members' balances, one entry per member in the ledger.
            </>
          ) : (
            <>
              This records <b>{formatINR(result.distributable)}</b> of distributable profit as one entry per member in the ledger.
            </>
          )}
          {treatedCount > 0 && (
            <>
              {" "}
              It also applies the year-end rule to unpaid interest on <b>{treatedCount}</b> loan{treatedCount === 1 ? "" : "s"} (no cash
              moves).
            </>
          )}
        </p>
        <p className="muted" style={{ marginTop: 8 }}>
          It also <b>closes FY {fyLabel}</b>: entries up to {formatDate(fyEnd)} can't be added, changed or deleted until you reopen the year.
        </p>
      </Modal>

      {/* Confirm reopen */}
      <Modal
        open={confirmReopen}
        onClose={() => setConfirmReopen(false)}
        title={`Reopen FY ${fyLabel}?`}
        footer={
          <>
            <Button onClick={() => setConfirmReopen(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                if (reopenYearEnd(String(year))) toast(`FY ${fyLabel} reopened. Fix what you need, then save the split again.`);
                setConfirmReopen(false);
                setCustomShares({});
              }}
            >
              Reopen year
            </Button>
          </>
        }
      >
        <p className="muted">
          This removes the year's profit split{existing?.settled ? " and the payout entries" : ""} from the ledger and unlocks entries up to{" "}
          {formatDate(fyEnd)}. Nothing else is deleted.
        </p>
        {existing?.settled && (
          <div className="alert alert-amber" style={{ marginTop: 10 }}>
            Members were already paid on {formatDate(existing.settledDate)}. After fixing the year, save the split and tap "Settle & payout" again so the
            books show the payouts.
          </div>
        )}
      </Modal>

      {/* Confirm settle */}
      <Modal
        open={confirmSettle}
        onClose={() => setConfirmSettle(false)}
        title={`Settle FY ${year} payouts?`}
        footer={
          <>
            <Button onClick={() => setConfirmSettle(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                settleYearEnd(String(year), todayISO());
                setConfirmSettle(false);
                toast("FY settled — payouts recorded in the ledger.");
              }}
            >
              Confirm settlement
            </Button>
          </>
        }
      >
        <p className="muted">
          Creates a <b>MEMBER_SETTLEMENT</b> ledger event for each member with their full payout: capital + profit share, paid out of the
          pool's cash. Total payout: <b>{formatINR(totalPayout)}</b>.
          {(existing?.managerCharges || 0) > 0.5 && (
            <>
              {" "}
              The manager's share of <b>{formatINR(existing.managerCharges)}</b> is paid out too. The reserve stays in the pool.
            </>
          )}
        </p>
        {totalPayout + (existing?.managerCharges || 0) > liquid + 0.5 && (
          <div className="alert alert-amber" style={{ marginTop: 10 }}>
            Cash + bank is only <b>{formatINR(liquid)}</b>, so the books will show a shortfall of{" "}
            <b>{formatINR(totalPayout + (existing?.managerCharges || 0) - liquid)}</b>. Collect outstanding loan repayments first, or settle once the money is in.
          </div>
        )}
      </Modal>
    </div>
  );
}