# Copies this repo's live mods from the Herdr home into the repo.
#
# The Herdr home (`~/.config/herdr-app`) is the source of truth: edit there, then commit here. This
# script (and the optional pre-commit hook) keeps the repo in step.
#
# Why copies instead of symlinks: Herdr's asset loader does not follow symlinked paths. A linked mod
# folder still executes its JavaScript, but every SVG/PNG inside it fails to load. Real files are
# required — in the repo and in the home.
#
# Usage:
#   pwsh -File tools/sync-from-live.ps1
#   pwsh -File tools/sync-from-live.ps1 -HerdrHome 'C:\Users\me\.config\herdr-app'

param(
  [string]$HerdrHome = "$env:USERPROFILE\.config\herdr-app"
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
if (!(Test-Path $HerdrHome)) { throw "Herdr home not found: $HerdrHome" }

# The mods this repo owns: the repo's contents, not every mod in the home. Herdr's own mods (spaces,
# agents, tabs, pane, menu, new-menu, picker, …) are rewritten on every start and never belong here.
$mods = @(
  'floating-gif',
  'herdr-filechanges',
  'herdr-media-pywal',
  'herdr-tui-prefix',
  'herdr-van',
  'media'
)

# Never copied: what the app generates, and what pip installs.
$skip = @('jsconfig.json', 'gpui-kit.d.ts')

foreach ($m in $mods) {
  $src = Join-Path $HerdrHome "mods\$m"
  if (!(Test-Path $src)) { continue }
  Get-ChildItem $src -Recurse -File | ForEach-Object {
    if ($skip -contains $_.Name -or $_.Name -match '\.error$') { return }
    if ($_.FullName -match '\\vendor\\|\\__pycache__\\|\\target\\|\\play-cache\\') { return }
    $rel = $_.FullName.Substring($src.Length).TrimStart('\')
    $dst = Join-Path $repo "mods\$m\$rel"
    $dir = Split-Path $dst -Parent
    if (!(Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    Copy-Item -Path $_.FullName -Destination $dst -Force
  }
}

# Every mod declares its dependencies in a requirements.txt beside its code, and they all install into
# one shared vendor/ in the home, which each Python entry point puts on sys.path. The mods are found
# recursively, so a new Python mod needs no edit here — only its manifest. Installed once per change:
# the stamp in that folder holds the union that produced what is already in it.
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
Install-ModDeps

Write-Host "synced from $HerdrHome"
