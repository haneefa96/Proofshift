import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  normalizeCard,
  renderProofCard,
  renderMorningReport,
  type ProofCardEvidence,
  type EvidenceExport,
  type Verdict,
} from "../scripts/generate-report.ts";

const template = fs.readFileSync(
  new URL("../templates/proof-card.html", import.meta.url),
  "utf8",
);

function card(overrides: Partial<ProofCardEvidence> = {}): ProofCardEvidence {
  return {
    id: "TEST-001",
    title: "Test issue",
    issueReference: "TEST issue",
    issueUrl: null,
    verdict: "NOT_REPRODUCED",
    summary: "Test summary",
    runs: [
      { status: "not_run", exitCode: null, output: null },
      { status: "not_run", exitCode: null, output: null },
      { status: "not_run", exitCode: null, output: null },
    ],
    errorType: null,
    errorMessage: null,
    stackInsideProjectCode: null,
    testPath: null,
    testHash: null,
    breakingCommit: null,
    suspectLocation: null,
    sonarGate: null,
    pullRequestUrl: null,
    duplicateOf: null,
    blockedReason: null,
    mock: false,
    ...overrides,
  };
}

test("valid mock evidence renders with a clear mock banner", () => {
  const evidence = JSON.parse(
    fs.readFileSync(new URL("../fixtures/mock-evidence.json", import.meta.url), "utf8"),
  ) as EvidenceExport;
  const report = renderMorningReport(evidence, template);

  assert.match(report, /MOCK ONLY/);
  assert.match(report, /MOCK-RUN-ONLY/);
  assert.match(report, /Synthetic proven issue/);
});

test("all verdict types render in the Morning Report", () => {
  const verdicts: Verdict[] = [
    "PROVEN",
    "NEEDS_CONFIRMATION",
    "NOT_REPRODUCED",
    "DUPLICATE",
    "BLOCKED",
  ];
  const evidence: EvidenceExport = {
    runId: "MOCK-ALL-VERDICTS",
    generatedAt: "MOCK",
    mock: true,
    cards: verdicts.map((verdict, index) =>
      card({ id: `MOCK-${index}`, title: `MOCK ${verdict}`, verdict, mock: true }),
    ),
  };

  const report = renderMorningReport(evidence, template);
  for (const verdict of verdicts) {
    assert.ok(report.includes(verdict.replaceAll("_", " ")));
  }
  assert.match(report, /MOCK ONLY/);
});

test("null runs are normalized to three unavailable runs", () => {
  const normalized = normalizeCard(card({ runs: null }));
  assert.deepEqual(
    normalized.runs?.map((run) => run.status),
    ["not_run", "not_run", "not_run"],
  );
});

test("missing runs are normalized to three unavailable runs", () => {
  const input = card();
  delete (input as Partial<ProofCardEvidence>).runs;
  const normalized = normalizeCard(input);
  assert.equal(normalized.runs?.length, 3);
  assert.ok(normalized.runs?.every((run) => run.status === "not_run"));
});

test("empty runs are normalized to three unavailable runs", () => {
  const normalized = normalizeCard(card({ runs: [] }));
  assert.equal(normalized.runs?.length, 3);
  assert.ok(normalized.runs?.every((run) => run.status === "not_run"));
});

test("fewer than three runs are padded", () => {
  const normalized = normalizeCard(card({
    runs: [{ status: "fail", exitCode: 1, output: "failure" }],
  }));
  assert.equal(normalized.runs?.length, 3);
  assert.equal(normalized.runs?.[0].status, "fail");
  assert.equal(normalized.runs?.[1].status, "not_run");
  assert.equal(normalized.runs?.[2].status, "not_run");
});

test("malformed run entries are normalized safely", () => {
  const malformed = card();
  (malformed as unknown as { runs: unknown[] }).runs = [
    null,
    "not a run",
    { status: "unexpected", exitCode: "one", output: 42 },
  ];
  const normalized = normalizeCard(malformed);
  assert.ok(normalized.runs?.every((run) => run.status === "not_run"));
  assert.ok(normalized.runs?.every((run) => run.exitCode === null));
  assert.ok(normalized.runs?.every((run) => run.output === null));
});

test("failed test results remain visible", () => {
  const html = renderProofCard(template, card({
    verdict: "NEEDS_CONFIRMATION",
    runs: [
      { status: "fail", exitCode: 1, output: "failure" },
      { status: "fail", exitCode: 1, output: "failure" },
      { status: "fail", exitCode: 1, output: "failure" },
    ],
  }));
  assert.equal((html.match(/Run [123]: FAIL/g) ?? []).length, 3);
});

test("incomplete real PROVEN evidence is changed to BLOCKED", () => {
  const normalized = normalizeCard(card({
    verdict: "PROVEN",
    mock: false,
    runs: null,
  }));
  assert.equal(normalized.verdict, "BLOCKED");
  assert.match(normalized.summary ?? "", /not Proven/i);
});

test("mock PROVEN evidence remains permitted for preview", () => {
  const normalized = normalizeCard(card({
    verdict: "PROVEN",
    mock: true,
    runs: null,
  }));
  assert.equal(normalized.verdict, "PROVEN");
});

test("missing SonarQube result renders unavailable", () => {
  const html = renderProofCard(template, card({ verdict: "BLOCKED", sonarGate: null }));
  assert.match(html, /Sonar gate[\s\S]*Unavailable/);
});

test("untrusted title and issue text are HTML escaped", () => {
  const html = renderProofCard(template, card({
    title: "<script>alert('title')</script>",
    issueReference: "<img src=x onerror=alert(1)>",
  }));
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes("<img src=x"));
  assert.match(html, /&lt;script&gt;/);
});

test("missing evidence cards produce an empty honest report", () => {
  const evidence: EvidenceExport = {
    runId: "MOCK-MISSING-CARDS",
    generatedAt: "MOCK",
    mock: true,
    cards: null,
  };
  const report = renderMorningReport(evidence, template);
  assert.match(report, /MOCK ONLY/);
  assert.ok(!report.includes("<article>"));
});

test("unknown verdict values are converted to BLOCKED", () => {
  const unknown = card({ verdict: "UNKNOWN" as Verdict });
  const normalized = normalizeCard(unknown);
  assert.equal(normalized.verdict, "BLOCKED");
  assert.equal(normalized.blockedReason, "Unknown verdict value");
});
