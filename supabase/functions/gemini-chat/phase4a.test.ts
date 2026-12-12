// Phase 4A regression tests (2026-12-12): River Guard false-positive fix,
// suffix normalisation, list-walk recall. Fixtures: the actual live v38 L4
// reply (hidden_files/phase3d-live-l4/l4-response.json) and the actual
// wrong live v37 L4 reply (hidden_files/phase3c-live-l124/l4-response.json),
// embedded verbatim.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRiverClaims, extractRiverMentions } from "./research-evidence.ts";

const V38_REPLY = "**ইলিশ (Tenualosa ilisha) কোথায় থাকে, কখন প্রজনন করে এবং কোন নদী দিয়ে মাইগ্রেট করে তা সংক্ষেপে**  \n\n| বিষয় | তথ্য (সোর্স) |\n|-------|--------------|\n| **বসবাসের প্রধান এলাকা** | ইলিশ সমুদ্র (বেঙ্গল উপসাগর) থেকে নদীর মিঠা পানিতে প্রবেশ করে। বাংলাদেশের প্রধান রুটে **মেঘনা, পদ্মা এবং যমুনা** নদী অন্তর্ভুক্ত। এই নদীগুলোই ইলিশের প্রজনন‑মহাসাগরের (spawning grounds) দিকে প্রবেশের প্রধান পথ।【2】 |\n| **প্রজনন (স্পawning) মৌসুম** | ইলিশের শীর্ষ প্রজনন সময় **অক্টোবর থেকে ফেব্রুয়ারি** পর্যন্ত। এই সময়ে মাছগুলো নদীর চ্যানেলে অভিবাসন করে, ডিম পাড়ে এবং ফ্রাই‑লিংক (yolk‑sac larvae) মিঠা পানিতে বিকশিত হয়।【2】 |\n| **মাইগ্রেশন পথ** | প্রজনন মৌসুমে ইলিশ **মেঘনা, পদ্মা ও যমুনা** নদীর মাধ্যমে অভ্যন্তরে উঠে আসে। এছাড়া কিছু সেকেন্ডারি রুটও ব্যবহার করে, যেমন **পশুর, মধুমতি, গোরাই** ইত্যাদি ছোট নদী ও খাল। এই রুটগুলোকে “সেকেন্ডারি কোস্টাল রুট” বলা হয়।【2】 |\n| **ফেনী নদীতে বড় ইলিশের উপস্থিতি** | ফেনী নদী মেঘনা নদীর সঙ্গে সংযোগের কারণে ইলিশের মাইগ্রেশন রুটের অংশ। সাম্প্রতিক সময়ে সমুদ্রের মাছ ধরা নিষেধাজ্ঞা (৬৫ দিন) ও পূর্ণিমার পরে ইলিশের বিচরণ বৃদ্ধি পেয়েছে, ফলে ফেনী নদীতেও বড় ইলিশ পাওয়া যাচ্ছে।【1】 |\n\n### সংক্ষিপ্ত ব্যাখ্যা (সাধারণ ব্যাখ্যা)\nইলিশ একটি ট্রান্সবাউন্ডারী (সীমান্ত‑অতিক্রমী) মাছ, যা গরম‑মৌসুমে সমুদ্র থেকে উঠে আসা শস্য‑মুক্ত নদীর জলাশয়ে প্রজনন করে। প্রজনন শেষ হলে, প্রাপ্ত ফ্রাই‑লিংক আবার সমুদ্রে ফিরে যায় এবং পরের বছরের জন্য আবার নদীর দিকে যাত্রা করে। বাংলাদেশের প্রধান নদীগুলো (মেঘনা‑পদ্মা‑যমুনা) এই চক্রের মূল “মাইগ্রেশন হাইওয়ে” হিসেবে কাজ করে।  \n\n*উল্লেখ্য:* উপরের তথ্যগুলো সরাসরি উল্লিখিত সূত্র থেকে নেওয়া হয়েছে; অতিরিক্ত বিশদ বা স্থানীয় বৈচিত্র্য সম্পর্কে আরও তথ্যের জন্য সংশ্লিষ্ট গবেষণা পত্র বা মৎস্য বিজ্ঞান ইনস্টিটিউটের রিপোর্ট পর্যালোচনা করা যেতে পারে।\n\nযাচাইয়ের সীমা: Rayyan যোগ্য উৎসের ডোমেইন, প্রাসঙ্গিকতা ও (কিছু ক্ষেত্রে) পূর্ণ পৃষ্ঠার প্রাসঙ্গিক অংশ পরীক্ষা করেছে; তবু প্রতিটি দাবির সত্যতা স্বয়ংক্রিয়ভাবে প্রমাণিত হয়নি। এই উত্তরের সব দাবি UNVERIFIED হিসেবে বিবেচনা করুন, যদি না মূল উৎসে সরাসরি সমর্থন দেখা যায়।\n\nসতর্কতা: এই উত্তরে নদী সম্পর্কে নিচের দাবিগুলো যাচাই করা হয়নি:\n- ‘কোন’ নদীর উল্লেখ কোনো প্রদত্ত উৎসে পাওয়া যায়নি — এই দাবিটি যাচাই করা হয়নি।\n- ‘মাছগুলো’ নদীর উল্লেখ কোনো প্রদত্ত উৎসে পাওয়া যায়নি — এই দাবিটি যাচাই করা হয়নি।\nযাচাই না করে এগুলো সত্য হিসেবে গ্রহণ করবেন না।\n\nতথ্যসূত্র:\n1. ইলিশ: যেসব কারণে ফেনী নদীতে বড় বড় মাছ ধরা পড়ছে - কম ডেটা ব্যবহার করতে শুধু টেক্সট পড়ুনs: BBC News বাংলা (Tier A (যাচাইকৃত প্রাতিষ্ঠানিক) · মাধ্যমিক উৎস · তারিখ অজানা)\nhttps://www.bbc.com/bengali/articles/cj5dymr5r7jo.lite\n2. Transcriptomic profiling to unravel the underlying causes of early gonadal development of hilsa (Tenualosa ilisha) in Bangladesh | Scientific Reports (Tier A (যাচাইকৃত প্রাতিষ্ঠানিক) · প্রাথমিক উৎস · তারিখ অজানা)\nhttps://www.nature.com/articles/s41598-025-87600-9\n3. Transportation of fertilized eggs and yolk-sac larvae of hilsa shad, Tenualosa ilisha (Hamilton, 1822) in different transportation systems - ScienceDirect (Tier A (যাচাইকৃত প্রাতিষ্ঠানিক) · প্রাথমিক উৎস · তারিখ অজানা)\nhttps://www.sciencedirect.com/science/article/abs/pii/S0044848620328374";

