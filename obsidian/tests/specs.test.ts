import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { extractSpecs } from "../shared/core/specs.ts";

const project = "project-id";
const exp = "EXP-17a";
const spec = "research_specs/" + exp + "/spec.v1.md";
const qc = "outputs/checks/final/qc.json";
const verify = "outputs/checks/final/verify.json";
const legacyId = "EXP017";
const digest = (contents: string) => createHash("sha256").update(contents).digest("hex");

function source(options: {
  exp?: string; revision?: number; schema?: number; state?: string; project?: string;
  qc?: string; body?: string; divider?: string;
} = {}) {
  return [
    "---",
    "schema_version: " + (options.schema ?? 4),
    ...(options.schema === 3 ? [] : ["tier: Standard"]),
    "project_id: " + (options.project ?? project),
    "exp_id: " + (options.exp ?? exp),
    "revision: " + (options.revision ?? 1),
    "spec_status: " + (options.state ?? "frozen"),
    "research_mode: exploratory",
    "qc_source: " + (options.qc ?? qc),
    "checks:",
    "  - id: C01",
    '    name: "Keep the input: original"',
    '    expected: "ab\\u003ccde"',
    "    severity: blocking",
    "  - id: C02",
    "    name: Check the count",
    "---",
    options.body ?? "# 比较器原始标题\n\n## 样本范围\nMarkdown fixture\n",
  ].join(options.divider ?? "\n");
}

function fs(files: Record<string, string>) {
  const reads: string[] = [];
  const io = {
    list(dir: string) {
      const prefix = dir + "/";
      return [...new Set(Object.keys(files).filter(p => p.startsWith(prefix))
        .map(p => p.slice(prefix.length).split("/")[0]))];
    },
    exists(rel: string) { return Object.hasOwn(files, rel); },
    text(rel: string) {
      reads.push(rel);
      if (!Object.hasOwn(files, rel)) throw new Error("missing fixture");
      return files[rel].replace(/^\uFEFF/, "");
    },
    sha(rel: string) { return digest(files[rel]); },
    clean(s: string) { return s.replaceAll("PRIVATE_USER", "[隐藏]"); },
  };
  return { io, reads };
}

function frozen(path: string, contents: string, context: Record<string, unknown> = {}) {
  return {
    id: "frozen-event", type: "decision", status: "verified",
    context: { project_id: project, frozen_spec_sha256: digest(contents), ...context },
    evidence: [{ locator: path, revision: "frozen-v1", sha256: digest(contents) }],
  };
}
function receipt(contents: string, patch?: Record<string, unknown>) {
  return JSON.stringify({
    action: "verify", project_id: project, exp_id: exp, revision: 1,
    sha256: digest(contents), status: "PASS", archive_status: "COMPLETE",
    ...patch,
  });
}
function digestOfFile(files: Record<string, string>, events: unknown[] = []) {
  const { io, reads } = fs(files);
  const warnings: string[] = [];
  const docs = extractSpecs(io, events, project, (message: string) => warnings.push(message));
  return { docs, warnings, reads };
}

test("preserves legacy native ID, original Markdown and byte digest", () => {
  const path = "research_specs/" + legacyId + "/spec.v1.md";
  const body = "# 项目原来的题目\r\n\r\n## 覆盖范围\r\nPRIVATE_USER 原文\r\n";
  const data = "\uFEFF" + source({ exp: legacyId, schema: 3, body, divider: "\r\n" });
  const { docs, warnings } = digestOfFile({ [path]: data }, [frozen(path, data)]);
  assert.equal(warnings.length, 0);
  assert.equal(docs.length, 1);
  assert.equal(docs[0].exp, legacyId);
  assert.equal(docs[0].kind, "Schema 3 · v1");
  assert.equal(docs[0].sha, digest(data));
  assert.equal(docs[0].binding, "冻结摘要一致");
  assert.equal(docs[0].title, "项目原来的题目");
  assert.equal(docs[0].original, body.replace("PRIVATE_USER", "[隐藏]"));
  assert.equal(docs[0].checks[0].label, "Keep the input: original");
});

test("keeps version history intact and binds final acceptance only to its revision", () => {
  const first = source();
  const second = source({ revision: 2 });
  const successor = spec.replace("v1.md", "v2.md");
  const events = [
    frozen(spec, first),
    {
      ...frozen(successor, second, {
        exp_id: exp, spec_revision: "2", spec_path: successor,
        previous_spec_path: spec, previous_spec_sha256: digest(first),
      }),
      id: "next-revision",
      evidence: [{ locator: spec, revision: "v1", sha256: digest(first) }],
    },
  ];
  const { docs, warnings } = digestOfFile({
    [spec]: first, [successor]: second, [verify]: receipt(second, { revision: 2, counts: { PASS: 3 } }),
  }, events);
  assert.deepEqual(warnings, []);
  assert.deepEqual(docs.map(d => [d.rev, d.binding, d.verifyStatus]), [
    [1, "冻结摘要一致", ""], [2, "冻结摘要一致", "PASS"],
  ]);
  assert.equal(docs[1].parentPath, spec);
  assert.equal(docs[1].parentSha, digest(first));
  assert.equal(docs[1].checks[0].status, "回执未逐项列明");
  assert.deepEqual(docs[1].counts, { PASS: 3 });
});

