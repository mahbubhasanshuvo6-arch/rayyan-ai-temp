// Phase 2 factuality-guard regression tests (2026-12-11).
// Guards the plain-answer paths (streaming + non-streaming): an institution
// cited as a source or a scientific name stated with no provided source
// behind it must be flagged as UNVERIFIED, with a disclosure warning.
//
// Incident under test: "বাংলাদেশের জাতীয় মাছ কী?" -> মাহি + fabricated
// "Bangladesh Fish and Deer Research Institute (BDMA)", "কৃষি মন্ত্রণালয়",
// "কালের কণ্ঠ"/"দৈনিক আজ" as sources, no URL or proof. Correct: ইলিশ.
import test from "node:test";
import assert from "node:assert/strict";
import {
  checkPlainAnswerFactuality,
  extractInstitutionClaims,
  extractScientificNames,
  sourceSupportsName,
} from "./research-evidence.ts";
import type { EvidenceSource } from "./research-evidence.ts";

const BFRI_SOURCE: EvidenceSource = {
  url: "https://bfri.gov.bd/",
  title: "Bangladesh Fisheries Research Institute",
  content:
    "Bangladesh Fisheries Research Institute (BFRI) says hilsa (Tenualosa ilisha) is the national fish of Bangladesh.",
};

const FISHERIES_MINISTRY_SOURCE: EvidenceSource = {
  url: "https://mofl.gov.bd/",
  title: "মৎস্য ও প্রাণিসম্পদ মন্ত্রণালয়",
  content: "মৎস্য ও প্রাণিসম্পদ মন্ত্রণালয় জানিয়েছে, ইলিশ বাংলাদেশের জাতীয় মাছ।",
};

const INCIDENT_REPLY =
  "বাংলাদেশের জাতীয় মাছ মাহি। এর বৈজ্ঞানিক নাম Tor putitora। " +
  "বাংলাদেশ কৃষি মন্ত্রণালয় মাহিকে জাতীয় মাছ বলেছে। " +
  "Bangladesh Fish and Deer Research Institute (BDMA) এ তথ্য নিশ্চিত করেছে। " +
  "কালের কণ্ঠ ও দৈনিক আজও একই তথ্য দিয়েছে।";

// ---------- Institution-claim extraction ----------

test("Bangla: 'কৃষি মন্ত্রণালয় বলেছে' extracts the ministry, not the object", () => {
  const claims = extractInstitutionClaims("বাংলাদেশ কৃষি মন্ত্রণালয় মাহিকে জাতীয় মাছ বলেছে।");
  assert.equal(claims.length, 1);
  assert.equal(claims[0].institution, "বাংলাদেশ কৃষি মন্ত্রণালয়");
  assert.equal(claims[0].verb, "বলেছে");
});

test("Bangla: fabricated 'BDMA' institute is extracted with its full name", () => {
  const claims = extractInstitutionClaims(
    "Bangladesh Fish and Deer Research Institute (BDMA) এ তথ্য নিশ্চিত করেছে।",
  );
  assert.equal(claims.length, 1);
  assert.equal(claims[0].institution, "Bangladesh Fish and Deer Research Institute (BDMA)");
  assert.equal(claims[0].verb, "নিশ্চিত করেছে");
});

test("Bangla: 'কালের কণ্ঠ ও দৈনিক আজও একই তথ্য দিয়েছে' is one joined claim (names containing 'ও' are not split)", () => {
  const claims = extractInstitutionClaims("কালের কণ্ঠ ও দৈনিক আজও একই তথ্য দিয়েছে।");
  assert.equal(claims.length, 1);
  assert.equal(claims[0].institution, "কালের কণ্ঠ ও দৈনিক আজও");
});

test("Bangla: 'X-এর তথ্য অনুযায়ী' extracts the institution before it", () => {
  const claims = extractInstitutionClaims("মৎস্য অধিদপ্তরের তথ্য অনুযায়ী ইলিশ জাতীয় মাছ।");
  assert.equal(claims.length, 1);
  assert.equal(claims[0].institution, "মৎস্য অধিদপ্তর");
});

test("English: 'according to the BFRI' extracts the institution", () => {
  const claims = extractInstitutionClaims("According to the BFRI, hilsa is the national fish.");
  assert.equal(claims.length, 1);
  assert.equal(claims[0].institution, "the BFRI");
});

test("English: 'The Bangladesh Fisheries Research Institute confirmed' extracts it", () => {
  const claims = extractInstitutionClaims(
    "The Bangladesh Fisheries Research Institute confirmed that hilsa is the national fish.",
  );
  assert.equal(claims.length, 1);
  assert.equal(claims[0].institution, "The Bangladesh Fisheries Research Institute");
});

