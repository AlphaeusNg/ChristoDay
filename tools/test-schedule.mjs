/**
 * Node tests for ChristoDay schedule (no browser).
 * Run: node tools/test-schedule.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const plan = JSON.parse(readFileSync(join(root, "data/segments.json"), "utf8"));
const scheduleSrc = readFileSync(join(root, "js/schedule.js"), "utf8");

const sandbox = { console, window: {} };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(scheduleSrc, sandbox);
const S = sandbox.window.ChristoSchedule;
if (!S) {
  console.error("Failed to load ChristoSchedule");
  process.exit(1);
}

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) {
    passed++;
    console.log("  OK ", msg);
  } else {
    failed++;
    console.error("  FAIL", msg);
  }
}

console.log("ChristoDay schedule tests\n");

assert(typeof S.validatePlan === "function", "schedule exports runtime plan validation");
if (typeof S.validatePlan === "function") {
  assert(S.validatePlan(plan).ok, "checked-in plan passes runtime validation");
  assert(!S.validatePlan(null).ok, "null plan is rejected");

  const withChange = (change) => {
    const candidate = JSON.parse(JSON.stringify(plan));
    change(candidate);
    return candidate;
  };
  assert(
    !S.validatePlan(withChange((p) => { p.meta.startDate = "2026-02-30"; })).ok,
    "impossible plan start date is rejected",
  );
  assert(
    !S.validatePlan(withChange((p) => { delete p.weekdayMap[3]; })).ok,
    "missing weekday mapping is rejected",
  );
  assert(
    !S.validatePlan(withChange((p) => { p.weekdayMap[2] = "missing"; })).ok,
    "mapping to an unknown book is rejected",
  );
  assert(
    !S.validatePlan(withChange((p) => { p.books.matthew.segments = []; })).ok,
    "empty segment catalog is rejected",
  );
  assert(
    !S.validatePlan(withChange((p) => { p.books.mark.segments[0] = "chapter one"; })).ok,
    "malformed passage reference is rejected",
  );
  assert(
    !S.validatePlan(withChange((p) => { p.books.jude.rotations.pop(); })).ok,
    "incomplete four-part rotation is rejected",
  );
  assert(
    !S.validatePlan(withChange((p) => { p.reflectionTemplates.luke = []; })).ok,
    "missing reflection prompts are rejected",
  );
}

// Start date is Monday
assert(S.weekdayOfYmd("2026-06-15") === 1, "2026-06-15 is Monday");

// First Monday = Jude full
{
  const r = S.resolveReading(plan, "2026-06-15");
  assert(r.kind === "reading", "start day is reading");
  assert(r.bookKey === "jude", "Monday → Jude");
  assert(r.ref === "1:1-25", "first Monday Jude full");
  assert(r.weekdayOccurrence === 1, "first Monday is weekday occurrence 1");
}

// Tuesday = Matthew first segment
{
  const r = S.resolveReading(plan, "2026-06-16");
  assert(r.bookKey === "matthew" && r.ref === "1:1-17", "first Tuesday Matt 1:1-17");
}

// Wednesday Mark
{
  const r = S.resolveReading(plan, "2026-06-17");
  assert(r.bookKey === "mark" && r.ref === "1:1-8", "first Wednesday Mark 1:1-8");
}

// Thursday Philippians
{
  const r = S.resolveReading(plan, "2026-06-18");
  assert(r.bookKey === "philippians" && r.ref === "1:1-11", "first Thursday Phil 1:1-11");
}

// Friday Luke
{
  const r = S.resolveReading(plan, "2026-06-19");
  assert(r.bookKey === "luke" && r.ref === "1:1-4", "first Friday Luke 1:1-4");
  assert(r.next.ymd === "2026-06-22" && r.next.bookLabel === "Jude", "Friday next → Monday Jude");
}

// Weekend messages (Sat ≠ “tomorrow”; both point to Monday)
{
  const r = S.resolveReading(plan, "2026-06-20");
  assert(r.kind === "weekend", "Saturday weekend");
  assert(r.weekday === "Saturday", "Saturday label");
  assert(/Monday/i.test(r.message) && !/tomorrow/i.test(r.message), "Saturday message mentions Monday, not tomorrow");
  const r2 = S.resolveReading(plan, "2026-06-21");
  assert(r2.kind === "weekend", "Sunday weekend");
  assert(r2.weekday === "Sunday", "Sunday label");
  assert(/Monday/i.test(r2.message), "Sunday message mentions Monday");
}

// Second Monday = Jude 1:1-4 (turn 2)
{
  const r = S.resolveReading(plan, "2026-06-22");
  assert(r.bookKey === "jude" && r.ref === "1:1-4", "second Monday Jude partial A");
}

// Third Monday = Jude 1:5-16
{
  const r = S.resolveReading(plan, "2026-06-29");
  assert(r.bookKey === "jude" && r.ref === "1:5-16", "third Monday Jude B");
}

// Second Tuesday = Matthew second segment
{
  const r = S.resolveReading(plan, "2026-06-23");
  assert(r.bookKey === "matthew" && r.ref === "1:18-25", "second Tuesday Matt 1:18-25");
}

// Fourth Monday %4==0 → Jude 1:17-25
{
  // Mon 15, 22, 29 Jun, 6 Jul = 4th Monday
  const r = S.resolveReading(plan, "2026-07-06");
  assert(r.bookKey === "jude" && r.ref === "1:17-25", "4th Monday Jude C");
}

// Fifth Monday cycles back to full
{
  const r = S.resolveReading(plan, "2026-07-13");
  assert(r.bookKey === "jude" && r.ref === "1:1-25", "5th Monday Jude full again");
}

// Before start
{
  const r = S.resolveReading(plan, "2026-06-01");
  assert(r.kind === "before_start", "before plan start");
  const sun = S.resolveReading(plan, "2026-06-14");
  assert(sun.kind === "before_start", "Sunday before start is before_start (not weekend)");
}

// Segment counts match data
assert(plan.books.matthew.segments.length === 59, "Matthew 59 segments");
assert(plan.books.mark.segments.length === 37, "Mark 37 segments");
assert(plan.books.luke.segments.length === 54, "Luke 54 segments");
assert(plan.books.philippians.segments.length === 7, "Philippians 7 segments");

// Philippians wraps after 7 Thursdays
{
  // 8th Thursday from 2026-06-18 = 2026-08-06
  const r = S.resolveReading(plan, "2026-08-06");
  assert(r.bookKey === "philippians" && r.ref === "1:1-11", "Philippians wraps to first segment");
}

// countWeekdayInclusive O(1) correctness vs walking
{
  assert(S.countWeekdayInclusive("2026-06-15", "2026-06-15", 1) === 1, "one Monday");
  assert(S.countWeekdayInclusive("2026-06-15", "2026-06-16", 2) === 1, "first Tuesday count");
  assert(S.countWeekdayInclusive("2026-06-15", "2026-07-06", 1) === 4, "four Mondays to Jul 6");
  assert(S.countWeekdayInclusive("2026-06-16", "2026-06-15", 1) === 0, "end before start → 0");
  const far = S.countWeekdayInclusive("2026-06-15", "2046-06-15", 5);
  assert(far > 1000, "far-future Friday count is large");
}

// Parse helpers for bible refs
const bibleSrc = readFileSync(join(root, "js/bible.js"), "utf8");
const bsandbox = { window: {}, console };
bsandbox.globalThis = bsandbox;
vm.createContext(bsandbox);
vm.runInContext(bibleSrc, bsandbox);
const B = bsandbox.window.ChristoBible;

assert(B.parseRef("1:1-17").length === 1, "simple range parse");
assert(B.parseRef("1:40-2:12").length === 2, "cross-chapter range → 2 parts");
{
  const p = B.parseRef("1:40-2:12");
  assert(p[0].chapter === 1 && p[0].verseFrom === 40, "cross start");
  assert(p[1].chapter === 2 && p[1].verseTo === 12, "cross end");
}
assert(B.parseRef("16:1-8").length === 1, "Mark ending parse");
assert(B.parseRef("bogus").length === 0, "invalid ref empty");

// All plan refs parse
{
  let bad = 0;
  for (const [k, b] of Object.entries(plan.books)) {
    const refs = b.segments || b.rotations?.map((r) => r.ref) || [];
    for (const ref of refs) {
      if (!B.parseRef(ref).length) bad++;
    }
  }
  assert(bad === 0, "all segment refs parse");
}

assert(JSON.stringify(S.weeklyIncompleteDates("2026-06-19", { "2026-06-15": { completed: true } })) ===
  JSON.stringify(["2026-06-16", "2026-06-17", "2026-06-18", "2026-06-19"]), "weekly catch-up excludes completed days");
assert(JSON.stringify(S.weeklyIncompleteDates("2026-06-21", {})) ===
  JSON.stringify(["2026-06-15", "2026-06-16", "2026-06-17", "2026-06-18", "2026-06-19"]), "Sunday catch-up uses the week just ended");
assert(S.weeklyIncompleteDates("2026-06-14", {}).length === 0, "catch-up does not invent readings before the epoch");
assert(S.weeklyIncompleteDates("invalid", {}).length === 0, "catch-up rejects malformed dates");

{
  const monThu = {
    "2026-12-07": { completed: true },
    "2026-12-08": { completed: true },
    "2026-12-09": { completed: true },
    "2026-12-10": { completed: true },
  };
  const monFri = { ...monThu, "2026-12-11": { completed: true } };
  const fridayIncomplete = { ...monThu, "2026-12-11": { completed: false } };
  const wednesdayGap = { ...monThu, "2026-12-09": { completed: false } };
  const thursdayOnly = { "2026-12-10": { completed: true } };

  assert(S.computeStreak("2026-12-11", monThu) === 4, "Friday with no entry carries over 4 weekdays");
  assert(S.computeStreak("2026-12-11", fridayIncomplete) === 4, "Incomplete Friday carries over 4 weekdays");
  assert(S.computeStreak("2026-12-14", monFri) === 5, "Incomplete Monday carries over 5 weekdays");
  assert(S.computeStreak("2026-12-11", monFri) === 5, "Completed Friday counts toward 5 weekdays");
  assert(S.computeStreak("2026-12-12", monFri) === 5, "Saturday carries over 5 weekdays from Friday");
  assert(S.computeStreak("2026-12-13", monFri) === 5, "Sunday carries over 5 weekdays from Friday");
  assert(S.computeStreak("2026-12-11", wednesdayGap) === 1, "Friday streak stops at the Wednesday gap");
  assert(S.computeStreak("2026-12-12", thursdayOnly) === 0, "Saturday after an incomplete Friday has a 0 streak");
  assert(S.computeStreak("2026-12-11", monThu, "2026-12-11") === 0, "Streak carryover respects the plan start date");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