test("rejects contradictory receipt identity aliases", () => {
  const data = source()
  for (const patch of [{experiment_id:"other"}, {frozen_sha256:digest("other")}]){
    const {docs,warnings}=digestOfFile({[spec]:data,[verify]:receipt(data,patch)})
    assert.equal(docs[0].verifyStatus,"")
    assert.equal(warnings.length,1)
  }
})

test("preserves scoped negative results and distinct per-check status", () => {
  const data = source();
  const { docs } = digestOfFile({
    [spec]: data,
    [verify]: receipt(data, {
      archive_status: "WITH_NEGATIVE_RESULTS", negative_sources: { C02: digest("negative") },
      skipped_stages: ["subsetting"],
      checks: [
        { id: "SPEC_BINDING", status: "PASS" },
        { id: "C01", status: "PASS", phase: "post" },
        { id: "C02", status: "FAIL", phase: "post" },
      ],
    }),
  }, [frozen(spec, data)]);
  assert.equal(docs[0].qc, "PASS · 保留负结果");
  assert.equal(docs[0].verifyStatus, "PASS");
  assert.deepEqual(docs[0].counts, { PASS: 2, FAIL: 1 });
  assert.deepEqual(docs[0].checks.map(c => c.status), ["PASS", "FAIL"]);
  assert.match(docs[0].trace, /负结果 C02.*跳过阶段 subsetting/);
});

test("accepts an explicitly bound verified correction and ignores proposal/approval-only events", () => {
  const data = source();
  const correction = {
    ...frozen(spec, data),
    id: "correction-freeze", type: "correction", corrects: "earlier-event",
  };
  const { docs } = digestOfFile({ [spec]: data }, [
    { ...frozen(spec, "old version"), status: "proposal" },
    { ...frozen(spec, "wrong"), context: { rs_approval: "approved", spec_status: "draft" } },
    correction,
  ]);
  assert.equal(docs[0].freezePath, "research_log/events/correction-freeze.json");
  assert.equal(docs[0].binding, "冻结摘要一致");
});

test("flags competing effective freeze hashes and withholds acceptance", () => {
  const data = source();
  const { docs, warnings } = digestOfFile({ [spec]: data, [verify]: receipt(data) }, [
    frozen(spec, data), { ...frozen(spec, "old contents"), id: "different" },
  ]);
  assert.equal(docs[0].binding, "冻结摘要冲突");
  assert.equal(docs[0].verifyStatus, "");
  assert.match(warnings.join("\n"), /冻结日志摘要冲突/);
});

test("checks explicit verdict, project and stored receipt hash", () => {
  const data = source();
  const alt = "outputs/evidence/verify_seal.json";
  const event = {
    id: "receipt-event", type: "result", context: { exp_id: exp, spec_revision: "1" },
    evidence: [{ locator: alt, sha256: digest("stale") }],
  };
  const { docs, warnings } = digestOfFile({
    [spec]: data, [verify]: receipt(data, { project_id: "someone-else" }),
    [alt]: receipt(data),
  }, [frozen(spec, data), event]);
  assert.equal(docs[0].verifyStatus, "");
  assert.equal(docs[0].qc, "未见同版最终回执");
  assert.match(warnings.join("\n"), /验收回执字节摘要与日志不一致/);
});

test("reports conflicting same-version final receipts instead of choosing one", () => {
  const data = source();
  const { docs, warnings } = digestOfFile({
    [spec]: data,
    [verify]: receipt(data),
    ["outputs/checks/final/verify_seal.json"]: receipt(data, { status: "FAIL", archive_status: "BLOCKED" }),
  }, [frozen(spec, data)]);
  assert.equal(docs[0].qc, "同版验收回执冲突");
  assert.equal(docs[0].verifyStatus, "");
  assert.match(warnings.join("\n"), /同版验收回执冲突/);
});

test("restricts discovery to native relative paths and never equates QC with verify", () => {
  const data = source({ qc: '"../PRIVATE_USER/qc.json"' });
  const { docs, reads, warnings } = digestOfFile({
    [spec]: data,
    ["../PRIVATE_USER/qc.json"]: receipt(data),
    ["research_specs/" + exp + "/draft.v1.md"]: data,
  }, [{
    id: "other-result",
    evidence: [
      { locator: "../PRIVATE_USER/verify.json" },
      { locator: "D:/PRIVATE_USER/verify.json" },
      { locator: "outputs/checks/verify_sandbox_unknown.json" },
    ],
  }]);
  assert.deepEqual(reads, [spec]);
  assert.equal(docs[0].verifyStatus, "");
  assert.match(warnings.join("\n"), /规格 QC 路径无效/);
  assert(!warnings.some(warning => warning.includes("PRIVATE_USER")));
});

test("rejects malformed spec and keeps a declared draft status separate", () => {
  const bad = source().replace("revision: 1", "revision: 1\nrevision: 1");
  const draft = source({ revision: 2, state: "draft" });
  const { docs, warnings } = digestOfFile({
    [spec]: bad, [spec.replace("v1.md", "v2.md")]: draft,
    [verify]: receipt(draft, { revision: 2 }),
  });
  assert.equal(docs.length, 1);
  assert.equal(docs[0].specStatus, "draft");
  assert.equal(docs[0].verifyStatus, "");
  assert.match(warnings.join("\n"), /无法读取或解析规格/);
});

