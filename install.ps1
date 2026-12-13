[CmdletBinding()]
param(
  [string]$Profile = $env:DSH_PROFILE
)

$ErrorActionPreference = 'Stop'
$PluginId = 'dsh-QingLanPierce'
$Source = $PSScriptRoot

function W($msg, $color = 'Cyan') { Write-Host $msg -ForegroundColor $color }
function Ok($msg) { Write-Host "    [OK] $msg" -ForegroundColor Green }
function Warn($msg) { Write-Host "    [!] $msg" -ForegroundColor Yellow }
function Err($msg) { Write-Host "    [X] $msg" -ForegroundColor Red }

W "`n==== QingLan 破甲中枢 安装 ===="

$dshRoot = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$profilesRoot = Join-Path $dshRoot 'profiles'

if (-not (Test-Path $profilesRoot)) { Err "找不到 $profilesRoot，请先安装并至少启动过一次 DeepSeek Harness"; exit 1 }

$profileDir = $null
if ($Profile) {
  $candidate = Join-Path $profilesRoot $Profile
  if (Test-Path (Join-Path $candidate 'package.json')) { $profileDir = $candidate }
}
if (-not $profileDir) {
  foreach ($name in @('desktop', 'web', 'default')) {
    $candidate = Join-Path $profilesRoot $name
    if (Test-Path (Join-Path $candidate 'package.json')) { $profileDir = $candidate; break }
  }
}
if (-not $profileDir) { Err "未找到可用 profile（$profilesRoot 下没有含 package.json 的目录）"; exit 1 }
$profileName = Split-Path $profileDir -Leaf
Ok "profile：$profileDir"

$pluginsDir = Join-Path $dshRoot 'plugins'
$destDir = Join-Path $pluginsDir $PluginId
New-Item -ItemType Directory -Force -Path $pluginsDir | Out-Null

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

if (Test-Path $destDir) {
  $backup = "$destDir.bak-$stamp"
  Warn "已存在旧版，备份到 $backup"
  Move-Item -LiteralPath $destDir -Destination $backup -Force
}
# 安装内容 = package.json.files 展开 + 三个固定条目 —— 与 scripts/build.mjs 同一份口径。
# 用白名单而不是黑名单：黑名单每加一个文件就要改三处（build.mjs / install.ps1 / install.sh），
# 白名单只要 package.json.files 对，三处就永远对得上。这一条修的是「装完目录里多 11 份 CHANGELOG、
# 且装出来的东西和发出去的 zip 不是同一批文件」。
$pkgManifest = Get-Content (Join-Path $Source 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$packEntries = @($pkgManifest.files) + @('package.json', '.gitattributes', '.gitignore')
New-Item -ItemType Directory -Force -Path $destDir | Out-Null
$copied = 0
foreach ($entry in $packEntries) {
  $srcPath = Join-Path $Source $entry
  if (-not (Test-Path -LiteralPath $srcPath)) { Warn "清单里列了但源里没有：$entry"; continue }
  if ((Get-Item -LiteralPath $srcPath).PSIsContainer) {
    robocopy $srcPath (Join-Path $destDir $entry) /MIR /XF *.bak-* /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { Err "复制失败（robocopy 退出码 $LASTEXITCODE）：$entry"; exit 1 }
  } else {
    Copy-Item -LiteralPath $srcPath -Destination (Join-Path $destDir $entry) -Force
  }
  $copied += 1
}
Ok "插件已就位：$destDir（$copied 个清单条目）"

# 记录本次安装用的 profile。卸载脚本靠它定位目标 —— 只按目录名猜会出事：
# 插件装进 web、机器上又有 desktop 时，猜出来的 desktop 会被清，真正的 web
# 依赖悬空，而插件目录照样被删，两边都不干净。
$dataDir = Join-Path $dshRoot $PluginId
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$installRecord = [pscustomobject]@{
  profile    = $profileName
  profileDir = $profileDir
  script     = 'install.ps1'
  at         = (Get-Date).ToUniversalTime().ToString('o')
}
[System.IO.File]::WriteAllText(
  (Join-Path $dataDir 'install-profile.json'),
  (($installRecord | ConvertTo-Json -Depth 4) + "`n"),
  (New-Object System.Text.UTF8Encoding($false))
)
Ok "已记录安装 profile：$profileName（卸载时自动读取，无需再传 -Profile）"

$pkgPath = Join-Path $profileDir 'package.json'
$patchPath = Join-Path $profileDir 'cordis.patch.yml'
Copy-Item $pkgPath "$pkgPath.bak-$stamp" -Force
if (Test-Path $patchPath) { Copy-Item $patchPath "$patchPath.bak-$stamp" -Force }
Ok "profile 配置已备份（时间戳 $stamp）"

# 必须显式 -Encoding UTF8：package.json 按 R-20 不带 BOM，而 Windows PowerShell 5.1 的
# Get-Content -Raw 默认按系统 ANSI 解码，中文 description 会被解成乱码，ConvertFrom-Json 直接抛。
$pkg = Get-Content $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $pkg.dependencies) { $pkg | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{}) }

