<#
.SYNOPSIS
Deck Pane 本地 Windows 构建脚本（兼容 PowerShell 5.1 与 PowerShell 7+）

.DESCRIPTION
一键完成环境检测、前置质量门禁（tsc / vitest / cargo fmt / clippy / test）、
Tauri 生产构建（NSIS 安装包 + 绿色便携 ZIP + 独立 EXE）及 SHA256 完整性校验。
底层打包与校验直接复用仓库既有 scripts/package_windows.py，不产生重复逻辑。

.EXAMPLE
.\scripts\build_local.ps1
使用默认 dev 模式：执行全套前置检查并生成 dist-dev\vX.Y.Z.<时间戳>\ 产物。

.EXAMPLE
.\scripts\build_local.ps1 -SkipChecks -OpenOutDir
跳过单元测试与 Lint，极速重新打本地包并在结束后打开产物目录。

.EXAMPLE
.\scripts\build_local.ps1 -Mode release
按 version.json 当前正式版本号打包输出到 dist-release\（同时运行 verify-ci 校验）。

.EXAMPLE
.\scripts\build_local.ps1 -CleanRelease -StopRunningApp
先清理 release 缓存并关闭正在运行的旧版 deck-pane 进程，再完整重编构建。
#>

[CmdletBinding()]
param(
    [ValidateSet("dev", "release")]
    [string]$Mode = "dev",

    [switch]$SkipChecks,

    [switch]$InstallDeps,

    [switch]$CleanRelease,

    [switch]$StopRunningApp,

    [switch]$OpenOutDir,

    [switch]$Help
)

$ErrorActionPreference = "Stop"

if ($Help) {
    Get-Help -Full $PSCommandPath
    exit 0
}