test("English: 'The Department of Fisheries said' extracts it (of is a connector)", () => {
  const claims = extractInstitutionClaims("The Department of Fisheries said hilsa is the national fish.");
  assert.equal(claims.length, 1);
  assert.equal(claims[0].institution, "The Department of Fisheries");
});

test("no claim: a plain factual answer has no institution claim", () => {
  assert.deepEqual(extractInstitutionClaims("বাংলাদেশের জাতীয় মাছ ইলিশ।"), []);
});

test("no claim: 'আমি নিশ্চিত নই' is honest uncertainty, not a source claim", () => {
  assert.deepEqual(extractInstitutionClaims("আমি নিশ্চিত নই।"), []);
});

test("no claim: 'একে X বলে' (called) is not a sourcing verb", () => {
  assert.deepEqual(extractInstitutionClaims("একে ইলিশ বলে।"), []);
});

// ---------- Scientific-name extraction ----------

test("scientific name after the Bangla label is extracted", () => {
  assert.deepEqual(extractScientificNames("বৈজ্ঞানিক নাম Tor putitora"), ["Tor putitora"]);
});

test("scientific name after 'বৈজ্ঞানিক নাম হলো' is extracted", () => {
  assert.deepEqual(extractScientificNames("বৈজ্ঞানিক নাম হলো Tenualosa ilisha।"), ["Tenualosa ilisha"]);
});

test("bare Latin binomial in parentheses is extracted", () => {
  assert.deepEqual(extractScientificNames("ইলিশ (Tenualosa ilisha) জাতীয় মাছ।"), ["Tenualosa ilisha"]);
});

test("scientific name after the English label is extracted (deduped)", () => {
  assert.deepEqual(extractScientificNames("The scientific name is Tenualosa ilisha."), ["Tenualosa ilisha"]);
});

test("'Department of Fisheries' is not a binomial (of is a stopword)", () => {
  assert.deepEqual(extractScientificNames("Department of Fisheries"), []);
});

test("'Bangladesh Fisheries Research Institute' is not a binomial", () => {
  assert.deepEqual(extractScientificNames("Bangladesh Fisheries Research Institute"), []);
});

test("single common names ('Hilsa', 'Mahseer') are not scientific names", () => {
  assert.deepEqual(extractScientificNames("Hilsa is tasty. Mahseer is a fish."), []);
});

test("'Kaler Kantho reported' has no binomial (both words capitalised)", () => {
  assert.deepEqual(extractScientificNames("Kaler Kantho reported the news."), []);
});

test("'Ministry of Agriculture announced' has no binomial", () => {
  assert.deepEqual(extractScientificNames("Ministry of Agriculture announced the policy."), []);
});

test("'John discovered' and 'Smith invented' are people doing things, not binomials", () => {
  assert.deepEqual(extractScientificNames("John discovered the island."), []);
  assert.deepEqual(extractScientificNames("Smith invented the device."), []);
});

// ---------- Source matching (negative control) ----------

test("acronym BDMA is NOT supported by a source that only mentions BFRI", () => {
  assert.equal(sourceSupportsName("BDMA", [BFRI_SOURCE]), false);
});

test("acronym BFRI IS supported by a source that mentions BFRI", () => {
  assert.equal(sourceSupportsName("BFRI", [BFRI_SOURCE]), true);
});

test("'কৃষি মন্ত্রণালয়' is NOT supported by a মৎস্য মন্ত্রণালয় source (shared generic word is not enough)", () => {
  assert.equal(sourceSupportsName("কৃষি মন্ত্রণালয়", [FISHERIES_MINISTRY_SOURCE]), false);
});

test("'মৎস্য অধিদপ্তর' IS supported by a source that mentions it", () => {
  assert.equal(
    sourceSupportsName("মৎস্য অধিদপ্তর", [{
      url: "https://fisheries.gov.bd/",
      title: "মৎস্য অধিদপ্তর",
      content: "মৎস্য অধিদপ্তর জানিয়েছে, ইলিশ জাতীয় মাছ।",
    }]),
    true,
  );
});

test("a bare generic name ('মন্ত্রণালয়') can never be verified", () => {
  assert.equal(sourceSupportsName("মন্ত্রণালয়", [FISHERIES_MINISTRY_SOURCE]), false);
});

test("scientific name 'Tenualosa ilisha' IS supported by a source containing it", () => {
  assert.equal(sourceSupportsName("Tenualosa ilisha", [BFRI_SOURCE]), true);
});

test("scientific name 'Tor putitora' is NOT supported by an ilish source", () => {
  assert.equal(sourceSupportsName("Tor putitora", [BFRI_SOURCE]), false);
});

