import { createHash } from "node:crypto";

type MediaIO = {
  bytes(relative: string): Buffer;
  exists(relative: string): boolean;
  clean(value: string): string;
};

type Event = { id?: unknown };
type ObjectValue = Record<string, unknown>;

type ChartRow = { name: string; value: number; n: string; lo?: number; hi?: number };
type Chart = {
  exp: string;
  title: string;
  label: string;
  subtitle: string;
  note: string;
  source: string;
  id: string;
  unit: string;
  rows: ChartRow[];
};
type Figure = { exp: string; title: string; desc: string; file: string; src: string };

const DIGEST = /^[0-9a-f]{64}$/;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function object(value: unknown, field: string): ObjectValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(field + " 必须是对象");
  }
  return value as ObjectValue;
}

function string(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(field + " 必须是非空文本");
  }
  return value;
}

function text(io: MediaIO, value: unknown, field: string): string {
  return io.clean(string(value, field));
}

function relativePath(value: unknown, extension: string): string {
  const path = string(value, "文件路径");
  const parts = path.split("/");
  if (
    /[<>:"\\|?*\x00-\x1f]/.test(path) ||
    parts.some((part) => !part || part === "." || part === ".." || /[. ]$/.test(part)) ||
    !path.toLowerCase().endsWith(extension)
  ) {
    throw new Error("仅支持相对的 " + extension + " 文件路径");
  }
  return path;
}

function bytesPinned(io: MediaIO, path: string, value: unknown): Buffer {
  if (typeof value !== "string" || !DIGEST.test(value)) {
    throw new Error("缺少有效的 SHA-256");
  }
  let exists: boolean;
  try {
    exists = io.exists(path);
  } catch {
    throw new Error("源文件无法读取");
  }
  if (!exists) {
    throw new Error("找不到源文件");
  }
  let content: Buffer;
  try {
    content = io.bytes(path);
  } catch {
    throw new Error("源文件无法读取");
  }
  // Check the bytes being rendered so a second read cannot substitute changed content.
  if (createHash("sha256").update(content).digest("hex") !== value) {
    throw new Error("源文件 SHA-256 与配置不一致");
  }
  return content;
}

function csv(source: string): { header: string[]; rows: Map<string, string>[] } {
  const lines: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let justClosed = false;
  const finishField = () => {
    row.push(field);
    field = "";
    justClosed = false;
  };
  const finishRow = () => {
    finishField();
    if (row.length > 1 || row[0] !== "") {
      lines.push(row);
    }
    row = [];
  };

  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') {
        field += char;
      } else if (source[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        justClosed = true;
      }
    } else if (char === ",") {
      finishField();
    } else if (char === "\n" || char === "\r") {
      finishRow();
      if (char === "\r" && source[i + 1] === "\n") i++;
    } else if (char === '"' && !field && !justClosed) {
      quoted = true;
    } else if (char === '"' || justClosed) {
      throw new Error("CSV 引号格式无效");
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error("CSV 有未闭合的引号");
  if (row.length || field || justClosed) finishRow();

  const [header, ...records] = lines;
  if (!header || header.some((key) => !key) || new Set(header).size !== header.length) {
    throw new Error("CSV 表头缺失或含重复列");
  }
  if (records.some((record) => record.length !== header.length)) {
    throw new Error("CSV 数据行与表头列数不一致");
  }
  return {
    header,
    rows: records.map((record) => new Map(header.map((key, index) => [key, record[index]]))),
  };
}

function number(value: unknown): number {
  if (typeof value !== "string" || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) {
    throw new Error("数值列含非数值");
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error("出现非有限数值");
  return parsed;
}

function projectRows(table: ReturnType<typeof csv>, spec: ObjectValue, io: MediaIO): ChartRow[] {
  function column(value: unknown): string {
    const key = string(value, "列名");
    if (!table.header.includes(key)) throw new Error("CSV 缺少配置指定的列");
    return key;
  }

  const category = column(spec.category);
  const value = column(spec.value);
  const bounds = spec.interval === undefined ? null : object(spec.interval, "interval");
  const lower = bounds ? column(bounds.low) : undefined;
  const upper = bounds ? column(bounds.high) : undefined;
  const multiplier = spec.multiplier ?? 1;
  if (typeof multiplier !== "number" || !Number.isFinite(multiplier) || multiplier <= 0) {
    throw new Error("multiplier 必须是有限正数");
  }
  const nTemplate = spec.denominator === undefined ? "" : string(spec.denominator, "denominator");
  for (const match of nTemplate.matchAll(/\{([^{}]+)\}/g)) column(match[1]);
  const labels = new Map(
    Object.entries(object(spec.labels ?? {}, "labels")).map(([key, label]) => [
      key,
      text(io, label, "类目名称"),
    ]),
  );
  const filters = Object.entries(object(spec.filter ?? {}, "filter")).map(([key, condition]) => {
    column(key);
    const values = Array.isArray(condition) ? condition : [condition];
    if (!values.length || !values.every((item) => typeof item === "string")) {
      throw new Error("filter 的条件必须是文本或文本数组");
    }
    return { key, values: new Set(values) };
  });

  const rows = new Map<string, ChartRow>();
  for (const source of table.rows) {
    if (!filters.every(({ key, values }) => values.has(source.get(key)))) continue;
    const key = string(source.get(category), "类目值");
    if (rows.has(key)) throw new Error("筛选后出现重复类目");
    const valueRead = number(source.get(value)) * multiplier;
    if (!Number.isFinite(valueRead)) throw new Error("换算后数值超出范围");
    const point: ChartRow = {
      name: labels.get(key) ?? io.clean(key),
      value: valueRead,
      n: io.clean(nTemplate.replace(/\{([^{}]+)\}/g, (_, key) => source.get(key) ?? "")),
    };

    if (lower && upper) {
      const a = source.get(lower)?.trim();
      const b = source.get(upper)?.trim();
      if (a || b) {
        point.lo = number(a) * multiplier;
        point.hi = number(b) * multiplier;
        if (!Number.isFinite(point.lo) || !Number.isFinite(point.hi) || point.lo > point.hi) {
          throw new Error("区间上下界无效");
        }
      }
    }
    rows.set(key, point);
  }

  if (!rows.size) throw new Error("没有符合筛选条件的数据");
  if (spec.order === undefined) return [...rows.values()];
  const order = spec.order;
  if (
    !Array.isArray(order) || order.length !== rows.size || new Set(order).size !== rows.size ||
    !order.every((key) => rows.has(key))
  ) {
    throw new Error("类目顺序与筛选结果不一致");
  }
  return order.map((key) => rows.get(key) as ChartRow);
}

function describe(error: unknown): string {
  // Avoid copying exceptions thrown by file readers, which can disclose absolute paths.
  return error instanceof Error && !("code" in error)
    ? error.message
    : "源文件无法读取";
}

export function extractMedia(
  io: MediaIO,
  profile: { media?: unknown } | null | undefined,
  events: Event[],
  warn: (message: string) => void,
): { charts: Chart[]; figs: Figure[] } {
  const charts: Chart[] = [];
  const figs: Figure[] = [];
  if (profile?.media === undefined) return { charts, figs };

  const keys = new Set(events.map((event) => event.id));
  const cache = new Map<string, ReturnType<typeof csv>>();
  let media: ObjectValue;
  try {
    media = object(profile.media, "media");
  } catch (error) {
    warn("图表配置已跳过 · " + io.clean(describe(error)));
    return { charts, figs };
  }

  function entries(value: unknown, field: string): unknown[] {
    if (value === undefined || Array.isArray(value)) return value ?? [];
    warn("图表配置已跳过 · " + field + " 必须是数组");
    return [];
  }

  for (const [index, value] of entries(media.charts, "charts").entries()) {
    try {
      const chart = object(value, "chart");
      const columns = object(chart.columns, "columns");
      const source = relativePath(chart.source, ".csv");
      const id = string(chart.id, "事件 ID");
      if (!keys.has(id)) throw new Error("找不到图表关联的日志事件");
      const cacheKey = source + ":" + String(chart.sha256);
      let table = cache.get(cacheKey);
      if (!table) {
        const raw = bytesPinned(io, source, chart.sha256);
        table = csv(new TextDecoder("utf-8", { fatal: true }).decode(raw));
        cache.set(cacheKey, table);
      }
      charts.push({
        exp: text(io, chart.exp, "实验号"),
        title: text(io, chart.title, "标题"),
        label: text(io, chart.label, "短标签"),
        subtitle: text(io, chart.subtitle, "副标题"),
        note: text(io, chart.note, "解读口径"),
        source: io.clean(source),
        id,
        unit: text(io, chart.unit, "单位"),
        rows: projectRows(table, columns, io),
      });
    } catch (error) {
      warn("已跳过结果图 " + (index + 1) + " · " + io.clean(describe(error)));
    }
  }

  for (const [index, value] of entries(media.figs, "figs").entries()) {
    try {
      const fig = object(value, "fig");
      const path = relativePath(fig.file, ".png");
      const raw = bytesPinned(io, path, fig.sha256);
      if (raw.length < 24 || !raw.subarray(0, PNG.length).equals(PNG) ||
          raw.readUInt32BE(8) !== 13 || raw.subarray(12, 16).toString() !== "IHDR" ||
          !raw.readUInt32BE(16) || !raw.readUInt32BE(20)) {
        throw new Error("预览图缺少有效的 PNG 文件头");
      }
      figs.push({
        exp: text(io, fig.exp, "实验号"),
        title: text(io, fig.title, "标题"),
        desc: text(io, fig.desc, "说明"),
        file: io.clean(path),
        src: "data:image/png;base64," + raw.toString("base64"),
      });
    } catch (error) {
      warn("已跳过图件 " + (index + 1) + " · " + io.clean(describe(error)));
    }
  }
  return { charts, figs };
}