# 统一控制台与子进程输出编码为 UTF-8，避免中文日志在 Windows 下乱码
try {
    [Console]::InputEncoding = [System.Text.Encoding]::UTF8
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch {
    # 无交互控制台宿主时忽略
}
$OutputEncoding = [System.Text.Encoding]::UTF8
$env:PYTHONIOENCODING = "utf-8"
$env:RUST_BACKTRACE = "1"

$RootDir = Split-Path -Parent $PSScriptRoot
$Stopwatch = [System.Diagnostics.Stopwatch]::StartNew()

function Write-Step {
    param([string]$Message)
    Write-Host ""
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Write-Ok {
    param([string]$Message)
    Write-Host "  [OK] $Message" -ForegroundColor Green
}

function Write-Warn {
    param([string]$Message)
    Write-Host "  [WARN] $Message" -ForegroundColor Yellow
}

function Require-Command {
    param([string]$Name)
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if (-not $cmd) {
        throw "未在 PATH 中找到必需命令 '$Name'，请先安装或配置环境变量后重试。"
    }
    return $cmd
}

function Invoke-Checked {
    param(
        [string]$Label,
        [scriptblock]$Command
    )
    Write-Host "  -> 执行: $Label" -ForegroundColor Gray
    & $Command
    if ($LASTEXITCODE -ne 0) {
        throw "步骤失败（退出码 $LASTEXITCODE）：$Label"
    }
    Write-Ok "$Label"
}

Push-Location $RootDir
try {
    Write-Step "[1/5] 检查工具链、代码状态与运行进程"

    $null = Require-Command "node"
    $null = Require-Command "npm"
    $null = Require-Command "python"
    $null = Require-Command "cargo"
    $null = Require-Command "rustc"

    $nodeVer = (& node -v).Trim()
    $pyVer = (& python --version 2>&1 | Out-String).Trim()
    $rustVer = (& rustc --version).Trim()
    Write-Host "  工具链: Node $nodeVer | $pyVer | $rustVer"

    if (Get-Command git -ErrorAction SilentlyContinue) {
        $branch = (& git rev-parse --abbrev-ref HEAD 2>$null).Trim()
        $headSha = (& git rev-parse --short HEAD 2>$null).Trim()
        $dirtyLines = @(& git status --short 2>$null)
        $dirtyInfo = if ($dirtyLines.Count -gt 0) { "含 $($dirtyLines.Count) 项未提交改动" } else { "工作区干净" }
        Write-Host "  Git 状态: $branch @ $headSha ($dirtyInfo)"
    }

    $running = @(Get-Process -Name "deck-pane" -ErrorAction SilentlyContinue)
    if ($running.Count -gt 0) {
        if ($StopRunningApp) {
            Write-Warn "检测到正在运行的 deck-pane 进程 ($($running.Count) 个)，正在关闭..."
            $running | Stop-Process -Force
            Start-Sleep -Milliseconds 500
            Write-Ok "已关闭旧的 deck-pane 进程"
        } else {
            Write-Warn "检测到当前有 $($running.Count) 个 deck-pane 进程在运行；构建本身可正常完成，但安装覆盖或调试测试前建议先退出旧进程（或加 -StopRunningApp 自动关闭）。"
        }
    }

    $needInstall = $InstallDeps -or (-not (Test-Path (Join-Path $RootDir "node_modules")))
    if ($needInstall) {
        Invoke-Checked "安装前端依赖 (npm ci)" {
            npm ci --registry=https://registry.npmjs.org
        }
    } else {
        Write-Ok "已存在 node_modules（如需重装请传 -InstallDeps）"
    }

    if (-not $SkipChecks) {
        Write-Step "[2/5] 运行前端与 Rust 质量检查"
        Invoke-Checked "TypeScript 类型检查 (npx tsc --noEmit)" { npx tsc --noEmit }
        Invoke-Checked "Vitest 单元测试 (npx vitest run)" { npx vitest run }
        Invoke-Checked "Rust 格式检查 (cargo fmt --check)" {
            cargo fmt --manifest-path "src-tauri\Cargo.toml" -- --check
        }
        Invoke-Checked "Rust Clippy 检查 (cargo clippy -- -D warnings)" {
            cargo clippy --manifest-path "src-tauri\Cargo.toml" --all-targets -- -D warnings
        }
        Invoke-Checked "Rust 单元测试 (cargo test)" {
            cargo test --manifest-path "src-tauri\Cargo.toml"
        }
    } else {
        Write-Step "[2/5] 已按参数 -SkipChecks 跳过质量门禁检查"
    }

    Write-Step "[3/5] 处理缓存与版本校验 (Mode = $Mode)"
    if ($CleanRelease) {
        Invoke-Checked "清理 Release 构建缓存 (cargo clean --release)" {
            cargo clean --manifest-path "src-tauri\Cargo.toml" --release
        }
    }
    if ($Mode -eq "release") {
        Invoke-Checked "校验发布版本号一致性 (version_tool.py verify-ci)" {
            python "scripts\version_tool.py" verify-ci
        }
    } else {
        Write-Ok "开发构建模式将自动生成 vX.Y.Z.<时间戳> 产物目录"
    }

    Write-Step "[4/5] 编译前端、Tauri 主程序与 NSIS 安装包并校验"
    Invoke-Checked "执行打包脚本 (package_windows.py --mode $Mode --run-build)" {
        python "scripts\package_windows.py" --mode $Mode --run-build
    }

    Write-Step "[5/5] 构建完成汇总"
    if ($Mode -eq "release") {
        $finalOutDir = Join-Path $RootDir "dist-release"
    } else {
        $devRoot = Join-Path $RootDir "dist-dev"
        $latestDir = Get-ChildItem -Path $devRoot -Directory -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 1
        $finalOutDir = if ($latestDir) { $latestDir.FullName } else { $devRoot }
    }

    $Stopwatch.Stop()
    $elapsed = [math]::Round($Stopwatch.Elapsed.TotalSeconds, 1)
    Write-Ok "总耗时: ${elapsed}s"
    Write-Host "  产物目录: $finalOutDir" -ForegroundColor White

    if (Test-Path $finalOutDir) {
        Get-ChildItem -Path $finalOutDir -File | Sort-Object Name | ForEach-Object {
            $sizeMb = [math]::Round($_.Length / 1MB, 2)
            Write-Host ("    - {0} ({1} MB / {2:N0} bytes)" -f $_.Name, $sizeMb, $_.Length)
        }
    }

    if ($OpenOutDir -and (Test-Path $finalOutDir)) {
        Start-Process "explorer.exe" $finalOutDir
    }
} finally {
    Pop-Location
}
