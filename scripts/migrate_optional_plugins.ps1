# 把三个 Optional 官方插件从宿主目录迁到插件市场（删除宿主副本）
#
# 顺序不变量（踩过坑）：**先确认 npm 上确实发布了这些包，再删宿主目录**。
# 反过来会出现"卡片变成空占位、市场里又装不到"的坏中间态，所以本脚本把这条检查写进代码：
# 默认只做预检（dry-run），必须显式 -Apply 且全部包已发布才会真的删除。
#
# 用法：
#   pwsh scripts/migrate_optional_plugins.ps1            # 预检，什么都不删
#   pwsh scripts/migrate_optional_plugins.ps1 -Apply     # 真的删（发布后的第二步）

[CmdletBinding()]
param(
    [switch]$Apply,
    # 包名 → 期望发布的版本；改成 $null 表示"只要 registry 上有任意版本即可"
    [hashtable]$ExpectedVersions = @{
        '@deckpane/plugin-commands'         = '1.0.0'
        '@deckpane/plugin-clipboard'        = '1.0.0'
        '@deckpane/plugin-monitor-pomodoro' = '1.0.0'
    }
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$pluginsRoot = Join-Path $repoRoot 'bundled-plugins'

# plugin id → 要删除的宿主目录名
$migrations = @(
    @{ Id = 'builtin.commands';          Package = '@deckpane/plugin-commands' }
    @{ Id = 'builtin.clipboard';         Package = '@deckpane/plugin-clipboard' }
    @{ Id = 'builtin.monitor-pomodoro';  Package = '@deckpane/plugin-monitor-pomodoro' }
)

function Get-PublishedVersion {
    param([string]$Name, [string]$KnownVersion)
    $encoded = $Name.Replace('/', '%2f')
    try {
        $response = Invoke-WebRequest -Uri ('https://registry.npmjs.org/' + $encoded) -UseBasicParsing -TimeoutSec 15
        $document = $response.Content | ConvertFrom-Json
        return $document.'dist-tags'.latest
    } catch {
        # 新包首发时包文档会被 CDN 缓存住 404，但单版本接口已经可查：
        # 用已知版本再确认一次，避免把"已发布"误判成"未发布"。
        if (-not $KnownVersion) { return $null }
        try {
            $single = Invoke-WebRequest -Uri ('https://registry.npmjs.org/' + $encoded + '/' + $KnownVersion) -UseBasicParsing -TimeoutSec 15
            $manifest = $single.Content | ConvertFrom-Json
            if ($manifest.version) { return $manifest.version }
            return $null
        } catch {
            return $null
        }
    }
}

Write-Host ("宿主插件目录：{0}" -f $pluginsRoot)
Write-Host ("模式：{0}" -f $(if ($Apply) { 'APPLY（会删除）' } else { '预检（不删除）' }))
Write-Host ''

$blocked = @()
$ready = @()
foreach ($item in $migrations) {
    $dir = Join-Path $pluginsRoot $item.Id
    $exists = Test-Path $dir
    $expected = if ($ExpectedVersions.ContainsKey($item.Package)) { $ExpectedVersions[$item.Package] } else { $null }
    $latest = Get-PublishedVersion -Name $item.Package -KnownVersion $expected

    $status = if (-not $latest) {
        $blocked += $item.Package
        '未发布'
    } elseif ($expected -and $latest -ne $expected) {
        $blocked += $item.Package
        "已发布但版本是 $latest（期望 $expected）"
    } else {
        $ready += $item
        "已发布 $latest"
    }

    $dirStatus = if ($exists) { '宿主副本存在' } else { '宿主副本已不在' }
    Write-Host ("  {0,-26} {1,-22} {2}" -f $item.Id, $status, $dirStatus)
}

Write-Host ''
if ($blocked.Count -gt 0) {
    Write-Host ("阻塞：还有 {0} 个包没在 registry 上就绪 —— {1}" -f $blocked.Count, ($blocked -join ', ')) -ForegroundColor Yellow
    Write-Host '先跑：cd ..\deck-pane-plugins; npm run publish:changed -- --yes'
    Write-Host '（预检到此结束，不会删除任何目录）'
    exit 1
}

if (-not $Apply) {
    Write-Host '预检通过：所有包都已发布，可以加 -Apply 执行删除。' -ForegroundColor Green
    Write-Host '删除后会提示你跑：cargo test --lib 与 npx vitest run'
    exit 0
}

foreach ($item in $ready) {
    $dir = Join-Path $pluginsRoot $item.Id
    if (Test-Path $dir) {
        $resolved = (Resolve-Path -LiteralPath $dir).Path
        # 防手滑：只删 bundled-plugins/ 下的三层以内目录
        if (-not $resolved.StartsWith($pluginsRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "拒绝删除插件目录之外的路径：$resolved"
        }
        Remove-Item -LiteralPath $resolved -Recurse -Force
        Write-Host ("  已删除 {0}" -f $resolved) -ForegroundColor Green
    }
}

Write-Host ''
Write-Host '下一步（顺序别颠倒）：'
Write-Host '  1) 宿主仓：cargo test --manifest-path src-tauri\Cargo.toml --lib ；npx vitest run'
Write-Host '  2) 插件库：node scripts/generate-index.mjs  （三个包会开始出现在市场索引里）'
Write-Host '  3) 真机跑一遍 docs/handoffs/plugin-market-verify.md'
