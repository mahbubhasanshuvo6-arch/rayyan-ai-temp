// Phase 3D regression tests (2026-12-12): model downgrade observability,
// fail-closed hard/research answers (option 1), river + month claim guards.
// Fixture: the actual wrong L4 reply from live v37 evidence
// (hidden_files/phase3c-live-l124/l4-response.json), embedded verbatim.
// Source excerpts below are representative fixtures (titles/URLs real from
// that evidence; excerpt text constructed to carry the support each source
// is known for — BBC: Feni/Meghna, ScienceDirect: Ayeyarwady, PMC: peak
// breeding October-November).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildModelObservability,
  checkMonthClaims,
  checkRiverClaims,
  decideHardModelRetry,
  extractMonthMentions,
  extractRiverMentions,
  parseRetryAfterSeconds,
  planFollowupGroqModels,
  planInitialModels,
} from "./research-evidence.ts";

const L4_REPLY = "ইলিশ (Tenualosa ilisha) বাংলাদেশের প্রধান সামুদ্রিক মাছগুলির মধ্যে একটি, যার জীবনচক্রে সামুদ্রিক ও মিঠা পানির উভয় পরিবেশই জড়িত। নিচে ইলিশের বাসস্থান, প্রজনন সময় ও মাইগ্রেশন পথের সংক্ষেপ দেওয়া হল।\n\n## ১. ইলিশের বাসস্থান\n- **সামুদ্রিক অংশ**: ইলিশ মূলত বঙ্গোপসাগরে বসবাস করে। ২০ মে থেকে ২৩ জুলাই পর্যন্ত সাগরে মাছ ধরার নিষেধাজ্ঞা থাকায়, এই সময়ে ইলিশ সমুদ্রের উপকূলীয় ও উপকূলীয় জলে বেশি দেখা যায়।  \n- **মিঠা পানির অংশ**: প্রজনন ও প্রাথমিক বিকাশের জন্য ইলিশ নদীতে প্রবেশ করে। বাংলাদেশে ইলিশ প্রধানত **মেঘনা, সাপদা, চন্দ্রনদী, শ্রীনদী, সাগরদিয়া, এবং ফেনী নদী** ইত্যাদি বড় বড় নদীতে পাওয়া যায়। ফেনী নদীতে সাম্প্রতিক সময়ে বড় বড় ইলিশ ধরা পড়ছে, যা সামুদ্রিক মাছ ধরার বন্ধের ফলে ইলিশের সংখ্যা বাড়ার কারণে হয়েছে।¹\n\n## ২. প্রজনন সময়\n- **প্রজনন মৌসুম**: ইলিশের প্রজনন মৌসুম মূলত **মার্চ থেকে জুন** পর্যন্ত হয়। এই সময়ে ইলিশ উপকূলীয় ও মিঠা পানির মধ্যে মাইগ্রেট করে গর্ভধারণ ও লার্ভা মুক্তি দেয়।  \n- **সামুদ্রিক নিষেধাজ্ঞা**: ২০ মে থেকে ২৩ জুলাই পর্যন্ত সমুদ্র মাছ ধরার নিষেধাজ্ঞা ইলিশের প্রজনন মৌসুমের সাথে মিলে যায়, যা প্রজননকে সুরক্ষিত রাখে।  \n\n## ৩. মাইগ্রেশন পথ\n- ইলিশ **অ্যানাড্রোমাস** (anadromous) মাছ, অর্থাৎ জন্ম থেকে বড় হয়ে সমুদ্র থেকে মিঠা পানিতে প্রবেশ করে প্রজনন করে, পরে আবার সমুদ্রে ফিরে যায়।  \n- বাংলাদেশে ইলিশ প্রধানত **মেঘনা ও চন্দ্রনদীর সংযোগস্থল** থেকে ফেনী নদীতে মাইগ্রেট করে। মেঘনা নদীর সাথে ফেনী নদীর যোগসূত্র থাকায় ফেনী নদী ইলিশের একটি গুরুত্বপূর্ণ রুট।  \n- গবেষণায় দেখা গেছে, ইলিশ গ্রীষ্মকালে উপকূলীয় জলের কাছাকাছি থেকে মিঠা পানিতে আসে, এবং শীতকালে আবার সমুদ্রের দিকে ফিরে যায়।  \n\n### সূত্র\n১. BBC News বাংলা: “ইলিশ: যেসব কারণে ফেনী নদীতে বড় বড় মাছ ধরা পড়ছে” – https://www.bbc.com/bengali/articles/cj5dymr5r7jo.lite  \n২. (অতিরিক্ত তথ্যের জন্য) ScienceDirect প্রবন্ধ “Migration and spawning strategies of hilsa shad” – https://www.sciencedirect.com/science/article/pii/S0165783625003650 (এই প্রবন্ধে আয়েয়ারওয়াদি নদীর মাইগ্রেশন প্যাটার্ন আলোচনা করা হয়েছে, তবে মূল ধারণা বাংলাদেশেও প্রযোজ্য।)\n\n> **দ্রষ্টব্য**: উপরের তথ্যগুলো প্রধানত সাম্প্রতিক গবেষণা ও সরকারি নীতির উপর ভিত্তি করে। নির্দিষ্ট নদীর মাইগ্রেশন পথ বা প্রজনন সময়ের বিস্তারিত তথ্যের জন্য স্থানীয় মৎস্য বিভাগ বা গবেষণা প্রতিষ্ঠানের সাম্প্রতিক প্রতিবেদন দেখতে সুপারিশ করা হচ্ছে।\n\nযাচাইয়ের সীমা: Rayyan যোগ্য উৎসের ডোমেইন, প্রাসঙ্গিকতা ও (কিছু ক্ষেত্রে) পূর্ণ পৃষ্ঠার প্রাসঙ্গিক অংশ পরীক্ষা করেছে; তবু প্রতিটি দাবির সত্যতা স্বয়ংক্রিয়ভাবে প্রমাণিত হয়নি। এই উত্তরের সব দাবি UNVERIFIED হিসেবে বিবেচনা করুন, যদি না মূল উৎসে সরাসরি সমর্থন দেখা যায়।\n\nসতর্কতা: এই উত্তরে নদী সম্পর্কে নিচের দাবিগুলো যাচাই করা হয়নি:\n- ‘আয়েয়ারওয়াদি’ নদীর উল্লেখ কোনো প্রদত্ত উৎসে পাওয়া যায়নি — এই দাবিটি যাচাই করা হয়নি।\n- ‘নির্দিষ্ট’ নদীর উল্লেখ কোনো প্রদত্ত উৎসে পাওয়া যায়নি — এই দাবিটি যাচাই করা হয়নি।\nযাচাই না করে এগুলো সত্য হিসেবে গ্রহণ করবেন না।";

