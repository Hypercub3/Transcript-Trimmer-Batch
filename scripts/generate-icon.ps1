param(
  [string]$OutPath = "resources\icon.ico"
)

Add-Type -AssemblyName System.Drawing

$outDir = Split-Path -Parent $OutPath
if ($outDir -and -not (Test-Path $outDir)) {
  New-Item -ItemType Directory -Force -Path $outDir | Out-Null
}

function New-IconPngBytes([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)

  # Rounded square gradient background (Indigo #6366f1 -> Emerald #10b981) to distinguish Batch app
  $pad = [float]($size * 0.06)
  $w = [float]($size - $pad * 2)
  $r = [float]($size * 0.22)
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc($pad, $pad, $r * 2, $r * 2, 180, 90)
  $path.AddArc($pad + $w - $r * 2, $pad, $r * 2, $r * 2, 270, 90)
  $path.AddArc($pad + $w - $r * 2, $pad + $w - $r * 2, $r * 2, $r * 2, 0, 90)
  $path.AddArc($pad, $pad + $w - $r * 2, $r * 2, $r * 2, 90, 90)
  $path.CloseFigure()

  $rect = New-Object System.Drawing.RectangleF($pad, $pad, $w, $w)
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.Color]::FromArgb(255, 99, 102, 241),
    [System.Drawing.Color]::FromArgb(255, 16, 185, 129),
    45.0
  )
  $g.FillPath($brush, $path)

  # Stacked 3-row batch progress/waveform bars
  $whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
  $softBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(165, 255, 255, 255))

  $rowH = [float]($size * 0.13)
  $rowGap = [float]($size * 0.085)
  $totalH = 3 * $rowH + 2 * $rowGap
  $startY = ($size - $totalH) / 2.0
  $leftX = [float]($size * 0.20)
  $fullW = [float]($size * 0.60)
  $widths = @(1.0, 0.78, 0.56)

  for ($i = 0; $i -lt 3; $i++) {
    $ry = [float]($startY + $i * ($rowH + $rowGap))
    $rw = [float]($fullW * $widths[$i])
    $bgRect = New-Object System.Drawing.RectangleF($leftX, $ry, $fullW, $rowH)
    $fgRect = New-Object System.Drawing.RectangleF($leftX, $ry, $rw, $rowH)
    $g.FillRectangle($softBrush, $bgRect)
    $g.FillRectangle($whiteBrush, $fgRect)
  }

  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bytes = $ms.ToArray()

  $ms.Dispose()
  $whiteBrush.Dispose()
  $softBrush.Dispose()
  $brush.Dispose()
  $path.Dispose()
  $g.Dispose()
  $bmp.Dispose()
  return ,$bytes
}

$sizes = @(16, 32, 48, 64, 256)
$images = @()
foreach ($s in $sizes) {
  $images += ,@($s, (New-IconPngBytes $s))
}

$fs = [System.IO.File]::Open($OutPath, [System.IO.FileMode]::Create)
$bw = New-Object System.IO.BinaryWriter($fs)

$bw.Write([UInt16]0)
$bw.Write([UInt16]1)
$bw.Write([UInt16]$images.Count)

$offset = 6 + 16 * $images.Count
foreach ($entry in $images) {
  $sz = [int]$entry[0]
  $data = [byte[]]$entry[1]
  $bw.Write([byte]($(if ($sz -ge 256) { 0 } else { $sz })))
  $bw.Write([byte]($(if ($sz -ge 256) { 0 } else { $sz })))
  $bw.Write([byte]0)
  $bw.Write([byte]0)
  $bw.Write([UInt16]1)
  $bw.Write([UInt16]32)
  $bw.Write([UInt32]$data.Length)
  $bw.Write([UInt32]$offset)
  $offset += $data.Length
}

foreach ($entry in $images) {
  $bw.Write([byte[]]$entry[1])
}

$bw.Flush()
$bw.Dispose()
$fs.Dispose()
Write-Output "Generated $OutPath ($($sizes -join ', ') px)"
