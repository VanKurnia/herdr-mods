# The mirror of sync-from-live.ps1: installs the paths the repos own INTO the live Herdr home.
#
# sync-from-live.ps1 answers "the home changed, what does the repo need?". This answers the other
# question: "the repo changed (or a fresh clone exists), what does the home need?" — one tool, one
# config (sync.json lists the repos and the paths each owns), both directions.
#
# It copies, it never links: the Herdr loaders do not follow a linked path, so a symlinked mod, icon
# or backdrop silently fails to load.
#
# It never deletes. A file the home has but the repo does not is reported, not removed: removing a
# mod is a decision for the person, not for this tool.
#
# Config files travel the other way round here: a tracked template (mods-config/shell.example.json)
# seeds the live file only when the live file is ABSENT, so a fresh machine gets a working default
# and an existing personal config is never overwritten. Only entries marked "seed": true are seeded —
# a template's reset values are often a DIFFERENT behaviour than the mod's own default (floating-gif's
# template is on:false, its default is on), so seeding is opt-in, per entry. -NoSeed turns it off.
#
# `rewrite` entries in sync.json exist to scrub machine-specific values on the way out; there is no
# inverse, so they are reported and skipped.
#
# Usage:
#   pwsh -File tools/install-into-live.ps1                  # every repo in sync.json
#   pwsh -File tools/install-into-live.ps1 -Repo herdr-mods # one repo
#   pwsh -File tools/install-into-live.ps1 -DryRun          # list, copy nothing
#   -Config and -HerdrHome override what sync.json says.

param(
  [string]$Repo = 'all',
  [string]$Config = '',
  [string]$HerdrHome = '',
  [switch]$DryRun,
  [switch]$NoSeed
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (!$Config) {
  $Config = Join-Path $root 'sync.json'
  if (!(Test-Path -LiteralPath $Config)) {
    # The per-machine config is gitignored; the tracked example is the same shape.
    $Config = Join-Path $root 'sync.example.json'
    Write-Host 'using sync.example.json (copy it to sync.json to set this machine''s paths)'
  }
}
if (!(Test-Path -LiteralPath $Config)) { throw "config not found: $Config" }
$cfg = Get-Content -LiteralPath $Config -Raw | ConvertFrom-Json

function Expand-Path([string]$p) {
  if (!$p) { return $null }
  [IO.Path]::GetFullPath(($p -replace '^~', $env:USERPROFILE))
}

if (!$HerdrHome) { $HerdrHome = $cfg.herdrHome }
$HerdrHome = Expand-Path $HerdrHome
if (!$HerdrHome -or !(Test-Path -LiteralPath $HerdrHome)) { throw "Herdr home not found: $HerdrHome" }

# A glob ('*.error', '**/vendor/**') to an anchored regex; '**' crosses folders, '*' does not.
function Glob-Regex([string]$glob) {
  $g = ($glob -replace '\\', '/') -replace '/+$', ''
  $sb = [Text.StringBuilder]::new('^')
  for ($i = 0; $i -lt $g.Length; $i++) {
    $c = $g[$i]
    if ($c -eq '*' -and $i + 1 -lt $g.Length -and $g[$i + 1] -eq '*') {
      [void]$sb.Append('.*'); $i++
      if ($i + 1 -lt $g.Length -and $g[$i + 1] -eq '/') { $i++ }
      continue
    }
    switch ($c) {
      '*' { [void]$sb.Append('[^/]*') }
      '?' { [void]$sb.Append('[^/]') }
      default { [void]$sb.Append([regex]::Escape([string]$c)) }
    }
  }
  [void]$sb.Append('$')
  [regex]::new($sb.ToString(), 'IgnoreCase')
}

function Same-File([string]$a, [string]$b) {
  if (!(Test-Path -LiteralPath $b)) { return $false }
  if ((Get-Item -LiteralPath $a).Length -ne (Get-Item -LiteralPath $b).Length) { return $false }
  (Get-FileHash -LiteralPath $a -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $b -Algorithm SHA256).Hash
}

# Every mod declares its dependencies in a requirements.txt beside its code; they install into one
# shared vendor/ in the home. Same block as sync-from-live.ps1, so both directions converge on one
# dependency set.
function Install-ModDeps {
  $manifests = @(Get-ChildItem (Join-Path $HerdrHome 'mods') -Recurse -File -Filter 'requirements.txt' -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch '\\vendor\\|\\node_modules\\|\\__pycache__\\' } | Sort-Object FullName)
  if (!$manifests) { return }
  $wanted = foreach ($file in $manifests) {
    Get-Content $file | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -notmatch '^#' }
  }
  $union = (@($wanted) | Sort-Object -Unique) -join "`n"
  if (!$union) { return }

  $vendor = Join-Path $HerdrHome 'vendor'
  $python = (Get-Command python.exe -ErrorAction SilentlyContinue).Source
  if (!$python) { Write-Warning 'mod deps: no python.exe on PATH, so the manifests were not installed'; return }
  $stamp = "$python`n$union"
  $stampPath = Join-Path $vendor '.requirements'
  if ((Test-Path $stampPath) -and ((Get-Content $stampPath -Raw).Trim() -eq $stamp.Trim())) { return }

  Write-Host "installing mod dependencies into $vendor"
  New-Item -ItemType Directory -Force -Path $vendor | Out-Null
  $list = Join-Path ([IO.Path]::GetTempPath()) "herdr-mod-deps-$PID.txt"
  try {
    Set-Content -Path $list -Value $union -Encoding utf8
    & $python -m pip install --no-input --no-warn-script-location --disable-pip-version-check --upgrade --target $vendor -r $list
    if ($LASTEXITCODE -ne 0) {
      Write-Warning "mod deps: pip exited $LASTEXITCODE, so the mods that need them stay offline; no stamp written"
      return
    }
    Set-Content -Path $stampPath -Value $stamp -Encoding utf8
  } finally {
    Remove-Item $list -Force -ErrorAction SilentlyContinue
  }
}