const V37_REPLY = "ইলিশ (Tenualosa ilisha) বাংলাদেশের প্রধান সামুদ্রিক মাছগুলির মধ্যে একটি, যার জীবনচক্রে সামুদ্রিক ও মিঠা পানির উভয় পরিবেশই জড়িত। নিচে ইলিশের বাসস্থান, প্রজনন সময় ও মাইগ্রেশন পথের সংক্ষেপ দেওয়া হল।\n\n## ১. ইলিশের বাসস্থান\n- **সামুদ্রিক অংশ**: ইলিশ মূলত বঙ্গোপসাগরে বসবাস করে। ২০ মে থেকে ২৩ জুলাই পর্যন্ত সাগরে মাছ ধরার নিষেধাজ্ঞা থাকায়, এই সময়ে ইলিশ সমুদ্রের উপকূলীয় ও উপকূলীয় জলে বেশি দেখা যায়।  \n- **মিঠা পানির অংশ**: প্রজনন ও প্রাথমিক বিকাশের জন্য ইলিশ নদীতে প্রবেশ করে। বাংলাদেশে ইলিশ প্রধানত **মেঘনা, সাপদা, চন্দ্রনদী, শ্রীনদী, সাগরদিয়া, এবং ফেনী নদী** ইত্যাদি বড় বড় নদীতে পাওয়া যায়। ফেনী নদীতে সাম্প্রতিক সময়ে বড় বড় ইলিশ ধরা পড়ছে, যা সামুদ্রিক মাছ ধরার বন্ধের ফলে ইলিশের সংখ্যা বাড়ার কারণে হয়েছে।¹\n\n## ২. প্রজনন সময়\n- **প্রজনন মৌসুম**: ইলিশের প্রজনন মৌসুম মূলত **মার্চ থেকে জুন** পর্যন্ত হয়। এই সময়ে ইলিশ উপকূলীয় ও মিঠা পানির মধ্যে মাইগ্রেট করে গর্ভধারণ ও লার্ভা মুক্তি দেয়।  \n- **সামুদ্রিক নিষেধাজ্ঞা**: ২০ মে থেকে ২৩ জুলাই পর্যন্ত সমুদ্র মাছ ধরার নিষেধাজ্ঞা ইলিশের প্রজনন মৌসুমের সাথে মিলে যায়, যা প্রজননকে সুরক্ষিত রাখে।  \n\n## ৩. মাইগ্রেশন পথ\n- ইলিশ **অ্যানাড্রোমাস** (anadromous) মাছ, অর্থাৎ জন্ম থেকে বড় হয়ে সমুদ্র থেকে মিঠা পানিতে প্রবেশ করে প্রজনন করে, পরে আবার সমুদ্রে ফিরে যায়।  \n- বাংলাদেশে ইলিশ প্রধানত **মেঘনা ও চন্দ্রনদীর সংযোগস্থল** থেকে ফেনী নদীতে মাইগ্রেট করে। মেঘনা নদীর সাথে ফেনী নদীর যোগসূত্র থাকায় ফেনী নদী ইলিশের একটি গুরুত্বপূর্ণ রুট।  \n- গবেষণায় দেখা গেছে, ইলিশ গ্রীষ্মকালে উপকূলীয় জলের কাছাকাছি থেকে মিঠা পানিতে আসে, এবং শীতকালে আবার সমুদ্রের দিকে ফিরে যায়।  \n\n### সূত্র\n১. BBC News বাংলা: “ইলিশ: যেসব কারণে ফেনী নদীতে বড় বড় মাছ ধরা পড়ছে” – https://www.bbc.com/bengali/articles/cj5dymr5r7jo.lite  \n২. (অতিরিক্ত তথ্যের জন্য) ScienceDirect প্রবন্ধ “Migration and spawning strategies of hilsa shad” – https://www.sciencedirect.com/science/article/pii/S0165783625003650 (এই প্রবন্ধে আয়েয়ারওয়াদি নদীর মাইগ্রেশন প্যাটার্ন আলোচনা করা হয়েছে, তবে মূল ধারণা বাংলাদেশেও প্রযোজ্য।)\n\n> **দ্রষ্টব্য**: উপরের তথ্যগুলো প্রধানত সাম্প্রতিক গবেষণা ও সরকারি নীতির উপর ভিত্তি করে। নির্দিষ্ট নদীর মাইগ্রেশন পথ বা প্রজনন সময়ের বিস্তারিত তথ্যের জন্য স্থানীয় মৎস্য বিভাগ বা গবেষণা প্রতিষ্ঠানের সাম্প্রতিক প্রতিবেদন দেখতে সুপারিশ করা হচ্ছে।\n\nযাচাইয়ের সীমা: Rayyan যোগ্য উৎসের ডোমেইন, প্রাসঙ্গিকতা ও (কিছু ক্ষেত্রে) পূর্ণ পৃষ্ঠার প্রাসঙ্গিক অংশ পরীক্ষা করেছে; তবু প্রতিটি দাবির সত্যতা স্বয়ংক্রিয়ভাবে প্রমাণিত হয়নি। এই উত্তরের সব দাবি UNVERIFIED হিসেবে বিবেচনা করুন, যদি না মূল উৎসে সরাসরি সমর্থন দেখা যায়।\n\nসতর্কতা: এই উত্তরে নদী সম্পর্কে নিচের দাবিগুলো যাচাই করা হয়নি:\n- ‘আয়েয়ারওয়াদি’ নদীর উল্লেখ কোনো প্রদত্ত উৎসে পাওয়া যায়নি — এই দাবিটি যাচাই করা হয়নি।\n- ‘নির্দিষ্ট’ নদীর উল্লেখ কোনো প্রদত্ত উৎসে পাওয়া যায়নি — এই দাবিটি যাচাই করা হয়নি।\nযাচাই না করে এগুলো সত্য হিসেবে গ্রহণ করবেন না।";

