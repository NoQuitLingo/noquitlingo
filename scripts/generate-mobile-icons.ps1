param(
  [string]$SymbolSvg = "assets/brand/lumora-lingo-symbol-mono.svg",
  [string]$AdaptiveIcon = "apps/mobile/assets/adaptive-icon.png",
  [int]$CanvasSize = 1024,
  [int]$TargetSymbolHeight = 484,
  [string]$ForegroundColor = "#F7F7F5"
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing

function Read-SvgPathData {
  param([string]$Path)

  [xml]$svg = Get-Content -LiteralPath $Path -Raw
  $viewBox = $svg.svg.viewBox -split "\s+" | ForEach-Object { [double]$_ }
  if ($viewBox.Count -ne 4) {
    throw "Expected a four-value SVG viewBox in $Path."
  }

  $paths = @()
  foreach ($node in $svg.svg.path) {
    $paths += [string]$node.d
  }

  if ($paths.Count -eq 0) {
    throw "No path elements found in $Path."
  }

  [pscustomobject]@{
    ViewBox = $viewBox
    Paths = $paths
  }
}

function Read-Number {
  param(
    [object[]]$Tokens,
    [ref]$Index
  )

  if ($Index.Value -ge $Tokens.Count) {
    throw "Unexpected end of SVG path data."
  }

  $value = $Tokens[$Index.Value].Value
  $Index.Value += 1
  [double]$value
}

function ConvertTo-GraphicsPath {
  param([string]$PathData)

  $tokens = [regex]::Matches($PathData, "[A-Za-z]|-?\d+(?:\.\d+)?")
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $i = 0
  $command = $null
  $x = 0.0
  $y = 0.0

  while ($i -lt $tokens.Count) {
    $token = $tokens[$i].Value
    if ($token -match "^[A-Za-z]$") {
      $command = $token
      $i += 1
    }

    switch ($command) {
      "M" {
        $x = Read-Number -Tokens $tokens -Index ([ref]$i)
        $y = Read-Number -Tokens $tokens -Index ([ref]$i)
        $path.StartFigure()
      }
      "H" {
        $nextX = Read-Number -Tokens $tokens -Index ([ref]$i)
        $path.AddLine([single]$x, [single]$y, [single]$nextX, [single]$y)
        $x = $nextX
      }
      "V" {
        $nextY = Read-Number -Tokens $tokens -Index ([ref]$i)
        $path.AddLine([single]$x, [single]$y, [single]$x, [single]$nextY)
        $y = $nextY
      }
      "C" {
        if ($i + 5 -ge $tokens.Count) {
          throw "Expected six numeric values after SVG path command 'C'."
        }
        $x1 = Read-Number -Tokens $tokens -Index ([ref]$i)
        $y1 = Read-Number -Tokens $tokens -Index ([ref]$i)
        $x2 = Read-Number -Tokens $tokens -Index ([ref]$i)
        $y2 = Read-Number -Tokens $tokens -Index ([ref]$i)
        $x3 = Read-Number -Tokens $tokens -Index ([ref]$i)
        $y3 = Read-Number -Tokens $tokens -Index ([ref]$i)
        $path.AddBezier([single]$x, [single]$y, [single]$x1, [single]$y1, [single]$x2, [single]$y2, [single]$x3, [single]$y3)
        $x = $x3
        $y = $y3
      }
      "Z" {
        $path.CloseFigure()
        $command = $null
      }
      default {
        throw "Unsupported SVG path command '$command' in $SymbolSvg."
      }
    }
  }

  $path
}

$source = Read-SvgPathData -Path $SymbolSvg
$viewBox = $source.ViewBox
$symbolWidth = $viewBox[2]
$symbolHeight = $viewBox[3]
$scale = $TargetSymbolHeight / $symbolHeight
$targetSymbolWidth = [int][Math]::Round($symbolWidth * $scale)
$offsetX = ($CanvasSize - $targetSymbolWidth) / 2
$offsetY = ($CanvasSize - $TargetSymbolHeight) / 2

$bitmap = New-Object System.Drawing.Bitmap $CanvasSize, $CanvasSize, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$brush = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($ForegroundColor))
$transform = New-Object System.Drawing.Drawing2D.Matrix

try {
  $graphics.Clear([System.Drawing.Color]::Transparent)
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $transform.Translate([single]$offsetX, [single]$offsetY)
  $transform.Scale([single]$scale, [single]$scale)

  foreach ($pathData in $source.Paths) {
    $path = ConvertTo-GraphicsPath -PathData $pathData
    try {
      $path.Transform($transform)
      $graphics.FillPath($brush, $path)
    } finally {
      $path.Dispose()
    }
  }

  $outputPath = Resolve-Path -LiteralPath (Split-Path -Parent $AdaptiveIcon)
  $tmp = Join-Path $outputPath "adaptive-icon.tmp.png"
  $bitmap.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
  Move-Item -LiteralPath $tmp -Destination $AdaptiveIcon -Force
} finally {
  $transform.Dispose()
  $brush.Dispose()
  $graphics.Dispose()
  $bitmap.Dispose()
}

"Generated $AdaptiveIcon from $SymbolSvg with symbol height ${TargetSymbolHeight}px."
