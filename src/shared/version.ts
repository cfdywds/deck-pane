// 版本比较与宿主要求匹配（与 Rust 侧 plugins/version.rs 规则保持一致）
// 只支持实际用得到的形态：`1.2.3`、`1.2.3-beta.1`，以及 `>=` / `<=` / `>` / `<` / `=` 约束；
// 认不出来的表达式一律判为不满足（宁可灰显，也不要放进不兼容插件）。

type Parsed = { major: number; minor: number; patch: number; pre?: string };

export function parseVersion(input: string): Parsed | null {
  const trimmed = input.trim().replace(/^v/, "");
  const [core, pre] = trimmed.split("-", 2);
  const parts = core.split(".");
  if (parts.length > 3) return null;
  const [major, minor = "0", patch = "0"] = parts;
  const numbers = [major, minor, patch].map((part) => Number(part));
  if (numbers.some((value) => !Number.isFinite(value) || value < 0)) return null;
  return {
    major: numbers[0],
    minor: numbers[1],
    patch: numbers[2],
    pre: pre ?? undefined,
  };
}

/** 返回 -1 / 0 / 1；无法解析返回 null */
export function compareVersions(left: string, right: string): number | null {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  for (const key of ["major", "minor", "patch"] as const) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1;
  }
  if (!a.pre && !b.pre) return 0;
  if (!a.pre && b.pre) return 1;
  if (a.pre && !b.pre) return -1;
  return a.pre === b.pre ? 0 : a.pre! > b.pre! ? 1 : -1;
}

/** 当前版本是否满足宿主要求表达式；空串或 `*` 视为不限制 */
export function satisfiesVersion(current: string, requirement?: string | null): boolean {
  const expr = (requirement ?? "").trim();
  if (!expr || expr === "*") return true;
  for (const clause of expr.split(",")) {
    for (const raw of clause.split(/\s+/)) {
      const part = raw.trim();
      if (!part) continue;
      const match = part.match(/^(>=|<=|>|<|=)?\s*(.+)$/);
      if (!match) return false;
      const op = match[1] ?? "=";
      const ordering = compareVersions(current, match[2]);
      if (ordering === null) return false;
      const ok =
        op === ">="
          ? ordering >= 0
          : op === "<="
            ? ordering <= 0
            : op === ">"
              ? ordering > 0
              : op === "<"
                ? ordering < 0
                : ordering === 0;
      if (!ok) return false;
    }
  }
  return true;
}
