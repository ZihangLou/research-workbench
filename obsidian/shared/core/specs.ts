type RecordData = Record<string, unknown>;

interface SpecIO {
  list(rel: string): string[];
  isDirectory?(rel: string): boolean;
  exists(rel: string): boolean;
  text(rel: string): string;
  sha(rel: string): string;
  clean(value: string): string;
}

interface SpecCheck {
  key: string;
  label: string;
  status: string;
  phase?: string;
  stage?: string;
  severity?: string;
  negative?: boolean;
}

export interface SpecDoc {
  exp: string;
  title: string;
  path: string;
  kind: string;
  body: string;
  original: string;
  sha: string;
  rev: number;
  tier: string;
  schema: number;
  mode: string;
  modeLabel: string;
  binding: string;
  qc: string;
  checks: SpecCheck[];
  trace: string;
  freezePath: string;
  verifyPath: string;
  verifyStatus: string;
  counts: Record<string, number>;
  parentPath: string;
  parentSha: string;
  specStatus: string;
}

type Identity = { exp: string; rev: number; path: string; project: string };
type Freeze = { path: string; hashes: string[]; previousPath: string; previousSha: string };
type Receipt = { path: string; data: RecordData; verdict: string; counts: Record<string, number> };
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const SPEC = /^research_specs\/([A-Za-z0-9][A-Za-z0-9_-]*)\/spec\.v([1-9]\d*)\.md$/;
const SPEC_FILE = /^spec\.v([1-9]\d*)\.md$/;
const RECEIPT = /(?:^|\/)verify(?:[_-][A-Za-z0-9_.-]+)?\.json$/i;
const VERDICTS = new Set(["PASS", "FAIL", "UNKNOWN"]);
const MODE: Record<string, string> = {
  exploratory: "探索",
  confirmatory: "验证",
  reproduction: "复现",
  audit: "审计",
};

const record = (value: unknown): RecordData =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordData : {};
const string = (value: unknown): string => typeof value === "string" ? value : "";
const rows = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const hash = (value: unknown): string => /^[a-f0-9]{64}$/i.test(string(value)) ? string(value).toLowerCase() : "";
const version = (value: unknown): number => {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : 0;
  const match = /^v?([1-9]\d*)$/i.exec(string(value));
  return match && Number.isSafeInteger(Number(match[1])) ? Number(match[1]) : 0;
};
const evidenceVersion = (value: unknown): number =>
  version(typeof value === "string" ? value.replace(/^frozen-/i, "") : value);
const cleanRel = (value: unknown): string => {
  if (typeof value !== "string" || !value || /[:\\\u0000-\u001F\u007F]/.test(value)) return "";
  return value.split("/").every(part =>
    part.length && !/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i.test(part)
  ) ? value : "";
};
const eventPath = (event: RecordData): string =>
  typeof event.id === "string" && ID.test(event.id) ? "research_log/events/" + event.id + ".json" : "";
const evidencePath = (value: unknown): string =>
  cleanRel(string(value).replaceAll("\\", "/"));