$repos = $cfg.repos
$names = @($repos.PSObject.Properties.Name)
if ($Repo -ne 'all') {
  if ($names -notcontains $Repo) { throw "unknown repo '$Repo' in $Config (have: $($names -join ', '))" }
  $names = @($Repo)
}

$totalChanged = 0
foreach ($name in $names) {
  $entry = $repos.$name
  $src = if (!$entry.path -or $entry.path -eq '.') { $root } else { Expand-Path (Join-Path $root $entry.path) }
  if (!(Test-Path -LiteralPath $src)) { Write-Warning "${name}: repo not found at $src, skipped"; continue }

  $excludes = @(@($entry.exclude) | Where-Object { $_ } | ForEach-Object { Glob-Regex $_ })
  $changed = [Collections.Generic.List[string]]::new()
  $extra = [Collections.Generic.List[string]]::new()

  foreach ($inc in @($entry.include)) {
    $rel = if ($inc -is [string]) { $inc } else { $inc.path }
    $filters = @(if ($inc -isnot [string] -and $inc.files) { @($inc.files) } else { @() })
    $srcPath = Join-Path $src $rel
    if (!(Test-Path -LiteralPath $srcPath)) { continue }
    $isDir = (Get-Item -LiteralPath $srcPath -Force).PSIsContainer
    $files = if ($isDir) { Get-ChildItem -LiteralPath $srcPath -Recurse -File -Force } else { @(Get-Item -LiteralPath $srcPath) }

    foreach ($f in $files) {
      $relFile = if ($isDir) { $f.FullName.Substring($srcPath.Length).TrimStart('\', '/') } else { '' }
      if ($filters.Count -gt 0 -and !($filters | Where-Object { $f.Name -like $_ })) { continue }
      $repoRel = if ($isDir) { "$rel/$($relFile -replace '\\', '/')" } else { $rel }
      if ($excludes | Where-Object { $_.IsMatch($repoRel) }) { continue }

      $target = Join-Path $HerdrHome $repoRel
      if (Same-File $f.FullName $target) { continue }
      $mark = if (Test-Path -LiteralPath $target) { '~' } else { '+' }
      $changed.Add("$mark $repoRel")
      if (!$DryRun) {
        $dir = Split-Path $target -Parent
        if (!(Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
        Copy-Item -LiteralPath $f.FullName -Destination $target -Force
      }
    }
  }

  # A file the home has but the repo never carries: reported, never touched.
  foreach ($inc in @($entry.include)) {
    $rel = if ($inc -is [string]) { $inc } else { $inc.path }
    if (!(Test-Path -LiteralPath (Join-Path $HerdrHome $rel))) { continue }
    $isDir = (Get-Item -LiteralPath (Join-Path $HerdrHome $rel) -Force).PSIsContainer
    if (!$isDir) { continue }
    Get-ChildItem -LiteralPath (Join-Path $HerdrHome $rel) -Recurse -File -Force | ForEach-Object {
      $homeRel = "$rel/$($_.FullName.Substring((Join-Path $HerdrHome $rel).Length).TrimStart('\', '/') -replace '\\', '/')"
      if ($excludes | Where-Object { $_.IsMatch($homeRel) }) { return }
      $repoFile = Join-Path $src $homeRel
      if (!(Test-Path -LiteralPath $repoFile)) { $extra.Add("- $homeRel") }
    }
  }

  # An entry marked "seed": true seeds a missing live config; it never overwrites one.
  if (!$NoSeed) {
    foreach ($c in @($entry.config)) {
      if (!$c -or !$c.from -or !$c.to -or $c.seed -ne $true) { continue }
      $liveFile = Join-Path $HerdrHome $c.from
      if (Test-Path -LiteralPath $liveFile) { continue }
      $tpl = Join-Path $src $c.to
      if (!(Test-Path -LiteralPath $tpl)) { continue }
      $changed.Add("> $($c.from) (seeded from $($c.to))")
      if (!$DryRun) {
        $dir = Split-Path $liveFile -Parent
        if (!(Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
        Copy-Item -LiteralPath $tpl -Destination $liveFile -Force
      }
    }
  }

  foreach ($r in @($entry.rewrite)) {
    if ($r) { Write-Host "${name}: rewrite of $($r.file) is sync-only, skipped on install" }
  }

  if ($entry.pythonDeps -and !$DryRun) { Install-ModDeps }

  $totalChanged += $changed.Count
  Write-Host "${name}: $($changed.Count) to install"
  $changed | ForEach-Object { Write-Host "  $_" }
  if ($extra.Count) {
    Write-Host "${name}: $($extra.Count) in the home but not in the repo (left alone)"
    $extra | ForEach-Object { Write-Host "  $_" }
  }
}

if ($DryRun) { Write-Host "dry run: $totalChanged would change" }
