<#
  Paints the terminal backdrop, in paint order:

  1. The accent wash: the bottom 40% of the height, at its strongest on the
     bottom edge, thinning to nothing at the line where the grid starts to fade.
  2. The dashed graph paper the person picked (image-example/dotted-grid-
     pattern.jpg) in the theme's accent, at one opacity, fading out over that
     same bottom 40% — drawn ON TOP of the wash, as semi-transparent accent, so
     the grid's own fade stays visible where the wash is strong.

  The file is opaque (base colour first), because the way anything gets behind
  terminal text here is: pane frame background image + transparent terminal
  (`terminal_opacity` in the layout root). The base is what makes the faded-out
  parts read as the terminal's own colour rather than as whatever sits behind it.

  The image is deliberately very wide (6:1). A layout background is drawn with
  `fit: "cover"`, which scales uniformly, anchors top-left and crops the
  overflow; with an aspect far wider than any pane the pane's HEIGHT is what the
  scale follows, so both fades land at Fade of the actual pane and only blank
  margin is cropped sideways. A pane wider than 6:1 would flip that.

  Herdr keeps the background image it already loaded for a path, so after
  regenerating, write a NEW file name (…-v12.png) or switch layouts away and back.

  Run it after changing the theme's accent or background:
    pwsh -File mods/shell/art/make-pane-grid.ps1
#>

param(
  [string]$Out = "$PSScriptRoot/pane-grid-v15.png",
  [string]$Base = "#fdf8ee",    # theme "background": the terminal's own colour
  [string]$Ink = "#c4664a",     # theme "accent"
  [double]$Alpha = 0.144,       # the grid's opacity above the fade
  [double]$Band = 0.21,         # the wash's opacity at the bottom edge
  [double]$Fade = 0.40,         # share of the height, up from the bottom, both cover
  [int]$Width = 4608,           # 6:1 with the height below
  [int]$Height = 768,
  [int]$Cell = 22,              # one grid square
  [int]$Dash = 4,               # dash length along a line
  [int]$Gap = 4,                # space after each dash
  [int]$Thickness = 2           # line width
)

Add-Type -AssemblyName System.Drawing

function Parse-Hex([string]$hex) {
  $h = $hex.TrimStart("#")
  return @(
    [Convert]::ToInt32($h.Substring(0, 2), 16),
    [Convert]::ToInt32($h.Substring(2, 2), 16),
    [Convert]::ToInt32($h.Substring(4, 2), 16)
  )
}

$b = Parse-Hex $Base
$i = Parse-Hex $Ink

# Accent laid over the base at that opacity: the wash, painted onto a blank page.
function Blend([double]$a) {
  return [System.Drawing.Color]::FromArgb(
    255,
    [int][Math]::Round($b[0] + ($i[0] - $b[0]) * $a),
    [int][Math]::Round($b[1] + ($i[1] - $b[1]) * $a),
    [int][Math]::Round($b[2] + ($i[2] - $b[2]) * $a)
  )
}

# Accent that keeps its own alpha, so the grid composites OVER whatever is under
# it — including the wash — instead of replacing it.
function InkColor([double]$a) {
  return [System.Drawing.Color]::FromArgb(
    [int][Math]::Max(0.0, [Math]::Min(255.0, [Math]::Round(255.0 * $a))),
    $i[0], $i[1], $i[2]
  )
}

# Every opacity in this file is a double. The 0.0 / 1.0 literals matter: with
# plain 0 and 1 PowerShell picks Math.Max's int overload, floors the value to 0
# and every faded line or row comes out invisible — which looks like a hard cut.
$fadeFrom = [double]$Height * (1.0 - $Fade)

# The grid: full strength until the fade begins, then straight to nothing.
function AlphaAt([int]$y) {
  if ($y -le $fadeFrom) { return $Alpha }
  $t = ($y - $fadeFrom) / [Math]::Max(1.0, ([double]$Height - $fadeFrom))
  return $Alpha * [Math]::Max(0.0, 1.0 - $t)
}

# The wash: nothing at the fade line, its strongest on the bottom edge.
function BandAlphaAt([int]$y) {
  if ($y -le $fadeFrom) { return 0.0 }
  $t = ($y - $fadeFrom) / [Math]::Max(1.0, ([double]$Height - $fadeFrom))
  return $Band * [Math]::Min(1.0, $t)
}

$bmp = [System.Drawing.Bitmap]::new($Width, $Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::None
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
$g.Clear([System.Drawing.Color]::FromArgb(255, $b[0], $b[1], $b[2]))

# ── 1. The wash ─────────────────────────────────────────────
# One row per pixel, each at its own opacity, so it reads as a smooth gradient.
$bandBrushes = @{}
for ($y = $Height - 1; $y -gt $fadeFrom; $y--) {
  $a = BandAlphaAt $y
  if ($a -le 0.004) { continue }
  # 0.70 over 307 rows is finer than 8-bit colour takes, hence the fine steps.
  $key = [int][Math]::Round($a * 400)
  if (-not $bandBrushes.ContainsKey($key)) {
    $bandBrushes[$key] = [System.Drawing.SolidBrush]::new((Blend ($key / 400.0)))
  }
  $g.FillRectangle($bandBrushes[$key], 0, $y, $Width, 1)
}
$bandBrushes.Values | ForEach-Object { $_.Dispose() }

# ── 2. The grid, over it ────────────────────────────────────
$step = $Dash + $Gap
$brushes = @{}
function BrushFor([int]$y) {
  $key = [int][Math]::Round((AlphaAt $y) * 200)
  if (-not $brushes.ContainsKey($key)) {
    $brushes[$key] = [System.Drawing.SolidBrush]::new((InkColor ($key / 200.0)))
  }
  return $brushes[$key]
}

# Vertical lines: a dash per segment, each at the opacity of its own height.
for ($x = 0; $x -lt $Width; $x += $Cell) {
  for ($y = 0; $y -lt $Height; $y += $step) {
    $y1 = [Math]::Min($Height, $y + $Dash)
    $mid = [int](($y + $y1) / 2)
    if ((AlphaAt $mid) -le 0.004) { continue }
    $g.FillRectangle((BrushFor $mid), $x, $y, $Thickness, [single]($y1 - $y))
  }
}

# Horizontal lines: one opacity for the whole line, it only depends on the height.
for ($y = 0; $y -lt $Height; $y += $Cell) {
  if ((AlphaAt $y) -le 0.004) { continue }
  $brush = BrushFor $y
  for ($x = 0; $x -lt $Width; $x += $step) {
    $x1 = [Math]::Min($Width, $x + $Dash)
    $g.FillRectangle($brush, $x, $y, [single]($x1 - $x), $Thickness)
  }
}

$brushes.Values | ForEach-Object { $_.Dispose() }

$g.Dispose()
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()

"{0} — {1}x{2}, wash {3} at the bottom edge, grid cell {4} at {5} on top of it, both ending at {6} px" -f `
  $Out, $Width, $Height, $Band, $Cell, $Alpha, [int]$fadeFrom
