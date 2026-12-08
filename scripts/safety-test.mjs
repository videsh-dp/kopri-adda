// Tests for the launch safety fixes (no browser needed):
//   closed years are locked (and can be reopened), deposit rule changes only
//   count from a chosen month, a loss year can be closed, and backup files
//   can be made, read and restored.
// Run with:  npm run test:safety
import { rootReducer, createBook, activeBook, lockError, isEventLocked, closedThrough } from "../src/state/kopriStore.js";
import { computeYearEnd, deriveDeposits, rulesForMonth, monthlyDepositOf, FIRST_MONTH } from "../src/lib/calculations.js";
import { makeBackup, parseBackup, backupText, restoredRoot, backupReminder, contentHash, backupFileName } from "../src/lib/backup.js";

let failures = 0;
const ok = (name, cond, got) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond || got === undefined ? "" : `  (got ${JSON.stringify(got)})`}`);
  if (!cond) failures++;
};

const R = (root, action) => rootReducer(root, action);
const fresh = (rules = {}) => {
  let root = { version: 2, settings: { theme: "light" }, activeKopriId: "k", kopris: [{ ...createBook({ name: "Test" }), id: "k" }] };
  root = R(root, { type: "UPDATE_RULES", rules: { financialYearStart: "01-01", managerChargesRate: 10, reserveRate: 0, defaultMonthlyDeposit: 1000, ...rules } });
  return root;
};
const book = (root) => activeBook(root);
const months = (from, n) => Array.from({ length: n }, (_, i) => {
  const d = new Date(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1 + i, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
});

// ------------------------------------------------------------ Closed years
{
  let root = fresh();
  root = R(root, { type: "ADD_MEMBER", member: { id: "A", name: "A", joinedAt: "2025-01-01", depositStartMonth: "2025-01" } });
  root = R(root, { type: "ADD_MEMBER", member: { id: "B", name: "B", joinedAt: "2025-01-01", depositStartMonth: "2025-01" } });
  const add = (event) => (root = R(root, { type: "ADD_EVENT", event }));
  add({ id: "depA", type: "MEMBER_CONTRIBUTION", memberId: "A", amount: 12000, date: "2025-01-05" });
  add({ id: "depB", type: "MEMBER_CONTRIBUTION", memberId: "B", amount: 12000, date: "2025-01-05" });
  add({ id: "inc", type: "OTHER_INCOME", amount: 2000, date: "2025-06-01" });

  const ye = computeYearEnd(book(root), "2025-12-31");
  root = R(root, { type: "SAVE_YEAR_END", yearEnd: ye });
  ok("lock: saving the split closes the year", closedThrough(book(root)) === "2025-12-31");
  ok("lock: profit entries are tagged with the year", book(root).events.filter((e) => e.type === "PROFIT_ALLOCATION").every((e) => e.yearEnd === "2025"));

  const before = book(root).events.length;
  add({ type: "EXPENSE", amount: 100, date: "2025-11-01" });
  ok("lock: new entry dated in a closed year is refused", book(root).events.length === before);
  ok("lock: lockError explains why", /closed up to/.test(lockError(book(root), { type: "ADD_EVENT", event: { date: "2025-11-01" } })));
  root = R(root, { type: "DELETE_EVENT", id: "inc" });
  ok("lock: deleting an entry in a closed year is refused", book(root).events.some((e) => e.id === "inc"));
  root = R(root, { type: "UPDATE_EVENT", id: "inc", patch: { amount: 99999 } });
  ok("lock: editing an entry in a closed year is refused", book(root).events.find((e) => e.id === "inc").amount === 2000);
  ok("lock: moving an open-year entry into the closed year is refused", !!lockError(book(root), { type: "UPDATE_EVENT", id: "x", patch: { date: "2025-03-01" } }));
  add({ id: "jan", type: "EXPENSE", amount: 100, date: "2026-01-10" });
  ok("lock: entries after the closed year still work", book(root).events.some((e) => e.id === "jan"));
  root = R(root, { type: "SAVE_YEAR_END", yearEnd: { ...ye, allocations: [] } });
  ok("lock: a closed year can't be saved again", book(root).yearEnds.find((y) => y.year === "2025").allocations.length === 2);

  root = R(root, { type: "SETTLE_YEAR_END", year: "2025", date: "2026-02-01" });
  const payouts = book(root).events.filter((e) => e.type === "MEMBER_SETTLEMENT" || e.type === "MANAGER_PAYOUT");
  ok("lock: payouts are tagged with the year", payouts.length === 3 && payouts.every((e) => e.yearEnd === "2025"));
  ok("lock: payouts (dated after the year) are locked too", payouts.every((e) => isEventLocked(book(root), e)));
  root = R(root, { type: "DELETE_EVENT", id: payouts[0].id });
  ok("lock: a payout can't be deleted while the year is closed", book(root).events.some((e) => e.id === payouts[0].id));

  // Loans: a loan paid out in a closed year can't be moved or resized.
  root = R(root, { type: "ADD_LOAN", loan: { id: "L", memberId: "B", referredById: "A", principal: 5000, rate: 2, rateUnit: "monthly", interestMethod: "flat", startDate: "2025-05-01", tenureMonths: 5 }, disbursement: {} });
  ok("lock: a loan paid out in a closed year can't be added", !book(root).loans.some((l) => l.id === "L"));

  // Reopen: newest year first, removes the split and the payouts.
  root = R(root, { type: "REOPEN_YEAR_END", year: "2025" });
  ok("reopen: year is open again", closedThrough(book(root)) === "" && book(root).yearEnds.length === 0);
  ok(
    "reopen: split and payout entries are removed",
    !book(root).events.some((e) => ["PROFIT_ALLOCATION", "MEMBER_SETTLEMENT", "MANAGER_PAYOUT"].includes(e.type))
  );
  ok("reopen: other entries are kept", ["depA", "depB", "inc", "jan"].every((id) => book(root).events.some((e) => e.id === id)));
  root = R(root, { type: "DELETE_EVENT", id: "inc" });
  ok("reopen: entries can be changed again", !book(root).events.some((e) => e.id === "inc"));

  // Two closed years: only the newest can be reopened.
  root = R(root, { type: "SAVE_YEAR_END", yearEnd: computeYearEnd(book(root), "2025-12-31") });
  root = R(root, { type: "SAVE_YEAR_END", yearEnd: computeYearEnd(book(root), "2026-12-31") });
  ok("reopen: an older year can't be reopened before a newer one", /Reopen FY 2026 first/.test(lockError(book(root), { type: "REOPEN_YEAR_END", year: "2025" })));
  root = R(root, { type: "REOPEN_YEAR_END", year: "2025" });
  ok("reopen: refused reopen changes nothing", book(root).yearEnds.length === 2);

  // Older data: payouts saved before tags existed are matched by their wording.
  const old = { id: "o", type: "MEMBER_SETTLEMENT", date: "2027-02-01", description: "FY 2026 settlement payout (capital + profit)" };
  ok("lock: untagged old payout is still recognised", isEventLocked(book(root), old));
}

// ------------------------------------------------------------ Loss year
{
  let root = fresh({ profitDistribution: "current_contribution" });
  root = R(root, { type: "ADD_MEMBER", member: { id: "A", name: "A", joinedAt: "2025-01-01" } });
  root = R(root, { type: "ADD_MEMBER", member: { id: "B", name: "B", joinedAt: "2025-01-01" } });
  const add = (event) => (root = R(root, { type: "ADD_EVENT", event }));
  add({ type: "MEMBER_CONTRIBUTION", memberId: "A", amount: 30000, date: "2025-01-05", lumpSum: true });
  add({ type: "MEMBER_CONTRIBUTION", memberId: "B", amount: 10000, date: "2025-01-05", lumpSum: true });
  add({ type: "INTEREST_PAYMENT", memberId: "A", amount: 1000, date: "2025-04-01" });
  add({ type: "EXPENSE", amount: 5000, date: "2025-06-01" });
  const ye = computeYearEnd(book(root), "2025-12-31");
  ok("loss: no manager's share or reserve from a loss", ye.managerCharges === 0 && ye.reserve === 0);
  ok("loss: loss to share is −4,000", ye.distributable === -4000, ye.distributable);
  const a = ye.allocations.find((x) => x.memberId === "A");
  const b = ye.allocations.find((x) => x.memberId === "B");
  ok("loss: shared in proportion to deposits (A 75%, B 25%)", a.profitShare === -3000 && b.profitShare === -1000, [a.profitShare, b.profitShare]);
  ok("loss: payout is deposit minus loss share", a.settlement === 27000 && b.settlement === 9000);
  root = R(root, { type: "SAVE_YEAR_END", yearEnd: ye });
  const losses = book(root).events.filter((e) => e.type === "PROFIT_ALLOCATION");
  ok("loss: a loss year can be closed", book(root).yearEnds.length === 1 && losses.length === 2 && losses.every((e) => e.amount < 0));
  root = R(root, { type: "SETTLE_YEAR_END", year: "2025", date: "2026-01-15" });
  const paid = book(root).events.filter((e) => e.type === "MEMBER_SETTLEMENT").reduce((s, e) => s + e.amount, 0);
  ok("loss: members are paid back deposits less the loss", paid === 36000, paid);
}

// ------------------------------------------------------------ Effective-dated deposit rules
{
  let root = fresh({ depositDueDay: 1, depositDeadlineDay: 10 });
  root = R(root, { type: "ADD_MEMBER", member: { id: "D", name: "D", joinedAt: "2025-01-01", depositStartMonth: "2025-01" } });
  const add = (event) => (root = R(root, { type: "ADD_EVENT", event }));
  // Paid 1,000 on the 5th of Jan–Jun 2025: on time under the old rules.
  for (const ym of months("2025-01", 6)) add({ type: "MEMBER_CONTRIBUTION", memberId: "D", amount: 1000, date: `${ym}-05`, depositMonth: ym });
  const grade = (r) => deriveDeposits(book(r).members[0], book(r).events, book(r).rules, "2025-06-28");
  ok("deposits: all six months paid on time to start", grade(root).months.every((m) => m.status === "paid"));

  // Raise the deposit to 1,500 and move the deadline to the 3rd, from April.
  root = R(root, { type: "UPDATE_RULES", rules: { defaultMonthlyDeposit: 1500, depositDeadlineDay: 3 }, effectiveFrom: "2025-04" });
  const g = grade(root);
  ok("deposits: Jan–Mar keep the old amount and stay paid", g.months.slice(0, 3).every((m) => m.expected === 1000 && m.status === "paid"));
  ok("deposits: Apr–Jun use the new amount", g.months.slice(3).every((m) => m.expected === 1500), g.months.map((m) => m.expected));
  ok("deposits: Apr–Jun use the new deadline", g.months[3].deadline === "2025-04-03");
  ok("deposits: rules for March are the old ones", rulesForMonth(book(root).rules, "2025-03").depositDeadlineDay === 10);
  ok("deposits: newest values stay on the rules", book(root).rules.defaultMonthlyDeposit === 1500 && book(root).rules.depositDeadlineDay === 3);

  // A later change from June replaces nothing before June.
  root = R(root, { type: "UPDATE_RULES", rules: { defaultMonthlyDeposit: 2000 }, effectiveFrom: "2025-06" });
  const g2 = grade(root);
  ok("deposits: second change only from June", g2.months.map((m) => m.expected).join() === "1000,1000,1000,1500,1500,2000", g2.months.map((m) => m.expected));

  // "All months" fixes a mistake everywhere.
  root = R(root, { type: "UPDATE_RULES", rules: { defaultMonthlyDeposit: 1000, depositDeadlineDay: 10 }, effectiveFrom: FIRST_MONTH });
  ok("deposits: 'all months' applies everywhere", !book(root).rules.depositRuleHistory && grade(root).months.every((m) => m.expected === 1000 && m.status === "paid"));

  // A member's own amount, from a month.
  root = R(root, { type: "UPDATE_MEMBER", id: "D", patch: { monthlyDeposit: 500 }, effectiveFrom: "2025-05" });
  const m = book(root).members[0];
  ok("member amount: earlier months keep the old amount", monthlyDepositOf(m, book(root).rules, "2025-04") === 1000);
  ok("member amount: new amount from May", monthlyDepositOf(m, book(root).rules, "2025-05") === 500 && m.monthlyDeposit === 500);
  ok("member amount: April stays paid", grade(root).months[3].status === "paid");

  // No deposits yet: a change applies from the start.
  let empty = fresh();
  empty = R(empty, { type: "ADD_MEMBER", member: { id: "E", name: "E", joinedAt: "2025-01-01", depositStartMonth: "2025-01" } });
  empty = R(empty, { type: "UPDATE_RULES", rules: { depositDueDay: 5 } });
  ok("deposits: before any deposit, a change needs no start month", !book(empty).rules.depositRuleHistory);

  // A closed year can't get new deposit rules.
  root = R(root, { type: "SAVE_YEAR_END", yearEnd: computeYearEnd(book(root), "2025-12-31") });
  ok("deposits: start month inside a closed year is refused", !!lockError(book(root), { type: "UPDATE_RULES", rules: { depositDueDay: 7 }, effectiveFrom: "2025-09" }));
  ok("deposits: start month after the closed year is fine", !lockError(book(root), { type: "UPDATE_RULES", rules: { depositDueDay: 7 }, effectiveFrom: "2026-01" }));
}

// ------------------------------------------------------------ Backup and restore
{
  let root = fresh();
  root = R(root, { type: "ADD_MEMBER", member: { id: "A", name: "Asha", joinedAt: "2025-01-01" }, openingContribution: 5000 });
  root = R(root, { type: "ADD_KOPRI", name: "Second", template: "empty" });
  const now = new Date("2026-12-07T10:30:00");
  const b = makeBackup(root, now);
  ok("backup: file says what it is", b.app === "kopri-manager" && b.kind === "kopri-backup" && b.format === 1);
  ok("backup: summary counts", b.summary.kopris === 2 && b.summary.members === 1 && b.summary.entries === 1);
  ok("backup: file name has the date", backupFileName(now) === "kopri-backup-2026-12-07-1030.json");

  const back = parseBackup(backupText(root, now));
  ok("backup: reads back every Kopri", back.root.kopris.length === 2 && back.root.kopris[0].members[0].name === "Asha");
  ok("backup: same books after a round trip", contentHash(back.root) === contentHash(root));

  let threw = "";
  try { parseBackup("not json"); } catch (e) { threw = e.message; }
  ok("backup: a wrong file gives a plain message", /not a Kopri backup/.test(threw));
  threw = "";
  try { parseBackup(JSON.stringify({ hello: 1 })); } catch (e) { threw = e.message; }
  ok("backup: JSON that is not a backup is refused", /not a Kopri backup/.test(threw));
  threw = "";
  try { parseBackup(JSON.stringify({ ...b, format: 99 })); } catch (e) { threw = e.message; }
  ok("backup: a newer format asks to update the app", /newer version/.test(threw));
  ok("backup: raw saved data (older copies) is accepted", parseBackup(JSON.stringify(root)).root.kopris.length === 2);

  // Restore replaces the books, keeps this device's theme and language.
  let other = fresh();
  other = R(other, { type: "SET_SETTINGS", patch: { theme: "dark", lang: "hi" } });
  const restored = R(other, { type: "RESTORE_ROOT", root: back.root });
  ok("restore: books come from the backup", restored.kopris.length === 2 && restored.kopris[0].members[0].name === "Asha");
  ok("restore: device keeps its theme and language", restored.settings.theme === "dark" && restored.settings.lang === "hi");
  ok("restore: helper does the same", restoredRoot(other, back.root).settings.lang === "hi");
  ok("restore: a broken backup changes nothing", R(other, { type: "RESTORE_ROOT", root: { kopris: [] } }) === other);

  // Reminder: after a week, only if something changed.
  const at = "2026-11-20T10:00:00.000Z";
  ok("reminder: nothing changed → no reminder", backupReminder({ at, hash: contentHash(root) }, root, new Date("2026-12-07")) === null);
  ok("reminder: changed but recent → no reminder", backupReminder({ at, hash: "x" }, root, new Date("2026-11-24")) === null);
  const due = backupReminder({ at, hash: "x" }, root, new Date("2026-12-07T10:00:00.000Z"));
  ok("reminder: changed and a week old → remind", due && due.days === 17 && !due.never);
}

console.log(failures === 0 ? "\nALL SAFETY TESTS PASSED" : `\n${failures} SAFETY TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