const L4_SOURCES = [
  {
    url: "https://www.bbc.com/bengali/articles/cj5dymr5r7jo.lite",
    title: "ইলিশ: যেসব কারণে ফেনী নদীতে বড় বড় মাছ ধরা পড়ছে",
    content: "ফেনী নদী ও মেঘনা নদীতে বড় ইলিশ ধরা পড়ছে বলে জেলেরা জানিয়েছেন।",
  },
  {
    url: "https://www.sciencedirect.com/science/article/pii/S0165783625003650",
    title: "Migration and spawning strategies of hilsa shad in the Ayeyarwady River",
    content: "Hilsa migration and spawning in the Ayeyarwady River system.",
  },
  {
    url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC10481282",
    title: "Estimating peak breeding season, size at first maturity of hilsa",
    content: "The peak breeding season was October to November in the Meghna estuary.",
  },
  {
    url: "https://link.springer.com/article/10.1007/s11084-025-09702-8",
    title: "A review on reproductive biology and breeding of Indian shad",
    content: "Reproductive biology and breeding of Tenualosa ilisha reviewed.",
  },
];

// ---------- C: river guard ----------
test("Phase3D river: L4 fixture list + joined forms extracted, নির্দিষ্ট not a river", () => {
  const rivers = extractRiverMentions(L4_REPLY);
  for (const expected of ["মেঘনা", "সাপদা", "চন্দ্রনদী", "শ্রীনদী", "সাগরদিয়া", "ফেনী", "আয়েয়ারওয়াদি"]) {
    assert.ok(rivers.includes(expected), `missing ${expected} in ${JSON.stringify(rivers)}`);
  }
  assert.ok(!rivers.includes("নির্দিষ্ট"));
  assert.ok(!rivers.includes("ইলিশ"));
});

test("Phase3D river: L4 fixture dubious names flagged, supported names not", () => {
  const flagged = checkRiverClaims(L4_REPLY, L4_SOURCES).flags.map((f) => f.river).sort();
  assert.deepEqual(flagged, ["চন্দ্রনদী", "শ্রীনদী", "সাগরদিয়া", "সাপদা"].sort());
});

test("Phase3D river: comma list every item checked", () => {
  const reply = "ইলিশ মেঘনা, পদ্মা, কাবুল এবং ফেনী নদীতে পাওয়া যায়।";
  assert.deepEqual(
    checkRiverClaims(reply, L4_SOURCES).flags.map((f) => f.river).sort(),
    ["কাবুল", "পদ্মা"].sort(),
  );
});

