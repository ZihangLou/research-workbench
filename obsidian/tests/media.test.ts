import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { extractMedia } from "../shared/core/media.ts";

const DIGEST = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const EVENT = { id: "result-fixture" };
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/oZsAAAAASUVORK5CYII=",
  "base64",
);
const CSV = Buffer.from(
  "\ufeffgroup,label,value,lo,hi,hits,valid,comment\r\n" +
    'A,"north, east",0.42,0.25,0.58,21,50,"contains ""quotes""\r\nand CRLF"\r\n' +
    "A,south,-0.21,,,5,50,\r\n" +
    "B,south,0.30,0.12,0.42,15,50,other",
);

function fixture() {
  const tablePath = "reports/source.csv";
  const figurePath = "reports/image.png";
  const files = new Map([
    [tablePath, CSV],
    [figurePath, PNG],
  ]);
  const accessed: string[] = [];
  const warnings: string[] = [];
  const io = {
    bytes: (path: string) => {
      accessed.push(path);
      const content = files.get(path);
      if (!content) throw new Error("unreadable");
      return content;
    },
    exists: (path: string) => files.has(path),
    clean: (raw: string) => raw.replace("hidden-host", "[hidden]"),
  };
  const chart = {
    exp: "FIXTURE",
    title: "Test",
    label: "Group A",
    subtitle: "Summary",
    note: "hidden-host",
    source: tablePath,
    sha256: DIGEST(CSV),
    id: EVENT.id,
    unit: "%",
    columns: {
      filter: { group: "A" },
      category: "label",
      value: "value",
      multiplier: 100,
      labels: { "north, east": "Northeast" },
      order: ["south", "north, east"],
      interval: { low: "lo", high: "hi" },
      denominator: "{hits}/{valid}",
    },
  };
  const fig = {
    exp: "FIXTURE",
    title: "Image",
    desc: "PNG",
    file: figurePath,
    sha256: DIGEST(PNG),
  };
  const profile = { media: { charts: [chart], figs: [fig] } };
  const run = (events = [EVENT]) => extractMedia(io, profile, events, (s) => warnings.push(s));
  return { files, accessed, warnings, chart, fig, profile, run };
}

test("CSV projection keeps original fractions, signed values, and optional intervals", () => {
  const { run, chart, warnings } = fixture();
  const { charts, figs } = run();
  assert.equal(charts.length, 1);
  assert.equal(charts[0].source, chart.source);
  assert.equal(charts[0].label, "Group A");
  assert.equal(charts[0].note, "[hidden]");
  const [south, northeast] = charts[0].rows;
  assert.deepEqual(south, { name: "south", value: -21, n: "5/50" });
  const { lo, hi, ...point } = northeast;
  assert.deepEqual(point, { name: "Northeast", value: 42, n: "21/50" });
  assert.equal(lo, 25);
  assert.ok(typeof hi === "number" && Math.abs(hi - 58) < 1e-9);
  assert.equal(figs.length, 1);
  assert.equal(figs[0].src, "data:image/png;base64," + PNG.toString("base64"));
  assert.deepEqual(warnings, []);
});

test("a changed CSV skips that chart while the pinned figure survives", () => {
  const { files, chart, warnings, run } = fixture();
  files.set(chart.source, Buffer.concat([CSV, Buffer.from("\n")]));
  const { charts, figs } = run();
  assert.deepEqual(charts, []);
  assert.equal(figs.length, 1);
  assert.match(warnings[0], /结果图.*SHA-256/);
});

test("a modified PNG does not affect a valid chart", () => {
  const { files, fig, warnings, run } = fixture();
  files.set(fig.file, Buffer.concat([PNG, Buffer.from("changed")]));
  const { charts, figs } = run();
  assert.equal(charts.length, 1);
  assert.deepEqual(figs, []);
  assert.match(warnings[0], /图件.*SHA-256/);
});

test("a hash match does not turn a non-image into a PNG", () => {
  const { files, fig, warnings, run } = fixture();
  const invalid = Buffer.from("<script>invalid</script>");
  files.set(fig.file, invalid);
  fig.sha256 = DIGEST(invalid);
  assert.deepEqual(run().figs, []);
  assert.match(warnings[0], /PNG/);
});

test("a traversal or absolute path does not reach the IO reader", () => {
  const { chart, fig, accessed, warnings, run } = fixture();
  chart.source = "../hidden.csv";
  fig.file = "C:/private/screenshot.png";
  assert.deepEqual(run(), { charts: [], figs: [] });
  assert.deepEqual(accessed, []);
  assert.equal(warnings.length, 2);
});

test("the chart needs an existing native event association", () => {
  const { chart, accessed, warnings, run } = fixture();
  assert.deepEqual(run([]).charts, []);
  assert.ok(!accessed.includes(chart.source));
  assert.match(warnings[0], /关联的日志事件/);
});

test("bad CSV structure and ambiguous unsupported row scopes are skipped", () => {
  const a = fixture();
  const malformed = Buffer.from('group,label,value,lo,hi,hits,valid\nA,"unfinished');
  a.files.set(a.chart.source, malformed);
  a.chart.sha256 = DIGEST(malformed);
  assert.deepEqual(a.run().charts, []);
  assert.match(a.warnings[0], /未闭合/);

  const b = fixture();
  Object.assign(b.chart.columns.filter, { group: ["A", "B"] });
  assert.deepEqual(b.run().charts, []);
  assert.match(b.warnings[0], /重复类目/);
});

test("a shared table is read once, with each chart applying its separate filter", () => {
  const { chart, accessed, warnings, profile, run } = fixture();
  profile.media.charts.push({
    ...chart,
    label: "Group B",
    columns: { ...chart.columns, filter: { group: "B" }, order: ["south"] },
  });
  const { charts } = run();
  assert.equal(charts.length, 2);
  assert.equal(charts[0].rows.length, 2);
  assert.equal(charts[1].rows[0].value, 30);
  assert.equal(accessed.filter((path) => path === chart.source).length, 1);
  assert.deepEqual(warnings, []);
});