function scalar(source: string): unknown {
  if (/^[\p{L}\p{N}_./+-]+\["[^"\n]+"\]$/u.test(source)) return source;
  if (/^['"]/.test(source)) {
    if (source[0] === "'") {
      if (!/^'(?:[^']|'')*'$/.test(source)) throw new Error("invalid quoted scalar");
      return source.slice(1, -1).replaceAll("''", "'");
    }
    return JSON.parse(source);
  }
  if (
    /^[\[{]/.test(source) || /^(?:true|false|null)$/.test(source)
    || /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(source)
  ) {
    const value = JSON.parse(source);
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("non-finite scalar");
    return value;
  }
  if (!/^[\p{L}\p{N}_./:+ -]+$/u.test(source) || /^(?:yes|no|on|off|null|true|false)$/i.test(source)) {
    throw new Error("unsupported unquoted scalar");
  }
  return source;
}

function parseFrontMatter(input: string): { fields: RecordData; original: string } {
  const delimiters = /^(?:\uFEFF)?---\r?\n([\s\S]*?)^---(?:\r?\n|$)/m.exec(input);
  if (!delimiters || delimiters.index !== 0) throw new Error("missing front matter");
  const original = input.slice(delimiters[0].length);
  if (!original.trim()) throw new Error("missing Markdown body");
  const lines: Array<{ depth: number; value: string }> = [];
  for (const raw of delimiters[1].split(/\r?\n/)) {
    const value = raw.trim();
    if (!value || value.startsWith("#")) continue;
    const depth = raw.length - raw.trimStart().length;
    if (raw.includes("\t") || depth % 2 !== 0 || depth > 40) throw new Error("invalid indentation");
    if (/^-\s+[\w-]+:(?:[ ]|$)/.test(value)) {
      lines.push({ depth, value: "-" }, { depth: depth + 2, value: value.slice(2) });
    } else {
      lines.push({ depth, value });
    }
  }
  let cursor = 0;
  function block(depth: number): RecordData | unknown[] {
    if (lines[cursor]?.depth !== depth) throw new Error("missing block");
    const list = /^-(?: |$)/.test(lines[cursor].value);
    const result: RecordData = Object.create(null);
    const items: unknown[] = [];
    while (lines[cursor]?.depth === depth) {
      const { value } = lines[cursor++];
      if (list) {
        if (value === "-") items.push(block(depth + 2));
        else if (value.startsWith("- ")) items.push(scalar(value.slice(2)));
        else throw new Error("mixed map and list");
        continue;
      }
      const field = /^([\w-]+):(?: (.*)|$)/.exec(value);
      if (!field || Object.hasOwn(result, field[1])) throw new Error("invalid or duplicate field");
      result[field[1]] = field[2]?.trim() ? scalar(field[2].trim()) : block(depth + 2);
    }
    return list ? items : result;
  }
  const fields = block(0);
  if (!Object.keys(record(fields)).length || cursor !== lines.length) throw new Error("invalid front matter");
  return { fields: record(fields), original };
}

function eventMatches(event: RecordData, identity: Identity): boolean {
  const context = record(event.context);
  const native = [context.exp_id, event.exp_id].filter(value => value !== undefined);
  const project = [context.project_id, event.project_id].filter(value => value !== undefined);
  const revisions = [context.spec_revision, context.revision, event.spec_revision, event.revision]
    .filter(value => value !== undefined);
  return native.every(value => value === identity.exp)
    && project.every(value => value === identity.project)
    && revisions.every(value => version(value) === identity.rev);
}

function freezeCandidate(event: RecordData, identity: Identity): Freeze | undefined {
  if (event.status !== "verified" || !["decision", "correction"].includes(string(event.type))) return;
  const source = eventPath(event);
  if (!source || !eventMatches(event, identity)) return;
  const context = record(event.context);
  const frozenFields = [
    context.frozen_spec_sha256, context.frozen_sha256, event.frozen_spec_sha256, event.frozen_sha256,
  ];
  const declaredFrozen = frozenFields.some(value => value !== undefined)
    || context.spec_status === "frozen" || event.spec_status === "frozen"
    || [context.action, context.rs_action, event.action].includes("freeze");
  if (!declaredFrozen) return;
  // Revising a spec often cites both old and new paths. Bind the current spec only.
  const declared = [context.spec_path, event.spec_path].filter(value => value !== undefined);
  if (declared.some(value => evidencePath(value) !== identity.path)) return;
  const matches = rows(event.evidence).map(record)
    .filter(item => evidencePath(item.locator) === identity.path);
  if (matches.some(item => item.revision !== undefined && evidenceVersion(item.revision) !== identity.rev)) return;
  const explicitExp = [context.exp_id, event.exp_id].includes(identity.exp);
  const explicitRev = [context.spec_revision, context.revision, event.spec_revision, event.revision]
    .some(value => version(value) === identity.rev);
  if (!declared.length && !matches.length && !(explicitExp && explicitRev)) return;
  const hashes = [
    ...frozenFields, context.spec_sha256, event.spec_sha256,
    ...matches.map(item => item.sha256),
  ].filter(value => value !== undefined).map(hash);
  if (!hashes.length || hashes.every(value => !value)) return;
  return {
    path: source,
    hashes,
    previousPath: evidencePath(context.previous_spec_path),
    previousSha: hash(context.previous_spec_sha256),
  };
}

function candidateReceiptPaths(qcSource: string, events: RecordData[], identity: Identity):
Map<string, Set<string>> {
  const paths = new Map<string, Set<string>>();
  if (qcSource.endsWith(".json")) {
    const folder = qcSource.slice(0, qcSource.lastIndexOf("/") + 1);
    paths.set(folder + "verify.json", new Set());
    paths.set(folder + "verify_seal.json", new Set());
  }
  for (const event of events) {
    if (!eventMatches(event, identity)) continue;
    for (const item of rows(event.evidence).map(record)) {
      const locator = evidencePath(item.locator);
      if (!locator || !RECEIPT.test(locator)) continue;
      if (item.revision !== undefined && evidenceVersion(item.revision) !== identity.rev) continue;
      const stated = paths.get(locator) ?? new Set<string>();
      if (item.sha256 !== undefined) stated.add(hash(item.sha256));
      paths.set(locator, stated);
    }
  }
  return paths;
}

function receiptCounts(data: RecordData): Record<string, number> {
  const output: Record<string, number> = {};
  const totals = record(data.counts);
  if (Object.keys(totals).length) {
    for (const state of [...VERDICTS, "NEGATIVE"]) {
      const n = totals[state];
      if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) output[state] = n;
    }
  } else {
    for (const item of rows(data.checks).map(record)) {
      const state = string(item.status);
      if (VERDICTS.has(state)) output[state] = (output[state] ?? 0) + 1;
    }
  }
  return output;
}

function receiptsFor(
  io: SpecIO, qcSource: string, events: RecordData[], identity: Identity, digest: string,
  warn: (message: string) => void,
): Receipt[] {
  const found = [];
  for (const [path, hashes] of candidateReceiptPaths(qcSource, events, identity)) {
    if (!io.exists(path)) continue;
    let data: RecordData;
    try {
      data = record(JSON.parse(io.text(path)));
      if (data.action !== "verify" || data.project_id !== identity.project
          || data.exp_id !== identity.exp || version(data.revision) !== identity.rev) continue;
      const embedded = record(data.spec);
      if (hash(data.sha256) !== digest ||
          (data.frozen_sha256 !== undefined && hash(data.frozen_sha256) !== digest) ||
          (data.experiment_id !== undefined && data.experiment_id !== identity.exp) ||
          (Object.keys(embedded).length && (
        hash(embedded.sha256) !== digest || embedded.exp_id !== identity.exp
        || version(embedded.revision) !== identity.rev
      ))) {
        warn("同版验收回执的规格摘要或身份不一致，忽略 " + path);
        continue;
      }
      if (hashes.size && (hashes.size !== 1 || !hashes.has(hash(io.sha(path))))) {
        warn("验收回执字节摘要与日志不一致，忽略 " + path);
        continue;
      }
    } catch {
      warn("无法读取既有验收回执 " + path);
      continue;
    }
    const verdict = string(data.status);
    if (VERDICTS.has(verdict)) found.push({ path, data, verdict, counts: receiptCounts(data) });
  }
  return found;
}

function readChecks(fields: RecordData): SpecCheck[] {
  const seen = new Set();
  return rows(fields.checks).map(record).map(row => {
    const key = string(row.id);
    if (!key || key === "SPEC_BINDING" || seen.has(key)) throw new Error("invalid check identity");
    seen.add(key);
    return {
      key, label: string(row.name) || key, status: "无同版逐项回执",
      phase: string(row.phase) || (fields.tier === "Standard" ? "post" : undefined),
      stage: string(row.applies_to) || (fields.tier === "Standard" ? "run" : undefined),
      severity: string(row.severity) || undefined,
    };
  });
}

function checkDetails(receipts: Receipt[], check: SpecCheck): Set<string> {
  return new Set(receipts.flatMap(receipt => rows(receipt.data.checks).map(record))
    .filter(detail =>
      detail.id === check.key && VERDICTS.has(string(detail.status))
      && (!check.phase || !detail.phase || detail.phase === check.phase)
      && (!check.stage || !(detail.stage || detail.applies_to)
          || (detail.stage || detail.applies_to) === check.stage))
    .map(detail => string(detail.status)));
}

function acceptance(
  io: SpecIO, qcSource: string, events: RecordData[], identity: Identity, digest: string,
  checks: SpecCheck[], warn: (message: string) => void,
) {
  const receipts = receiptsFor(io, qcSource, events, identity, digest, warn);
  const uniqueVerdicts = new Set(receipts.map(item => item.verdict));
  const archives = new Set(receipts
    .map(item => string(item.data.archive_status)).filter(Boolean));
  const incompatible = uniqueVerdicts.size > 1 || archives.size > 1
    || checks.some(check => checkDetails(receipts, check).size > 1);
  if (incompatible) warn("同版验收回执冲突 " + identity.path);
  if (!receipts.length || incompatible) {
    const summary = events.toReversed().find(event => {
      const c = record(event.context);
      return eventMatches(event, identity) && c.project_id === identity.project &&
        c.exp_id === identity.exp && version(c.spec_revision) === identity.rev &&
        !!string(c.verification_summary) && !!eventPath(event) &&
        (c.spec_sha256 === undefined || hash(c.spec_sha256) === digest) &&
        rows(event.evidence).map(record).some(ref =>
          evidencePath(ref.locator) === identity.path && hash(ref.sha256) === digest);
    });
    return {
      qc: incompatible ? "同版验收回执冲突" : "未见同版最终回执",
      verifyStatus: "", verifyPath: "", counts: {},
      trace: incompatible ? receipts.map(item => item.path).join(" · ")
        : [qcSource ? "规格指定 QC " + qcSource : "",
           summary ? "日志保留了验收摘要，缺少可核对的同版回执。查看 " + eventPath(summary) : ""].filter(Boolean).join("\n"),
    };
  }
  const receipt = receipts.toSorted((a, b) =>
    rows(b.data.checks).length - rows(a.data.checks).length || a.path.localeCompare(b.path))[0];
  const { path, data, verdict, counts } = receipt;
  for (const check of checks) {
    if (Object.hasOwn(record(data.negative_sources), check.key)) check.negative = true;
    check.status = [...checkDetails(receipts, check)][0] ?? "回执未逐项列明";
  }
  const negative = data.archive_status === "WITH_NEGATIVE_RESULTS"
    || Object.keys(record(data.negative_sources)).length > 0;
  const trace = ["现有 verify 回执 " + path];
  const totals = Object.keys(counts).map(state => state + " " + counts[state]);
  if (totals.length) trace.push(totals.join(" · ") + "（回执计数，含其中的附加检查）");
  const negatives = Object.keys(record(data.negative_sources));
  const skipped = rows(data.skipped_stages).map(string).filter(Boolean);
  if (negatives.length) trace.push("负结果 " + negatives.join("、"));
  if (skipped.length) trace.push("跳过阶段 " + skipped.join("、"));
  if (totals.length && !rows(data.checks).length) trace.push("回执仅保存汇总");
  return {
    qc: negative ? verdict + " · 保留负结果" : verdict,
    verifyStatus: verdict, verifyPath: path, counts, trace: trace.join("。"),
  };
}

function originalAndBody(io: SpecIO, original: string, exp: string) {
  const safeOriginal = io.clean(original);
  const heading = /^#\s+(.+)$/m.exec(safeOriginal);
  const title = heading?.[1].trim() || exp;
  const sections = safeOriginal.split(/\r?\n/).filter(line => /^#{2,3}\s+\S/.test(line))
    .slice(0, 10).map(line => line.replace(/^#+\s+/, ""));
  return {
    title, original: safeOriginal,
    body: sections.length ? sections.join("\n") : safeOriginal.slice(0, 480).trim(),
  };
}

function folders(io:SpecIO) {
  return [...new Set(io.list('research_specs'))].filter(name=>ID.test(name) && cleanRel(name)
    && (!io.isDirectory || io.isDirectory('research_specs/'+name))).sort()
}

// An archive may have a versioned spec but no event directory yet.
export function projectFromSpecs(io:SpecIO) {
  const projects=new Set<string>()
  for(const exp of folders(io)) {
    const dir='research_specs/'+exp
    for(const name of io.list(dir).filter(n=>SPEC_FILE.test(n))){
      try {
        const {fields}=parseFrontMatter(io.text(dir+'/'+name))
        if(fields.exp_id===exp && fields.revision===version(SPEC_FILE.exec(name)?.[1]) && string(fields.project_id))
          projects.add(string(fields.project_id))
      } catch { /* Full extraction reports the unreadable document. */ }
    }
  }
  if(projects.size>1)throw Error('Ambiguous project IDs in specs')
  return [...projects][0]||''
}

export function extractSpecs(io: SpecIO, events: unknown[], projectId: string,
                            warn: (message: string) => void): SpecDoc[] {
  const safeWarn = (message: string) => warn(io.clean(message));
  const effective = events.map(record);
  const docs: SpecDoc[] = [];
  const directory = "research_specs";
  for (const exp of folders(io)) {
    const expDir = directory + "/" + exp;
    const files = [...new Set(io.list(expDir))].filter(name => SPEC_FILE.test(name)).sort();
    for (const file of files) {
      const path = expDir + "/" + file;
      const rev = version(SPEC_FILE.exec(file)?.[1]);
      const identity = { exp, rev, path, project: projectId };
      try {
        const { fields, original } = parseFrontMatter(io.text(path));
        if (!projectId || fields.exp_id !== exp || fields.project_id !== projectId || fields.revision !== rev) {
          safeWarn("规格路径、项目、编号或版本不一致，忽略 " + path);
          continue;
        }
        const schema = typeof fields.schema_version === "number" ? fields.schema_version : 0;
        const tier = string(fields.tier);
        const mode = string(fields.research_mode);
        const specStatus = string(fields.spec_status);
        const digest = hash(io.sha(path));
        if (!digest || ![1, 2, 3, 4].includes(schema) || !Object.hasOwn(MODE, mode)
            || (schema === 4 && !["Standard", "Strict"].includes(tier))
            || !["draft", "candidate", "frozen", "retrospective"].includes(specStatus)) {
          safeWarn("规格元数据或摘要无效，忽略 " + path);
          continue;
        }
        const qcSource = cleanRel(fields.qc_source);
        if (fields.qc_source !== undefined && !qcSource) safeWarn("规格 QC 路径无效 " + path);
        const checks = readChecks(fields);
        const frozenCandidates = specStatus === "frozen" ? effective.map(event => freezeCandidate(event, identity))
          .filter((candidate): candidate is Freeze => Boolean(candidate)) : [];
        const hashes = new Set(frozenCandidates.flatMap(candidate => candidate.hashes));
        const isBound = hashes.size === 1 && hashes.has(digest);
        const freeze = isBound ? frozenCandidates.at(-1) : undefined;
        const binding = specStatus !== "frozen" ? "规格状态 " + specStatus : isBound
          ? "冻结摘要一致" : hashes.size ? "冻结摘要冲突" : "未找到冻结日志摘要";
        if (specStatus === "frozen" && hashes.size && !isBound) safeWarn("冻结日志摘要冲突 " + path);
        const definedParent = string(fields.parent_exp_id);
        const parentRev = version(fields.parent_revision);
        const predecessor = freeze ? SPEC.exec(freeze.previousPath) : null;
        const previousPath = predecessor && predecessor[1] === exp && version(predecessor[2]) < rev
          ? freeze!.previousPath : "";
        const parentPath = previousPath || (ID.test(definedParent) && cleanRel(definedParent) && parentRev
          ? directory + "/" + definedParent + "/spec.v" + parentRev + ".md" : "");
        const parentSha = previousPath ? freeze!.previousSha : hash(fields.parent_sha256);
        const result = specStatus === "frozen" && (!hashes.size || isBound)
          ? acceptance(io, qcSource, effective, identity, digest, checks, safeWarn)
          : { qc: "验收状态未确认", verifyStatus: "", verifyPath: "", counts: {}, trace: "" };
        const traceParts = [
          freeze ? "冻结日志 " + freeze.path : "",
          result.trace,
          parentPath ? (previousPath ? "上一版 " : "父实验规格 ") + parentPath : "",
        ].filter(Boolean);
        docs.push({
          exp, ...originalAndBody(io, original, exp), path: io.clean(path),
          kind: io.clean(tier || "Schema " + schema) + " · v" + rev,
          sha: digest, rev, tier: io.clean(tier), schema, mode, modeLabel: MODE[mode], binding, specStatus,
          qc: result.qc, verifyStatus: result.verifyStatus, verifyPath: io.clean(result.verifyPath),
          counts: result.counts, trace: io.clean(traceParts.join("\n")),
          freezePath: io.clean(freeze?.path ?? ""), parentPath: io.clean(parentPath), parentSha,
          checks: checks.map(check => ({
            ...check, key: io.clean(check.key), label: io.clean(check.label),
            phase: check.phase ? io.clean(check.phase) : undefined,
            stage: check.stage ? io.clean(check.stage) : undefined,
            severity: check.severity ? io.clean(check.severity) : undefined,
          })),
        });
      } catch {
        safeWarn("无法读取或解析规格 " + path);
      }
    }
  }
  return docs.sort((a, b) => a.exp.localeCompare(b.exp, undefined, { numeric: true }) || a.rev - b.rev);
}
