# Agent 用量监控 · 一键安装脚本（Windows）
# 用法：双击 setup.bat，或在 PowerShell 中运行：
#   powershell -ExecutionPolicy Bypass -File install.ps1
# 可选参数：
#   -SkillDest <目录>   复制 skill 到指定目录（默认自动探测 WorkBuddy / 豆包工作技能目录）
#   -NoCopy             不复制 skill（只在仓库目录内使用）
#   -NoShortcut         不创建桌面快捷方式
#   -NoCollect          跳过首次采集
param(
  [string]$SkillDest = "",
  [switch]$NoCopy,
  [switch]$NoShortcut,
  [switch]$NoCollect
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$skillSrc = Join-Path $root 'skill'
$desktopDir = Join-Path $root 'desktop'

function Say($msg, $color = 'Gray') { Write-Host $msg -ForegroundColor $color }

Say ''
Say '==============================================' 'Cyan'
Say '  Agent 用量监控 · 安装' 'Cyan'
Say '==============================================' 'Cyan'

# ---------- 1. 检查 Node.js ----------
Say '[1/5] 检查 Node.js ...'
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Say '  [×] 未检测到 Node.js。' 'Red'
  Say '      请先安装 Node.js 22 或更高版本：https://nodejs.org/en/download' 'Yellow'
  Say '      或执行：winget install OpenJS.NodeJS.LTS' 'Yellow'
  exit 1
}
$nodeVer = (& node -p "process.versions.node").Trim()
$nodeMajor = [int]($nodeVer.Split('.')[0])
if ($nodeMajor -lt 22) {
  Say "  [×] 当前 Node.js 版本为 $nodeVer，需要 22 或更高版本。" 'Red'
  Say '      下载：https://nodejs.org/en/download' 'Yellow'
  exit 1
}
Say "  [√] Node.js $nodeVer ($($nodeCmd.Source))" 'Green'

# ---------- 2. 复制 skill 到宿主技能目录（可选） ----------
Say '[2/5] 安装 skill ...'
$copiedTo = ''
if ($NoCopy) {
  Say '  已跳过（-NoCopy）'
} else {
  if (-not $SkillDest) {
    $candidates = @(
      (Join-Path $env:USERPROFILE '.workbuddy\skills'),
      (Join-Path $env:LOCALAPPDATA 'DoubaoWork\User Data\Default\.doubaowork\agent_mode\workspace\.skills')
    )
    foreach ($c in $candidates) {
      if (Test-Path -LiteralPath $c) { $SkillDest = Join-Path $c 'agent-usage-monitor'; break }
    }
  }
  if ($SkillDest) {
    New-Item -ItemType Directory -Force -Path $SkillDest | Out-Null
    Get-ChildItem -LiteralPath $skillSrc -File | ForEach-Object {
      Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $SkillDest $_.Name) -Force
    }
    $copiedTo = $SkillDest
    Say "  [√] 已复制到 $SkillDest" 'Green'
  } else {
    Say '  未检测到 WorkBuddy / 豆包工作技能目录，跳过复制（可直接在仓库目录内使用）' 'Yellow'
  }
}

# ---------- 3. 首次采集 ----------
Say '[3/5] 首次采集本机用量 ...'
$collect = Join-Path $skillSrc 'collect.mjs'
if ($NoCollect) {
  Say '  已跳过（-NoCollect）'
} else {
  & node $collect
  if ($LASTEXITCODE -ne 0) { Say '  [×] 采集失败，请查看上方报错。' 'Red' }
}

# ---------- 4. 自检 ----------
Say '[4/5] 自检 ...'
$selfcheck = Join-Path $skillSrc 'selfcheck.mjs'
if (Test-Path -LiteralPath $selfcheck) { & node $selfcheck }

# ---------- 5. 桌面快捷方式 ----------
Say '[5/5] 创建桌面快捷方式 ...'
if ($NoShortcut) {
  Say '  已跳过（-NoShortcut）'
} else {
  $vbs = Join-Path $desktopDir 'install.vbs'
  if (Test-Path -LiteralPath $vbs) {
    Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$vbs`"", '/silent' -Wait
    Say '  [√] 已创建桌面快捷方式「用量监控」' 'Green'
  } else {
    Say "  [×] 找不到 $vbs" 'Red'
  }
}

Say ''
Say '安装完成。' 'Cyan'
Say '  启动方式一：双击桌面「用量监控」快捷方式'
Say '  启动方式二：node skill\server.mjs  然后打开 http://127.0.0.1:51873/'
if ($copiedTo) { Say "  启动方式三：在宿主 Agent 里说「打开用量监控」（skill 已装到 $copiedTo）" }
Say ''