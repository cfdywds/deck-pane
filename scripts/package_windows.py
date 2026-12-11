"""Deck Pane Windows 产物整理与校验脚本（兼容正式 Release 与本地 4 段开发调试构建）。"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import pathlib
import shutil
import subprocess
import sys
import zipfile

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
RELEASE_DIR = ROOT_DIR / "src-tauri" / "target" / "release"
NSIS_DIR = RELEASE_DIR / "bundle" / "nsis"
PLUGINS_DIR = RELEASE_DIR / "bundled"
PLUGINS_SRC_DIR = ROOT_DIR / "bundled-plugins"
APP_ICON_SRC = ROOT_DIR / "src-tauri" / "icons" / "icon.ico"
MIN_ARTIFACT_BYTES = 1_000_000


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def find_nsis_installer() -> pathlib.Path:
    candidates = sorted(
        NSIS_DIR.glob("*_x64-setup.exe"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not candidates:
        raise FileNotFoundError(
            f"未在 {NSIS_DIR} 找到 NSIS 安装包（请先运行 npm run tauri build）"
        )
    return candidates[0]


def copy_plugins_tree(dest_plugins: pathlib.Path) -> list[str]:
    """收集构建输出的插件目录或源码插件目录到便携包。"""
    source_root = PLUGINS_DIR if PLUGINS_DIR.exists() else PLUGINS_SRC_DIR
    if not source_root.exists():
        raise FileNotFoundError(f"未找到插件资源目录: {source_root}")

    if dest_plugins.exists():
        shutil.rmtree(dest_plugins)
    dest_plugins.mkdir(parents=True, exist_ok=True)

    plugin_manifests: list[str] = []
    for entry in sorted(source_root.iterdir()):
        if not entry.is_dir() or entry.name.startswith("."):
            continue
        target_dir = dest_plugins / entry.name
        shutil.copytree(
            entry,
            target_dir,
            ignore=shutil.ignore_patterns(".git", "node_modules", "*.log"),
        )
        manifest = target_dir / "manifest.json"
        if manifest.exists():
            plugin_manifests.append(f"bundled/{entry.name}/manifest.json")
    return plugin_manifests


def build_portable_zip(tag: str, zip_path: pathlib.Path) -> list[str]:
    exe_path = RELEASE_DIR / "deck-pane.exe"
    if not exe_path.exists():
        raise FileNotFoundError(f"未找到可执行文件: {exe_path}")

    staging = zip_path.parent / f"_portable_stage_{tag}"
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True, exist_ok=True)

    try:
        shutil.copy2(exe_path, staging / "deck-pane.exe")

        icons_dir = staging / "icons"
        icons_dir.mkdir(parents=True, exist_ok=True)
        built_icon = RELEASE_DIR / "icons" / "app-v2.ico"
        icon_source = built_icon if built_icon.exists() else APP_ICON_SRC
        if not icon_source.exists():
            raise FileNotFoundError(f"未找到应用图标文件: {icon_source}")
        shutil.copy2(icon_source, icons_dir / "app-v2.ico")

        plugin_manifests = copy_plugins_tree(staging / "bundled")

        readme_text = (
            f"Deck Pane {tag} (Windows x64 便携版)\n"
            "=====================================\n"
            "1. 直接双击 deck-pane.exe 即可运行（不写系统安装目录）。\n"
            "2. 随应用分发的内置插件在 bundled\\ 目录；"
            "自己装的插件放 plugins\\ 目录（市场 / npm / 手动三种方式都落在这里）。\n"
            "3. 如需完全便携存储，请在本目录手动新建 data 文件夹（./data/），"
            "配置、随笔与加密保险箱会自动落入该目录；否则默认存入 %APPDATA%\\deck-pane。\n"
            "4. 系统托盘图标支持随时退出程序、开关双态抽屉或还原桌面图标。\n"
        )
        (staging / "PORTABLE-README.txt").write_text(
            readme_text, encoding="utf-8"
        )

        if zip_path.exists():
            zip_path.unlink()
        with zipfile.ZipFile(
            zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6
        ) as zf:
            for item in sorted(staging.rglob("*")):
                if item.is_file():
                    zf.write(item, item.relative_to(staging).as_posix())
        return plugin_manifests
    finally:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)


def verify_artifacts(
    setup_exe: pathlib.Path,
    portable_zip: pathlib.Path,
    expected_manifests: list[str],
) -> None:
    """校验产物体积、完整性与便携包内关键文件。"""
    for artifact in (setup_exe, portable_zip):
        if not artifact.exists():
            raise FileNotFoundError(f"缺少期望产物: {artifact}")
        size = artifact.stat().st_size
        if size < MIN_ARTIFACT_BYTES:
            raise ValueError(
                f"产物体积过小（{artifact.name}: {size} bytes < {MIN_ARTIFACT_BYTES}）"
            )

    with zipfile.ZipFile(portable_zip, "r") as zf:
        corrupted = zf.testzip()
        if corrupted is not None:
            raise ValueError(f"便携 ZIP 校验损坏条目: {corrupted}")
        names = set(zf.namelist())

    required = {
        "deck-pane.exe",
        "icons/app-v2.ico",
        "PORTABLE-README.txt",
        *expected_manifests,
    }
    missing = sorted(required - names)
    if missing:
        raise ValueError(f"便携 ZIP 缺少关键文件: {missing}")


def write_checksums(out_dir: pathlib.Path, files: list[pathlib.Path]) -> pathlib.Path:
    lines = [f"{sha256_file(path)}  {path.name}" for path in files]
    sum_path = out_dir / "SHA256SUMS.txt"
    sum_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return sum_path


def resolve_dev_tag() -> str:
    pkg = json.loads((ROOT_DIR / "package.json").read_text(encoding="utf-8"))
    base_ver = str(pkg["version"])
    stamp = dt.datetime.now().strftime("%Y%m%d%H%M")
    candidate = f"v{base_ver}.{stamp}"
    if (ROOT_DIR / "dist-dev" / candidate).exists():
        candidate = f"v{base_ver}.{dt.datetime.now().strftime('%Y%m%d%H%M%S')}"
    return candidate


def main() -> int:
    parser = argparse.ArgumentParser(description="整理与校验 Deck Pane Windows 产物")
    parser.add_argument(
        "--mode",
        choices=("release", "dev"),
        default="release",
        help="release 使用 vX.Y.Z，dev 自动递增第 4 位时间戳 vX.Y.Z.<ts>",
    )
    parser.add_argument("--tag", default=None, help="显式指定标签")
    parser.add_argument(
        "--out-dir",
        default=None,
        help="输出目录（默认 release -> dist-release，dev -> dist-dev/<tag>）",
    )
    parser.add_argument(
        "--run-build",
        action="store_true",
        help="先执行 npm run tauri build 再打包整理（供本地开发构建使用）",
    )
    args = parser.parse_args()

    try:
        tag = args.tag.strip() if args.tag else None
        if not tag:
            if args.mode == "dev":
                tag = resolve_dev_tag()
            else:
                vfile = ROOT_DIR / "version.json"
                vdata = json.loads(vfile.read_text(encoding="utf-8"))
                tag = str(vdata["tag"])

        if args.run_build:
            npm_exe = shutil.which("npm.cmd") or shutil.which("npm") or "npm"
            print(f"[package_windows] 开始本地构建 ({tag})...")
            subprocess.run([npm_exe, "run", "tauri", "build"], cwd=ROOT_DIR, check=True)

        out_dir = (
            pathlib.Path(args.out_dir)
            if args.out_dir
            else (
                ROOT_DIR / "dist-dev" / tag
                if args.mode == "dev"
                else ROOT_DIR / "dist-release"
            )
        )
        out_dir.mkdir(parents=True, exist_ok=True)

        nsis_src = find_nsis_installer()
        setup_dest = out_dir / f"DeckPane-{tag}-windows-x64-setup.exe"
        shutil.copy2(nsis_src, setup_dest)

        portable_dest = out_dir / f"DeckPane-{tag}-windows-x64-portable.zip"
        expected_manifests = build_portable_zip(tag, portable_dest)
        verify_artifacts(setup_dest, portable_dest, expected_manifests)

        produced = [setup_dest, portable_dest]
        if args.mode == "dev":
            exe_copy = out_dir / f"DeckPane-{tag}-windows-x64.exe"
            shutil.copy2(RELEASE_DIR / "deck-pane.exe", exe_copy)
            produced.append(exe_copy)
            build_info = {
                "devTag": tag,
                "builtAt": dt.datetime.now().isoformat(timespec="seconds"),
                "artifacts": [p.name for p in produced],
            }
            (out_dir / "build-info.json").write_text(
                json.dumps(build_info, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )

        checksum_file = write_checksums(out_dir, produced)
        print(f"[package_windows] 打包与校验完成 ({tag}):")
        for p in [*produced, checksum_file]:
            print(f"  - {p} ({p.stat().st_size:,} bytes)")
        return 0
    except Exception as exc:
        print(f"[package_windows] 错误: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
