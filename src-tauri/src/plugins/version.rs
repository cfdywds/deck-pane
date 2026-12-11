// 版本比较与宿主要求匹配（SemVer-lite）
//
// 只覆盖实际用得到的形态：`1.2.3`、`1.2.3-beta.1`，以及 `>=1.0.0` / `<2.0.0` 这类约束。
// 不做通配、不做 `^` / `~`；遇到无法识别的表达式一律**拒绝安装**（宁可装不上，不要装坏）。

use std::cmp::Ordering;

/// 解析版本号：主次修订 + 可选预发布标识
fn parse(version: &str) -> Option<(u64, u64, u64, Option<String>)> {
    let trimmed = version.trim().trim_start_matches('v');
    let (core, pre) = match trimmed.split_once('-') {
        Some((core, pre)) => (core, Some(pre.to_string())),
        None => (trimmed, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch, pre))
}

/// 比较两个版本：预发布版本小于同号正式版（1.0.0-beta < 1.0.0）
pub fn compare(left: &str, right: &str) -> Option<Ordering> {
    let (lmaj, lmin, lpat, lpre) = parse(left)?;
    let (rmaj, rmin, rpat, rpre) = parse(right)?;
    let core = (lmaj, lmin, lpat).cmp(&(rmaj, rmin, rpat));
    if core != Ordering::Equal {
        return Some(core);
    }
    Some(match (lpre, rpre) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(l), Some(r)) => l.cmp(&r),
    })
}

/// 当前版本是否满足宿主要求表达式；表达式为空表示不限制
pub fn satisfies(current: &str, requirement: &str) -> bool {
    let expr = requirement.trim();
    if expr.is_empty() || expr == "*" {
        return true;
    }
    for clause in expr.split(',') {
        for part in clause.split_whitespace() {
            let part = part.trim();
            if part.is_empty() {
                continue;
            }
            let (op, version) = if let Some(rest) = part.strip_prefix(">=") {
                (">=", rest)
            } else if let Some(rest) = part.strip_prefix("<=") {
                ("<=", rest)
            } else if let Some(rest) = part.strip_prefix('>') {
                (">", rest)
            } else if let Some(rest) = part.strip_prefix('<') {
                ("<", rest)
            } else if let Some(rest) = part.strip_prefix('=') {
                ("=", rest)
            } else {
                ("=", part)
            };
            let Some(ordering) = compare(current, version.trim()) else {
                return false;
            };
            let ok = match op {
                ">=" => ordering != Ordering::Less,
                "<=" => ordering != Ordering::Greater,
                ">" => ordering == Ordering::Greater,
                "<" => ordering == Ordering::Less,
                _ => ordering == Ordering::Equal,
            };
            if !ok {
                return false;
            }
        }
    }
    true
}

/// 索引里的版本严格高于已装版本才算"有更新"。
///
/// 直接用 `!=` 会把"侧载了更高版本、索引里反而更旧"也算成更新，那是降级误报。
pub fn is_update(current: &str, candidate: &str) -> bool {
    matches!(compare(candidate, current), Some(Ordering::Greater))
}

/// 组合判定：manifest 的 minAppVersion / maxAppVersion 与索引的 hostRequires 都要满足
pub fn host_accepts(
    current: &str,
    min_app_version: Option<&str>,
    max_app_version: Option<&str>,
    host_requires: Option<&str>,
) -> bool {
    if let Some(min) = min_app_version {
        if !satisfies(current, &format!(">={min}")) {
            return false;
        }
    }
    if let Some(max) = max_app_version {
        if !satisfies(current, &format!("<={max}")) {
            return false;
        }
    }
    if let Some(requires) = host_requires {
        if !satisfies(current, requires) {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions_with_prerelease() {
        assert_eq!(compare("1.0.0", "1.0.0"), Some(Ordering::Equal));
        assert_eq!(compare("1.0.1", "1.0.0"), Some(Ordering::Greater));
        assert_eq!(compare("0.9.9", "1.0.0"), Some(Ordering::Less));
        // 预发布小于同号正式版
        assert_eq!(compare("1.0.0-beta.1", "1.0.0"), Some(Ordering::Less));
        assert_eq!(compare("v1.2.3", "1.2.3"), Some(Ordering::Equal));
        // 缺省段视为 0
        assert_eq!(compare("1.2", "1.2.0"), Some(Ordering::Equal));
        assert_eq!(compare("abc", "1.0.0"), None);
    }

    #[test]
    fn matches_host_requirement_expressions() {
        assert!(satisfies("1.0.0", ">=1.0.0"));
        assert!(!satisfies("0.9.9", ">=1.0.0"));
        assert!(satisfies("1.5.0", ">=1.0.0 <2.0.0"));
        assert!(!satisfies("2.0.0", ">=1.0.0 <2.0.0"));
        assert!(satisfies("1.0.0", ""));
        assert!(satisfies("1.0.0", "*"));
        assert!(satisfies("1.0.0", ">=1.0.0, <1.1.0"));
        // 认不出来的表达式一律判不满足，避免把不兼容插件装进来
        assert!(!satisfies("1.0.0", "^1.0.0"));
    }

    #[test]
    fn only_strictly_newer_versions_count_as_update() {
        assert!(is_update("1.0.0", "1.0.1"));
        assert!(is_update("1.0.0", "1.1.0"));
        assert!(!is_update("1.0.0", "1.0.0"));
        // 索引里反而更旧（侧载了更高版本）不该提示更新
        assert!(!is_update("1.1.0", "1.0.0"));
        // 无法解析时不误报
        assert!(!is_update("1.0.0", "not-a-version"));
    }

    #[test]
    fn combines_manifest_and_index_constraints() {
        assert!(host_accepts("1.0.0", None, None, None));
        assert!(!host_accepts("1.0.0", Some("1.1.0"), None, None));
        assert!(!host_accepts("2.0.0", None, Some("1.9.9"), None));
        assert!(!host_accepts("1.0.0", None, None, Some(">=2.0.0")));
        assert!(host_accepts(
            "1.4.0",
            Some("1.0.0"),
            Some("2.0.0"),
            Some(">=1.2.0")
        ));
    }
}