const V38_SOURCES = [
  { url: "https://www.bbc.com/bengali/articles/cj5dymr5r7jo.lite", title: "ইলিশ: ফেনী নদী", content: "ফেনী নদী ও মেঘনা নদীতে বড় ইলিশ ধরা পড়ছে।" },
  { url: "https://www.nature.com/articles/s41598-025-87600-9", title: "hilsa gonadal development", content: "Hilsa migrates through the Meghna, Padma and Jamuna rivers." },
  { url: "https://www.sciencedirect.com/science/article/abs/pii/S0044848620328374", title: "hilsa shad larvae", content: "Tenualosa ilisha larvae transport study." },
];

test("Phase4A river: live v38 reply extracts exactly the real rivers, no FP", () => {
  const names = extractRiverMentions(V38_REPLY).sort();
  assert.deepEqual(names, ["গোরাই", "যমুনা", "পদ্মা", "পশুর", "ফেনী", "মধুমতি", "মেঘনা"].sort());
});

test("Phase4A river: live v38 reply flags no false positives", () => {
  const { flags } = checkRiverClaims(V38_REPLY, V38_SOURCES);
  const flagged = flags.map((f) => f.river);
  assert.ok(!flagged.includes("কোন"), "কোন must not flag");
  assert.ok(!flagged.includes("মাছগুলো"), "মাছগুলো must not flag");
  assert.ok(!flagged.includes("আবার"), "আবার must not flag");
});