# 依赖已存在时**不能沉默跳过**：
#   装 0.5.0-rc.1、依赖仍钉在 0.4.0 的 tgz 上 —— 目录里是新版，实际跑的是旧版，
#   而且脚本退出码 0、屏幕上还印着 OK。0.5.1 的 A 级缺陷就是这么来的。
# 退出码约定：0 一致 / 3 漂移（装完了但不是这一版）/ 其他 硬失败。
$depSpec = $null
foreach ($p in $pkg.dependencies.PSObject.Properties) { if ($p.Name -eq $PluginId) { $depSpec = [string]$p.Value } }
$wantVersion = (Get-Content (Join-Path $destDir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$drift = $false

if (-not $depSpec) {
  $pkg.dependencies | Add-Member -NotePropertyName $PluginId -NotePropertyValue ('file:../../plugins/' + $PluginId) -Force
  Ok "已写入依赖 $PluginId -> file:../../plugins/$PluginId"
} else {
  $haveVersion = $null
  $where = $depSpec
  if ($depSpec -match '^(file|link):(.+)$') {
    $where = $Matches[2]
    if (-not [System.IO.Path]::IsPathRooted($where)) { $where = Join-Path $profileDir $where }
    if ($where -match '\.(tgz|tar\.gz)$') {
      # 归档包读不到内部版本，用文件名里的版本号做判据
      $haveVersion = if ($where.Contains($wantVersion)) { $wantVersion } else { "（tgz 文件名不含 $wantVersion）" }
    } else {
      $pj = Join-Path $where 'package.json'
      if (Test-Path $pj) { $haveVersion = (Get-Content $pj -Raw -Encoding UTF8 | ConvertFrom-Json).version }
    }
  } else {
    $pj = Join-Path (Join-Path $profileDir 'node_modules') (Join-Path $PluginId 'package.json')
    if (Test-Path $pj) { $haveVersion = (Get-Content $pj -Raw -Encoding UTF8 | ConvertFrom-Json).version }
  }

  if ($haveVersion -eq $wantVersion) {
    Ok "依赖已存在且版本一致：$PluginId @ $haveVersion"
  } else {
    $drift = $true
    Err "依赖已存在，但指向的不是本次安装的版本"
    Warn "  依赖写法 : $depSpec"
    Warn "  依赖指向 : $where"
    Warn ("  解析版本 : " + $(if ($null -eq $haveVersion) { '读不到' } else { $haveVersion }))
    Warn "  本次安装 : $wantVersion"
  }
}

if ($profileName -eq 'desktop') {
  Warn "desktop profile 的 bundles 由桌面版应用自己管理，脚本不写入（写进去也会被应用覆盖）"
} else {
  $bundles = @($pkg.dsh.profile.bundles)
  if ($bundles -notcontains $PluginId) {
    $bundles += $PluginId
    $pkg.dsh.profile.bundles = $bundles
    Ok "已追加 bundle：$PluginId"
  } else { Warn "bundle 已存在，跳过" }
}

# Set-Content -Encoding UTF8 在 Windows PowerShell 5.1 会写出 BOM，而宿主的 profile
# 解析是裸 JSON.parse（不剥 BOM），带 BOM 会让 DSH 下次启动直接报 manifest 解析失败。
# 用 .NET 的 UTF8Encoding($false) 明确写无 BOM。
[System.IO.File]::WriteAllText($pkgPath, (($pkg | ConvertTo-Json -Depth 12) + "`n"), (New-Object System.Text.UTF8Encoding($false)))

if ($drift) {
  W ""
  Warn "文件已就位，但依赖指向的不是 $destDir 里的这一版。"
  Warn "照这样启动，你会以为装上了新版，实际跑的仍是依赖指向的旧版。两条路："
  Warn "  A. 把 $pkgPath 里的 $PluginId 改成 file:../../plugins/$PluginId（指向本次安装目录）"
  Warn "  B. 删掉 $pkgPath 里的 $PluginId 这一条，再重跑本脚本"
  Warn "改完执行：dsh plugin --profile $profileName install，然后完全退出并重启"
  exit 3
}

W "`n文件已就位。接下来【二选一】完成装载（本脚本不调用 pnpm，避免转发器递归）："
W "  A. 打开 DeepSeek Harness → 插件管理器 → 安装/启用 $PluginId（桌面版推荐）"
W "  B. 命令行完成依赖安装："
W "       dsh plugin --profile $profileName install"
W ""
W "完成后完全退出并重启 DeepSeek Harness。"
W "卸载：$PSScriptRoot\uninstall.ps1"