test("Phase3D river: joined form and confluence construction", () => {
  assert.ok(extractRiverMentions("মাছ চন্দ্রনদীতে যায়।").includes("চন্দ্রনদী"));
  const conf = extractRiverMentions("মেঘনা ও চন্দ্রনদীর সংযোগস্থল থেকে মাইগ্রেট করে।");
  assert.ok(conf.includes("মেঘনা") && conf.includes("চন্দ্রনদী"));
  const confEn = extractRiverMentions("at the confluence of Meghna and Padma");
  assert.ok(confEn.includes("Meghna") && confEn.includes("Padma"));
});

test("Phase3D river: correct transliteration supported by English source not flagged", () => {
  const ok = checkRiverClaims("আয়েয়ারওয়াদি নদীতে ইলিশের মাইগ্রেশন দেখা গেছে।", L4_SOURCES);
  assert.deepEqual(ok.flags, []);
  const okEn = checkRiverClaims("Hilsa migrates through the Ayeyarwady River.", [
    { url: "https://example.gov.bd/x", title: "আয়েয়ারওয়াদি নদী", content: "আয়েয়ারওয়াদি" },
  ]);
  assert.deepEqual(okEn.flags, []);
});

test("Phase3D river: English comma list, tributary and adjective not rivers", () => {
  const rivers = extractRiverMentions("Hilsa uses the Meghna, Padma and Kabul rivers.");
  assert.ok(rivers.includes("Meghna") && rivers.includes("Padma") && rivers.includes("Kabul"));
  assert.deepEqual(extractRiverMentions("এই উপনদী দিয়ে মাছ যায়।"), []);
  assert.deepEqual(extractRiverMentions("নির্দিষ্ট নদীর মাইগ্রেশন পথ জানা দরকার।"), []);
});

// ---------- C: month/season guard ----------
test("Phase3D month: L4 fixture wrong season flagged", () => {
  const flagged = checkMonthClaims(L4_REPLY, L4_SOURCES).flags.map((f) => f.month);
  assert.ok(flagged.includes("মার্চ"), JSON.stringify(flagged));
  assert.ok(flagged.includes("জুন"), JSON.stringify(flagged));
});

test("Phase3D month: supported months not flagged (Bangla + English)", () => {
  assert.deepEqual(
    checkMonthClaims("প্রজননের peak অক্টোবর থেকে নভেম্বর পর্যন্ত।", L4_SOURCES).flags,
    [],
  );
  assert.deepEqual(
    checkMonthClaims("Peak breeding is October to November.", L4_SOURCES).flags,
    [],
  );
});

test("Phase3D month: unsupported date range flagged, supported range not", () => {
  const flagged = checkMonthClaims("নিষেধাজ্ঞা ২০ মে থেকে ২৩ জুলাই পর্যন্ত।", L4_SOURCES)
    .flags.map((f) => f.month);
  assert.ok(flagged.includes("মে") && flagged.includes("জুলাই"));
  const supported = checkMonthClaims("নিষেধাজ্ঞা অক্টোবর থেকে নভেম্বর পর্যন্ত।", L4_SOURCES);
  assert.deepEqual(supported.flags, []);
});

test("Phase3D month: non-month words do not match (মেয়ে, may verb, doctor)", () => {
  assert.deepEqual(extractMonthMentions("মেয়েটি স্কুলে যায়।"), []);
  assert.deepEqual(extractMonthMentions("It may rain today."), []);
  const flags = checkMonthClaims("The doctor said October is peak.", [
    { url: "https://example.com/a", title: "doctor visit", content: "the doctor will see you" },
  ]).flags.map((f) => f.month);
  assert.deepEqual(flags, ["October"]);
});

// ---------- A+B: retry decision ----------
test("Phase3D retry: transient 429/503 with valid Retry-After retries once", () => {
  assert.deepEqual(
    decideHardModelRetry({ status: 429, message: "try again in 6.6s", elapsedMs: 5000, alreadyRetried: false }),
    { retry: true, waitSeconds: 7, reason: "transient_with_retry_after" },
  );
  assert.equal(
    decideHardModelRetry({ status: 503, message: "overloaded, try again in 3s", elapsedMs: 5000, alreadyRetried: false }).retry,
    true,
  );
});

test("Phase3D retry: long/absent Retry-After, non-transient, deadline, second retry all refuse", () => {
  assert.equal(decideHardModelRetry({ status: 429, message: "try again in 4m16s", elapsedMs: 0, alreadyRetried: false }).retry, false);
  assert.equal(decideHardModelRetry({ status: 503, message: "overloaded", elapsedMs: 0, alreadyRetried: false }).retry, false);
  assert.equal(decideHardModelRetry({ status: 400, message: "try again in 3s", elapsedMs: 0, alreadyRetried: false }).retry, false);
  assert.equal(decideHardModelRetry({ status: 429, message: "try again in 10s", elapsedMs: 60_000, alreadyRetried: false }).reason, "deadline_budget");
  assert.equal(decideHardModelRetry({ status: 429, message: "try again in 3s", elapsedMs: 0, alreadyRetried: true }).retry, false);
  assert.equal(parseRetryAfterSeconds("try again in 16s"), 0);
  assert.equal(parseRetryAfterSeconds("no hint"), 0);
});