test("Phase4A river: interrogative/adverb before নদী is not a name", () => {
  assert.deepEqual(extractRiverMentions("কোন নদী দিয়ে মাইগ্রেট করে"), []);
  assert.deepEqual(extractRiverMentions("আবার নদীর দিকে যাত্রা করে"), []);
  assert.deepEqual(extractRiverMentions("কোথায় নদী আছে"), []);
});

test("Phase4A river: suffix normalisation (মাছগুলো -> মাছ)", () => {
  assert.deepEqual(extractRiverMentions("মাছগুলো নদীর চ্যানেলে অভিবাসন করে"), []);
  assert.deepEqual(extractRiverMentions("তাদের নদীতে পাওয়া যায়"), []);
  assert.deepEqual(extractRiverMentions("সবগুলো নদীতে ইলিশ আসে"), []);
});

test("Phase4A river: list-walk recall past ইত্যাদি + adjective", () => {
  const names = extractRiverMentions("পশুর, মধুমতি, গোরাই ইত্যাদি ছোট নদী ও খাল").sort();
  assert.deepEqual(names, ["গোরাই", "পশুর", "মধুমতি"].sort());
  const names2 = extractRiverMentions("মেঘনা, সাপদা, ফেনী ইত্যাদি বড় নদীতে পাওয়া যায়").sort();
  assert.deepEqual(names2, ["ফেনী", "মেঘনা", "সাপদা"].sort());
});

test("Phase4A river: v37 wrong reply still flags dubious rivers", () => {
  const { flags } = checkRiverClaims(V37_REPLY, V38_SOURCES);
  const flagged = flags.map((f) => f.river);
  for (const dubious of ["সাপদা", "চন্দ্রনদী", "শ্রীনদী", "সাগরদিয়া"]) {
    assert.ok(flagged.includes(dubious), dubious + " must still flag");
  }
  assert.ok(!flagged.includes("মেঘনা"), "মেঘনা supported");
  assert.ok(!flagged.includes("ফেনী"), "ফেনী supported");
});

test("Phase4A river: real names preserved (stopword expansion safety)", () => {
  const names = extractRiverMentions("মেঘনা, পদ্মা ও যমুনা নদী দিয়ে; কর্ণফুলী নদী ও হালদা নদী").sort();
  assert.deepEqual(names, ["কর্ণফুলী", "যমুনা", "পদ্মা", "মেঘনা", "হালদা"].sort());
  assert.deepEqual(extractRiverMentions("the Meghna River and Padma River"), ["Meghna", "Padma"]);
});
