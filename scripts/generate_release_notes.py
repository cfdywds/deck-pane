"""Deck Pane Release Notes 自动生成与 CI 产物哈希回写脚本。"""

from __future__ import annotations

import argparse
import hashlib
import json
import pathlib
import re
import subprocess
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
RELEASE_TAG_RE = re.compile(
    r"^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$"
)


def human_size(num_bytes: int) -> str:
    value = float(num_bytes)
    for unit in ("B", "KiB", "MiB", "GiB"):
        if value < 1024.0 or unit == "GiB":
            return f"{int(value)} {unit}" if unit == "B" else f"{value:.2f} {unit}"
        value /= 1024.0
    return f"{num_bytes} B"


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def find_previous_release_tag(current_tag: str) -> str | None:
    """按版本号逆序查找上一个正式 Release Tag（忽略 4 段调试标签）。"""
    try:
        out = subprocess.check_output(
            ["git", "tag", "--sort=-v:refname", "--list", "v*"],
            cwd=ROOT_DIR,
            text=True,
            encoding="utf-8",
            stderr=subprocess.DEVNULL,
        )
    except (subprocess.SubprocessError, OSError):
        return None

    for line in out.splitlines():
        candidate = line.strip()
        if not candidate or candidate == current_tag:
            continue
        if RELEASE_TAG_RE.match(candidate):
            return candidate
    return None


def collect_git_changelog(prev_tag: str | None) -> list[str]:
    """提取上一 Tag 至 HEAD 之间的非合并增量提交（过滤发版琐碎提交）。"""
    rev_range = f"{prev_tag}..HEAD" if prev_tag else "HEAD"
    cmd = ["git", "log", rev_range, "--no-merges", "--pretty=format:%h|%s"]
    if not prev_tag:
        cmd.extend(["-n", "30"])
    try:
        out = subprocess.check_output(
            cmd,
            cwd=ROOT_DIR,
            text=True,
            encoding="utf-8",
            stderr=subprocess.DEVNULL,
        )
    except (subprocess.SubprocessError, OSError):
        return []

    items: list[str] = []
    for line in out.splitlines():
        if "|" not in line:
            continue
        short_sha, subject = line.split("|", 1)
        subj = subject.strip()
        lower = subj.lower()
        if (
            not subj
            or lower.startswith("chore(release)")
            or lower.startswith("merge ")
            or "[skip ci]" in lower
        ):
            continue
        items.append(f"- {subj} (`{short_sha.strip()}`)")
    return items


