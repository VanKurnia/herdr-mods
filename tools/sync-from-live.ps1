# One sync tool for every repo that owns part of the live Herdr home.
#
# The Herdr home (~/.config/herdr-app) is the source of truth: edit there, then commit in the repo
# that owns those paths. This script reads sync.json — the repos, and the paths each one owns — and
# copies only what changed, so one tool serves every repo and a machine with different checkout
# locations only needs the paths in that file.
#
# Copies instead of symlinks: Herdr's asset loader does not follow a linked path, so a linked mod,
# icon or backdrop silently fails to load.
#
# Usage:
#   pwsh -File tools/sync-from-live.ps1                    # every repo in sync.json
#   pwsh -File tools/sync-from-live.ps1 -Repo herdr-van    # one repo
#   pwsh -File tools/sync-from-live.ps1 -DryRun            # list changes, copy nothing
#   -Config and -HerdrHome override what sync.json says.

param(
  [string]$Repo = 'all',
  [string]$Config = '',
  [string]$HerdrHome = '',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (!$Config) {
  $Config = Join-Path $root 'sync.json'
  if (!(Test-Path -LiteralPath $Config)) {
    # The per-machine config is gitignored; the tracked example is the same shape, so a fresh clone
    # runs before anyone edits a path.
    $Config = Join-Path $root 'sync.example.json'
    Write-Host "using sync.example.json (copy it to sync.json to set this machine's paths)"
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

# A reset block merged over the live document. An object merges key by key; an EMPTY object or array
# clears its key (that is how a container of personal values is emptied, not merged); anything else
# replaces. Both sides are hashtables (see the call site), so a missing key simply gets reset.
function Merge-Reset($target, $reset) {
  foreach ($k in @($reset.Keys)) {
    $rv = $reset[$k]
    if ($rv -is [hashtable] -and $rv.Count -eq 0) { $target[$k] = @{}; continue }
    if ($rv -is [array] -and $rv.Count -eq 0) { $target[$k] = @(); continue }
    if ($rv -is [hashtable] -and $target[$k] -is [hashtable]) { Merge-Reset $target[$k] $rv }
    else { $target[$k] = $rv }
  }
}

# Every mod declares its dependencies in a requirements.txt beside its code; they install into one
# shared vendor/ in the home, which each Python entry point puts on sys.path. The manifests are found
# recursively, so a new Python mod needs no edit here — only its manifest.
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
  $dest = if (!$entry.path -or $entry.path -eq '.') { $root } else { Expand-Path (Join-Path $root $entry.path) }
  if (!(Test-Path -LiteralPath $dest)) { Write-Warning "${name}: repo not found at $dest, skipped"; continue }

  $excludes = @(@($entry.exclude) | Where-Object { $_ } | ForEach-Object { Glob-Regex $_ })
  $changed = [Collections.Generic.List[string]]::new()
  $extra = [Collections.Generic.List[string]]::new()

  foreach ($inc in @($entry.include)) {
    $rel = if ($inc -is [string]) { $inc } else { $inc.path }
    $filters = @(if ($inc -isnot [string] -and $inc.files) { @($inc.files) } else { @() })
    $srcPath = Join-Path $HerdrHome $rel
    if (!(Test-Path -LiteralPath $srcPath)) { continue }
    $isDir = (Get-Item -LiteralPath $srcPath -Force).PSIsContainer
    $files = if ($isDir) { Get-ChildItem -LiteralPath $srcPath -Recurse -File -Force } else { @(Get-Item -LiteralPath $srcPath) }

    foreach ($f in $files) {
      $relFile = if ($isDir) { $f.FullName.Substring($srcPath.Length).TrimStart('\', '/') } else { '' }
      if ($filters.Count -gt 0 -and !($filters | Where-Object { $f.Name -like $_ })) { continue }
      $repoRel = if ($isDir) { "$rel/$($relFile -replace '\\', '/')" } else { $rel }
      if ($excludes | Where-Object { $_.IsMatch($repoRel) }) { continue }

      $target = if ($isDir) { Join-Path (Join-Path $dest $rel) $relFile } else { Join-Path $dest $rel }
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

  # Files the repo carries that the home no longer has. Reported, never deleted: the home decides,
  # and a deletion there is a decision this tool must not make for the person.
  foreach ($inc in @($entry.include)) {
    $rel = if ($inc -is [string]) { $inc } else { $inc.path }
    $dstPath = Join-Path $dest $rel
    if (!(Test-Path -LiteralPath $dstPath)) { continue }
    if ((Get-Item -LiteralPath $dstPath -Force).PSIsContainer) {
      Get-ChildItem -LiteralPath $dstPath -Recurse -File -Force | ForEach-Object {
        $repoRel = "$rel/$($_.FullName.Substring($dstPath.Length).TrimStart('\', '/') -replace '\\', '/')"
        if ($excludes | Where-Object { $_.IsMatch($repoRel) }) { return }
        if (!(Test-Path -LiteralPath (Join-Path $HerdrHome $repoRel))) { $extra.Add("- $repoRel") }
      }
    }
  }

  # Config files: the live file is the schema, the repo gets a template. Each entry names the live
  # file, the repo file to write, and the values to reset — so a new key the mod starts writing shows
  # up in the template without this tool ever publishing a personal value.
  foreach ($c in @($entry.config)) {
    if (!$c -or !$c.from -or !$c.to) { continue }
    $srcFile = Join-Path $HerdrHome $c.from
    if (!(Test-Path -LiteralPath $srcFile)) { continue }
    try { $doc = Get-Content -LiteralPath $srcFile -Raw | ConvertFrom-Json -AsHashtable } catch { continue }
    if ($c.reset) {
      $reset = $c.reset | ConvertTo-Json -Depth 20 | ConvertFrom-Json -AsHashtable
      Merge-Reset $doc $reset
    }

    $out = [ordered]@{}
    $note = if ($c.note) { $c.note } elseif ($doc.ContainsKey('_')) { $doc['_'] } else { $null }
    if ($note) { $out['_'] = $note }
    foreach ($k in @($doc.Keys | Where-Object { $_ -ne '_' } | Sort-Object)) { $out[$k] = $doc[$k] }
    $text = (($out | ConvertTo-Json -Depth 20) -replace "`r`n", "`n").TrimEnd() + "`n"

    $target = Join-Path $dest $c.to
    if ((Test-Path -LiteralPath $target) -and ([IO.File]::ReadAllText($target) -eq $text)) { continue }
    $changed.Add("= $($c.to) (config)")
    if (!$DryRun) {
      $dir = Split-Path $target -Parent
      if (!(Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
      [IO.File]::WriteAllText($target, $text)
    }
  }

  foreach ($r in @($entry.rewrite)) {
    if (!$r) { continue }
    $file = Join-Path $dest $r.file
    if (!(Test-Path -LiteralPath $file)) { continue }
    $text = [IO.File]::ReadAllText($file)
    $next = [regex]::Replace($text, $r.pattern, $r.replace)
    if ($next -ne $text) {
      $changed.Add("= $($r.file) (rewritten)")
      if (!$DryRun) { [IO.File]::WriteAllText($file, $next) }
    }
  }

  if ($entry.pythonDeps -and !$DryRun) { Install-ModDeps }

  $totalChanged += $changed.Count
  Write-Host "${name}: $($changed.Count) changed"
  $changed | ForEach-Object { Write-Host "  $_" }
  if ($extra.Count) {
    Write-Host "${name}: $($extra.Count) in the repo but not in the home (kept, verify by hand)"
    $extra | ForEach-Object { Write-Host "  $_" }
  }
}

if ($DryRun) { Write-Host "dry run: $totalChanged would change" }