// ---------- A+B: model plans (no small-model research answer) ----------
const HARD = "openai/gpt-oss-120b";
const FAST = "openai/gpt-oss-20b";

test("Phase3D plan: hard/research initial + followup are hard-model only", () => {
  assert.deepEqual(
    planInitialModels({ route: "hard", hardOrResearch: true, hardModel: HARD, fastModel: FAST }),
    [HARD],
  );
  assert.deepEqual(
    planFollowupGroqModels({ hardOrResearch: true, hardModel: HARD, initialModel: FAST, fastModel: FAST }),
    [HARD],
  );
});

test("Phase3D plan: simple non-research fallback unchanged", () => {
  assert.deepEqual(
    planInitialModels({ route: "simple", hardOrResearch: false, hardModel: HARD, fastModel: FAST }),
    [FAST, HARD],
  );
  assert.deepEqual(
    planFollowupGroqModels({ hardOrResearch: false, hardModel: HARD, initialModel: FAST, fastModel: FAST }),
    [FAST, HARD],
  );
});

// Simulated provider paths using the same plan + retry decision the
// handler wires (index.ts): records every model actually called.
type FakeOutcome = { ok: true } | { ok: false; status: number; message: string };
function simulateHardPath(outcomes: FakeOutcome[]): { calls: string[]; outcome: string } {
  const calls: string[] = [];
  let retried = false;
  let elapsedMs = 0;
  for (const model of planInitialModels({ route: "hard", hardOrResearch: true, hardModel: HARD, fastModel: FAST })) {
    for (;;) {
      calls.push(model);
      const next = outcomes.shift();
      if (!next) return { calls, outcome: "error" };
      if (next.ok) return { calls, outcome: "answered" };
      const decision = decideHardModelRetry({
        status: next.status, message: next.message, elapsedMs, alreadyRetried: retried,
      });
      if (!decision.retry) return { calls, outcome: "sources-only" };
      retried = true;
      elapsedMs += decision.waitSeconds * 1000;
    }
  }
  return { calls, outcome: "sources-only" };
}

test("Phase3D path: 120b success, no downgrade", () => {
  const r = simulateHardPath([{ ok: true }]);
  assert.deepEqual(r.calls, [HARD]);
  assert.equal(r.outcome, "answered");
});

test("Phase3D path: transient failure then retry success, still only 120b", () => {
  const r = simulateHardPath([
    { ok: false, status: 429, message: "rate limit, try again in 5s" },
    { ok: true },
  ]);
  assert.deepEqual(r.calls, [HARD, HARD]);
  assert.equal(r.outcome, "answered");
  assert.ok(!r.calls.includes(FAST));
});

test("Phase3D path: retry failure fails closed sources-only, never 20b", () => {
  const r = simulateHardPath([
    { ok: false, status: 429, message: "rate limit, try again in 5s" },
    { ok: false, status: 503, message: "overloaded, try again in 5s" },
  ]);
  assert.deepEqual(r.calls, [HARD, HARD]);
  assert.equal(r.outcome, "sources-only");
  assert.ok(!r.calls.includes(FAST));
});

test("Phase3D path: long Retry-After means no retry, sources-only", () => {
  const r = simulateHardPath([
    { ok: false, status: 429, message: "rate limit, try again in 4m16s" },
  ]);
  assert.deepEqual(r.calls, [HARD]);
  assert.equal(r.outcome, "sources-only");
});

// ---------- A: observability fields ----------
test("Phase3D observability: success, stage-separated failures, redaction", () => {
  assert.deepEqual(
    buildModelObservability({
      route: "hard", initialModel: HARD, followupModel: HARD,
      initialFailure: null, followupFailure: null, downgraded: false,
    }),
    { route: "hard", initial_model: HARD, followup_model: HARD, fallback_reason: null, downgraded: false },
  );
  const both = buildModelObservability({
    route: "hard", initialModel: HARD, followupModel: HARD,
    initialFailure: { stage: "initial", status: 429, message: "rate limit gsk_abcdefgh12345678" },
    followupFailure: { stage: "followup", status: 503, message: "overloaded Bearer abc.def" },
    downgraded: false,
  });
  assert.match(both.fallback_reason ?? "", /^initial: status 429/);
  assert.match(both.fallback_reason ?? "", /followup: status 503/);
  assert.ok(!(both.fallback_reason ?? "").includes("gsk_"));
  assert.ok(!(both.fallback_reason ?? "").includes("abc.def"));
  assert.equal(both.downgraded, false);
});
