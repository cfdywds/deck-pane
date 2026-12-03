"""Deck Pane 版本管理与校验工具。

规范约定：
- 正式发布 Tag：vX.Y.Z（3 段语义化版本，每次 Release 至少递增其中一位）
- 开发调试版本：vX.Y.Z.<时间戳>（基于当前 X.Y.Z，仅递增第 4 位时间戳）
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import re
import subprocess
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
VERSION_FILE = ROOT_DIR / "version.json"
PACKAGE_JSON = ROOT_DIR / "package.json"
CARGO_TOML = ROOT_DIR / "src-tauri" / "Cargo.toml"
TAURI_CONF = ROOT_DIR / "src-tauri" / "tauri.conf.json"
PRESETS_RS = ROOT_DIR / "src-tauri" / "src" / "mail" / "presets.rs"

RELEASE_TAG_RE = re.compile(
    r"^v(?P<major>0|[1-9]\d*)\.(?P<minor>0|[1-9]\d*)\.(?P<patch>0|[1-9]\d*)(?P<pre>-[0-9A-Za-z.-]+)?$"
)
DEV_FOURTH_TAG_RE = re.compile(r"^v\d+\.\d+\.\d+\.\d+")


def parse_release_tag(tag: str) -> tuple[str, tuple[int, int, int], bool]:
    """解析 vX.Y.Z[-pre] Tag，拒绝 4 段调试号。"""
    cleaned = tag.strip()
    if DEV_FOURTH_TAG_RE.match(cleaned):
        raise ValueError(
            f"检测到 4 段调试版本号 {cleaned!r}：4 段格式（vX.Y.Z.时间戳）仅用于本地开发构建，"
            "正式发版请使用 3 段语义化 Tag（如 v0.1.1）。"
        )
    match = RELEASE_TAG_RE.match(cleaned)
    if not match:
        raise ValueError(
            f"非法发布 Tag {cleaned!r}：必须符合 vX.Y.Z 规范（如 v0.1.0 或 v0.1.1-rc.1）。"
        )
    core_tuple = (
        int(match.group("major")),
        int(match.group("minor")),
        int(match.group("patch")),
    )
    core = f"{core_tuple[0]}.{core_tuple[1]}.{core_tuple[2]}"
    is_prerelease = match.group("pre") is not None
    return core, core_tuple, is_prerelease


def read_declared_versions() -> dict[str, str]:
    """读取仓库内全部声明版本号位置。"""
    pkg = json.loads(PACKAGE_JSON.read_text(encoding="utf-8"))
    tauri_cfg = json.loads(TAURI_CONF.read_text(encoding="utf-8"))
    cargo_text = CARGO_TOML.read_text(encoding="utf-8")
    presets_text = PRESETS_RS.read_text(encoding="utf-8")

    cargo_match = re.search(
        r'^version\s*=\s*"([^"]+)"', cargo_text, flags=re.MULTILINE
    )
    presets_match = re.search(
        r'pub\s+const\s+CLIENT_ID_VERSION:\s*&str\s*=\s*"([^"]+)";',
        presets_text,
    )
    if not cargo_match:
        raise RuntimeError("未能从 src-tauri/Cargo.toml 解析 version 字段")
    if not presets_match:
        raise RuntimeError(
            "未能从 src-tauri/src/mail/presets.rs 解析 CLIENT_ID_VERSION"
        )

    versions = {
        "package.json": str(pkg["version"]),
        "src-tauri/Cargo.toml": cargo_match.group(1),
        "src-tauri/tauri.conf.json": str(tauri_cfg["version"]),
        "src-tauri/src/mail/presets.rs": presets_match.group(1),
    }
    if VERSION_FILE.exists():
        vdata = json.loads(VERSION_FILE.read_text(encoding="utf-8"))
        versions["version.json"] = str(vdata["version"])
    return versions


def list_release_git_tags() -> list[tuple[str, tuple[int, int, int]]]:
    """列出仓库中已有的 vX.Y.Z 发布 Tag（按版本号降序）。"""
    try:
        out = subprocess.check_output(
            ["git", "tag", "--list", "v*"],
            cwd=ROOT_DIR,
            text=True,
            encoding="utf-8",
            stderr=subprocess.DEVNULL,
        )
    except (subprocess.SubprocessError, OSError):
        return []

    parsed: list[tuple[str, tuple[int, int, int]]] = []
    for line in out.splitlines():
        tag = line.strip()
        if not tag:
            continue
        try:
            _, core_tuple, _ = parse_release_tag(tag)
            parsed.append((tag, core_tuple))
        except ValueError:
            continue
    parsed.sort(key=lambda item: item[1], reverse=True)
    return parsed


def resolve_target_tag(cli_tag: str | None) -> str:
    """按 CLI 参数 -> GitHub Tag Ref -> version.json 顺序解析目标 Tag。"""
    if cli_tag and cli_tag.strip():
        return cli_tag.strip()
    gh_ref = os.environ.get("GITHUB_REF", "")
    gh_ref_name = os.environ.get("GITHUB_REF_NAME", "")
    if gh_ref.startswith("refs/tags/") and gh_ref_name.strip():
        return gh_ref_name.strip()
    if VERSION_FILE.exists():
        vdata = json.loads(VERSION_FILE.read_text(encoding="utf-8"))
        tag_val = str(vdata.get("tag") or "").strip()
        if tag_val:
            return tag_val
        ver_val = str(vdata.get("version") or "").strip()
        if ver_val:
            return f"v{ver_val}"
    raise RuntimeError("未能解析目标发布 Tag，请传入 --tag 或配置 version.json")


def cmd_verify_ci(args: argparse.Namespace) -> int:
    """校验 Tag 规范、多清单版本一致性及版本递进关系，并输出 CI 变量。"""
    tag = resolve_target_tag(args.tag)
    core, core_tuple, is_prerelease = parse_release_tag(tag)

    declared = read_declared_versions()
    mismatched = {
        path: ver for path, ver in declared.items() if ver != core
    }
    if mismatched:
        details = ", ".join(f"{k}={v}" for k, v in mismatched.items())
        raise ValueError(
            f"版本号不一致！目标 Tag {tag} 要求 core={core}，但以下文件不匹配：{details}"
        )

    other_tags = [
        (t, tpl) for (t, tpl) in list_release_git_tags() if t != tag
    ]
    if other_tags:
        prev_tag, prev_tuple = other_tags[0]
        if core_tuple <= prev_tuple:
            raise ValueError(
                f"发布版本号必须至少递增一位：当前 {tag} ({core}) 不大于历史最新 Tag {prev_tag}。"
            )

    gh_env = os.environ.get("GITHUB_ENV")
    if gh_env:
        with open(gh_env, "a", encoding="utf-8") as fh:
            fh.write(f"TAG={tag}\n")
            fh.write(f"VERSION={core}\n")
            fh.write(f"PRERELEASE={'true' if is_prerelease else 'false'}\n")

    gh_out = os.environ.get("GITHUB_OUTPUT")
    if gh_out:
        with open(gh_out, "a", encoding="utf-8") as fh:
            fh.write(f"tag={tag}\n")
            fh.write(f"version={core}\n")
            fh.write(f"prerelease={'true' if is_prerelease else 'false'}\n")

    print(f"[verify-ci] OK: TAG={tag} VERSION={core} PRERELEASE={is_prerelease}")
    return 0


def cmd_bump(args: argparse.Namespace) -> int:
    """同步递增 patch/minor/major 或显式 vX.Y.Z 到全部清单文件。"""
    declared = read_declared_versions()
    base_str = declared.get("version.json") or declared["package.json"]
    current_core, current_tuple, _ = parse_release_tag(f"v{base_str}")

    target = args.target.strip()
    if target in ("patch", "minor", "major"):
        maj, min_, pat = current_tuple
        if target == "major":
            next_tuple = (maj + 1, 0, 0)
        elif target == "minor":
            next_tuple = (maj, min_ + 1, 0)
        else:
            next_tuple = (maj, min_, pat + 1)
        next_tag = f"v{next_tuple[0]}.{next_tuple[1]}.{next_tuple[2]}"
        next_core = next_tag[1:]
    else:
        raw_tag = target if target.startswith("v") else f"v{target}"
        next_core, next_tuple, _ = parse_release_tag(raw_tag)
        next_tag = raw_tag
        if next_tuple <= current_tuple:
            raise ValueError(
                f"新版本 {next_tag} 必须严格大于当前版本 v{current_core}"
            )

    existing = list_release_git_tags()
    if existing and next_tuple <= existing[0][1]:
        raise ValueError(
            f"新版本 {next_tag} 必须严格大于最新 Git Tag {existing[0][0]}"
        )

    # 1. version.json
    if VERSION_FILE.exists():
        vdata = json.loads(VERSION_FILE.read_text(encoding="utf-8"))
    else:
        vdata = {"name": "Deck Pane", "notes": [], "artifacts": []}
    vdata["version"] = next_core
    vdata["tag"] = next_tag
    vdata["artifacts"] = []
    VERSION_FILE.write_text(
        json.dumps(vdata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    # 2. package.json
    pkg_text = PACKAGE_JSON.read_text(encoding="utf-8")
    pkg_next = re.sub(
        r'("version"\s*:\s*")[^"]+(")',
        rf"\g<1>{next_core}\g<2>",
        pkg_text,
        count=1,
    )
    PACKAGE_JSON.write_text(pkg_next, encoding="utf-8")

    # 3. src-tauri/tauri.conf.json
    tauri_text = TAURI_CONF.read_text(encoding="utf-8")
    tauri_next = re.sub(
        r'("version"\s*:\s*")[^"]+(")',
        rf"\g<1>{next_core}\g<2>",
        tauri_text,
        count=1,
    )
    TAURI_CONF.write_text(tauri_next, encoding="utf-8")

    # 4. src-tauri/Cargo.toml
    cargo_text = CARGO_TOML.read_text(encoding="utf-8")
    cargo_next = re.sub(
        r'^(version\s*=\s*")[^"]+(")',
        rf"\g<1>{next_core}\g<2>",
        cargo_text,
        count=1,
        flags=re.MULTILINE,
    )
    CARGO_TOML.write_text(cargo_next, encoding="utf-8")

    # 5. src-tauri/src/mail/presets.rs (CLIENT_ID_VERSION)
    presets_text = PRESETS_RS.read_text(encoding="utf-8")
    presets_next = re.sub(
        r'(pub\s+const\s+CLIENT_ID_VERSION:\s*&str\s*=\s*")[^"]+(")',
        rf"\g<1>{next_core}\g<2>",
        presets_text,
        count=1,
    )
    PRESETS_RS.write_text(presets_next, encoding="utf-8")

    print(f"已同步更新版本号: v{current_core} -> {next_tag}")
    print("建议发版流程（不会自动提交或推送）：")
    print("  1. 确认并补充 version.json 中的 notes 更新说明（可选）")
    print(f"  2. git add version.json package.json src-tauri/Cargo.toml src-tauri/tauri.conf.json src-tauri/src/mail/presets.rs")
    print(f"  3. git commit -m \"chore(release): 升级版本至 {next_tag}\"")
    print(f"  4. git tag {next_tag} && git push origin main --tags")
    return 0


def cmd_dev_tag(args: argparse.Namespace) -> int:
    """生成开发机 4 段调试构建版本号（vX.Y.Z.时间戳）。"""
    declared = read_declared_versions()
    base_ver = declared.get("version.json") or declared["package.json"]
    stamp_fmt = "%Y%m%d%H%M" if args.short else "%Y%m%d%H%M%S"
    stamp = dt.datetime.now().strftime(stamp_fmt)
    print(f"v{base_ver}.{stamp}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Deck Pane 版本与 Tag 工具")
    sub = parser.add_subparsers(dest="command", required=True)

    p_verify = sub.add_parser("verify-ci", help="校验发布 Tag 与各清单一致性")
    p_verify.add_argument("--tag", default=None, help="显式指定发布 Tag（如 v0.1.1）")
    p_verify.set_defaults(func=cmd_verify_ci)

    p_bump = sub.add_parser("bump", help="同步递增 release 版本号（不会自动提交）")
    p_bump.add_argument("target", help="patch / minor / major / vX.Y.Z")
    p_bump.set_defaults(func=cmd_bump)

    p_dev = sub.add_parser("dev-tag", help="生成 vX.Y.Z.<时间戳> 调试版本号")
    p_dev.add_argument(
        "--short", action="store_true", help="使用 YYYYMMDDHHMM 12 位时间戳"
    )
    p_dev.set_defaults(func=cmd_dev_tag)

    args = parser.parse_args()
    try:
        return args.func(args)
    except Exception as exc:
        print(f"[version_tool] 错误: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