def read_version_notes(version_file: pathlib.Path, tag: str) -> list[str]:
    if not version_file.exists():
        return []
    try:
        data = json.loads(version_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    declared_tag = str(data.get("tag") or "").strip()
    declared_ver = str(data.get("version") or "").strip()
    if declared_tag != tag and f"v{declared_ver}" != tag:
        return []
    notes = data.get("notes")
    if isinstance(notes, str) and notes.strip():
        return [f"- {line.strip()}" for line in notes.splitlines() if line.strip()]
    if isinstance(notes, list):
        return [f"- {str(item).strip()}" for item in notes if str(item).strip()]
    return []


def collect_artifact_records(assets_dir: pathlib.Path) -> list[dict[str, object]]:
    records: list[dict[str, object]] = []
    for path in sorted(assets_dir.iterdir()):
        if not path.is_file() or path.suffix.lower() not in (".exe", ".zip"):
            continue
        size = path.stat().st_size
        platform_desc = (
            "Windows x64 安装包（NSIS 用户态免管理员）"
            if path.name.endswith("-setup.exe")
            else "Windows x64 绿色便携版（解压即用）"
            if path.name.endswith(".zip")
            else "Windows 制品"
        )
        records.append(
            {
                "name": path.name,
                "platform": platform_desc,
                "sha256": sha256_file(path),
                "size": size,
                "sizeText": human_size(size),
            }
        )
    return records


def write_checksums_file(
    assets_dir: pathlib.Path, records: list[dict[str, object]]
) -> pathlib.Path:
    lines = [f"{item['sha256']}  {item['name']}" for item in records]
    target = assets_dir / "SHA256SUMS.txt"
    target.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return target


def sync_version_hashes(
    version_file: pathlib.Path, tag: str, records: list[dict[str, object]]
) -> bool:
    if not version_file.exists():
        return False
    data = json.loads(version_file.read_text(encoding="utf-8"))
    declared_tag = str(data.get("tag") or "").strip()
    declared_ver = str(data.get("version") or "").strip()
    if declared_tag != tag and not tag.startswith(f"v{declared_ver}"):
        return False
    data["artifacts"] = records
    version_file.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return True


def render_markdown(
    tag: str,
    notes: list[str],
    prev_tag: str | None,
    records: list[dict[str, object]],
) -> str:
    lines: list[str] = [f"## Deck Pane {tag}", ""]

    lines.append("### 更新说明")
    lines.append("")
    if notes:
        lines.extend(notes)
    else:
        changelog = collect_git_changelog(prev_tag)
        if changelog:
            lines.extend(changelog)
        else:
            lines.append(f"- 发布正式版本 `{tag}`。")
    lines.append("")

    lines.append("### 全端产物下载指引")
    lines.append("")
    lines.append("| 适用平台与形态 | 文件名 | 大小 | 说明 |")
    lines.append("| :--- | :--- | :--- | :--- |")
    for item in records:
        note = (
            "推荐：双击直接安装，无需管理员权限"
            if str(item["name"]).endswith("-setup.exe")
            else "解压即可运行，目录内建 `data/` 可全便携"
        )
        lines.append(
            f"| {item['platform']} | `{item['name']}` | {item['sizeText']} | {note} |"
        )
    lines.append("")

    lines.append("### SHA-256 完整性校验")
    lines.append("")
    lines.append("| 文件名 | SHA-256 |")
    lines.append("| :--- | :--- |")
    for item in records:
        lines.append(f"| `{item['name']}` | `{item['sha256']}` |")
    lines.append("")
    lines.append("> 也可下载同目录下 `SHA256SUMS.txt` 执行批量校验：`certutil -hashfile <文件名> SHA256`。")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="生成 Release Notes 与回写校验哈希")
    parser.add_argument("--tag", required=True, help="发布 Tag，如 v0.1.0")
    parser.add_argument("--assets-dir", required=True, help="构建产物所在目录")
    parser.add_argument(
        "--out", default="release_notes.md", help="输出 Release Notes Markdown 路径"
    )
    parser.add_argument(
        "--version-file",
        default=str(ROOT_DIR / "version.json"),
        help="版本清单文件路径",
    )
    parser.add_argument(
        "--sync-version-file",
        action="store_true",
        help="回写 SHA-256 与体积信息至 version.json",
    )
    args = parser.parse_args()

    assets_dir = pathlib.Path(args.assets_dir)
    if not assets_dir.exists():
        print(f"[generate_release_notes] 产物目录不存在: {assets_dir}", file=sys.stderr)
        return 1

    records = collect_artifact_records(assets_dir)
    if not records:
        print(f"[generate_release_notes] 产物目录为空: {assets_dir}", file=sys.stderr)
        return 1

    write_checksums_file(assets_dir, records)

    version_file = pathlib.Path(args.version_file)
    if args.sync_version_file:
        updated = sync_version_hashes(version_file, args.tag, records)
        print(f"[generate_release_notes] Sync version.json hashes: {updated}")
        return 0

    prev_tag = find_previous_release_tag(args.tag)
    notes = read_version_notes(version_file, args.tag)
    markdown = render_markdown(args.tag, notes, prev_tag, records)
    out_path = pathlib.Path(args.out)
    out_path.write_text(markdown, encoding="utf-8")
    print(f"[generate_release_notes] 已生成 {out_path} ({len(records)} 项产物)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