// ---------- The guard itself ----------

test("incident reply: all 4 claims flagged (3 institution + 1 scientific name)", () => {
  const result = checkPlainAnswerFactuality(INCIDENT_REPLY, []);
  assert.equal(result.flags.length, 4);
  const institutions = result.flags.filter((f) => f.type === "institution").map((f) => f.text);
  const names = result.flags.filter((f) => f.type === "scientific-name").map((f) => f.text);
  assert.equal(institutions.length, 3);
  assert.ok(institutions.includes("বাংলাদেশ কৃষি মন্ত্রণালয়"));
  assert.ok(institutions.includes("Bangladesh Fish and Deer Research Institute (BDMA)"));
  assert.ok(institutions.includes("কালের কণ্ঠ ও দৈনিক আজও"));
  assert.deepEqual(names, ["Tor putitora"]);
  assert.ok(result.warning);
  assert.ok(result.warning.includes("যাচাই"));
  assert.ok(result.warning.includes("Tor putitora"));
  assert.ok(result.warning.includes("কৃষি মন্ত্রণালয়"));
  assert.ok(result.warning.startsWith("\n\nসতর্কতা"));
});

test("clean reply: no flags, no warning", () => {
  const result = checkPlainAnswerFactuality("বাংলাদেশের জাতীয় মাছ ইলিশ।", []);
  assert.deepEqual(result.flags, []);
  assert.equal(result.warning, null);
});

test("honest uncertainty: no flags, no warning", () => {
  const result = checkPlainAnswerFactuality("আমি নিশ্চিত নই, তবে আমার জানা মতে ইলিশ জাতীয় মাছ।", []);
  assert.deepEqual(result.flags, []);
  assert.equal(result.warning, null);
});

test("supported claim: BFRI cited and BFRI is in the sources -> no flag", () => {
  const result = checkPlainAnswerFactuality("BFRI-এর তথ্য অনুযায়ী ইলিশ জাতীয় মাছ।", [BFRI_SOURCE]);
  assert.deepEqual(result.flags, []);
  assert.equal(result.warning, null);
});

test("adversarial: BDMA cited but only BFRI is in the sources -> flagged", () => {
  const result = checkPlainAnswerFactuality("BDMA নিশ্চিত করেছে, মাহি জাতীয় মাছ।", [BFRI_SOURCE]);
  assert.equal(result.flags.length, 1);
  assert.equal(result.flags[0].type, "institution");
  assert.equal(result.flags[0].text, "BDMA");
});

test("adversarial: কৃষি মন্ত্রণালয় cited but only মৎস্য মন্ত্রণালয় is in the sources -> flagged", () => {
  const result = checkPlainAnswerFactuality("কৃষি মন্ত্রণালয় বলেছে, মাহি জাতীয় মাছ।", [FISHERIES_MINISTRY_SOURCE]);
  assert.equal(result.flags.length, 1);
  assert.equal(result.flags[0].text, "কৃষি মন্ত্রণালয়");
});

test("fail-closed: an institution claim with a URL is still flagged when the URL is not among the sources", () => {
  const result = checkPlainAnswerFactuality(
    "BFRI-এর তথ্য অনুযায়ী (https://bfri.gov.bd/x) ইলিশ জাতীয় মাছ।",
    [],
  );
  assert.equal(result.flags.length, 1);
  assert.equal(result.flags[0].type, "institution");
});

test("supported scientific name: 'Tenualosa ilisha' is in the sources -> no flag", () => {
  const result = checkPlainAnswerFactuality("ইলিশের বৈজ্ঞানিক নাম Tenualosa ilisha।", [BFRI_SOURCE]);
  assert.deepEqual(result.flags, []);
  assert.equal(result.warning, null);
});

test("unsupported scientific name: 'Tor putitora' with no sources -> flagged", () => {
  const result = checkPlainAnswerFactuality("বৈজ্ঞানিক নাম Tor putitora।", []);
  assert.equal(result.flags.length, 1);
  assert.equal(result.flags[0].type, "scientific-name");
  assert.equal(result.flags[0].text, "Tor putitora");
});

test("empty reply: no flags, no warning", () => {
  const result = checkPlainAnswerFactuality("", []);
  assert.deepEqual(result.flags, []);
  assert.equal(result.warning, null);
});

test("duplicate claims are deduped to one flag", () => {
  const result = checkPlainAnswerFactuality(
    "কৃষি মন্ত্রণালয় বলেছে মাহি জাতীয় মাছ। কৃষি মন্ত্রণালয় আবার বলেছে মাহি জাতীয় মাছ।",
    [],
  );
  assert.equal(result.flags.length, 1);
});
