# Membuat icon Dual Phone Recorder (PNG) tanpa dependensi eksternal.
# Jalankan dari root repo: powershell -File tools/make-icon.ps1
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$assets = Join-Path $root "assets"
New-Item -ItemType Directory -Force -Path $assets | Out-Null

function New-RoundedRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = 2 * $r
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

$size = 512
$bmp = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.Clear([System.Drawing.Color]::Transparent)

# Latar rounded square dengan gradient gelap.
$bgPath = New-RoundedRect 0 0 $size $size 116
$bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush (
  (New-Object System.Drawing.Point 0, 0),
  (New-Object System.Drawing.Point $size, $size),
  ([System.Drawing.ColorTranslator]::FromHtml("#10263D")),
  ([System.Drawing.ColorTranslator]::FromHtml("#050C14"))
)
$g.FillPath($bgBrush, $bgPath)

# Glow lembut di belakang perangkat.
for ($i = 6; $i -ge 1; $i--) {
  $alpha = 10 + (6 - $i) * 4
  $glow = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb($alpha, 47, 155, 255))
  $d = 220 + $i * 26
  $g.FillEllipse($glow, (256 - $d / 2), (248 - $d / 2), $d, $d)
  $glow.Dispose()
}

function Draw-Phone([float]$cx, [float]$cy, [float]$angle, [string]$edgeColor) {
  $w = 150; $h = 268
  $state = $g.Save()
  $g.TranslateTransform($cx, $cy)
  $g.RotateTransform($angle)
  $rect = New-RoundedRect (-$w / 2) (-$h / 2) $w $h 34
  $fill = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml("#0C2133"))
  $g.FillPath($fill, $rect)
  $fill.Dispose()
  $edge = New-Object System.Drawing.Pen ([System.Drawing.ColorTranslator]::FromHtml($edgeColor)), 9
  $edge.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $g.DrawPath($edge, $rect)
  $edge.Dispose()
  $rect.Dispose()
  $g.Restore($state)
}

# HP kiri (kamera) dan kanan (mic).
Draw-Phone 184 258 10 "#2F9BFF"
Draw-Phone 328 258 -10 "#35D07F"

# Lensa kamera pada HP kiri.
$lensState = $g.Save()
$g.TranslateTransform(184, 258)
$g.RotateTransform(10)
$lensBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush (
  (New-Object System.Drawing.Point -34, -80),
  (New-Object System.Drawing.Point 34, -10),
  ([System.Drawing.ColorTranslator]::FromHtml("#54B6FF")),
  ([System.Drawing.ColorTranslator]::FromHtml("#1672DF"))
)
$g.FillEllipse($lensBrush, -36, -81, 72, 72)
$lensBrush.Dispose()
$inner = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml("#061421"))
$g.FillEllipse($inner, -21, -66, 42, 42)
$inner.Dispose()
$glint = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(190, 255, 255, 255))
$g.FillEllipse($glint, -15, -60, 12, 12)
$glint.Dispose()
$g.Restore($lensState)

# Mic pada HP kanan.
$micState = $g.Save()
$g.TranslateTransform(328, 258)
$g.RotateTransform(-10)
$micBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush (
  (New-Object System.Drawing.Point -20, -80),
  (New-Object System.Drawing.Point 20, 0),
  ([System.Drawing.ColorTranslator]::FromHtml("#7CF0B5")),
  ([System.Drawing.ColorTranslator]::FromHtml("#1A9C5B"))
)
$capsule = New-RoundedRect -17 -82 34 82 17
$g.FillPath($micBrush, $capsule)
$micBrush.Dispose()
$capsule.Dispose()
$stand = New-Object System.Drawing.Pen ([System.Drawing.ColorTranslator]::FromHtml("#35D07F")), 9
$stand.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$stand.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$g.DrawArc($stand, -31, -40, 62, 64, 0, 180)
$g.DrawLine($stand, 0, 24, 0, 44)
$g.DrawLine($stand, -18, 44, 18, 44)
$stand.Dispose()
$g.Restore($micState)

# Gelombang suara di bawah sebagai penghubung dua perangkat.
$barWidth = 14
$gap = 12
$heights = @(22, 38, 58, 76, 58, 38, 22)
$totalWidth = $heights.Count * $barWidth + ($heights.Count - 1) * $gap
$startX = (512 - $totalWidth) / 2
$baseY = 432
for ($i = 0; $i -lt $heights.Count; $i++) {
  $h = $heights[$i]
  $x = $startX + $i * ($barWidth + $gap)
  $ratio = $i / ($heights.Count - 1)
  $r = [int](47 + (53 - 47) * $ratio)
  $gr = [int](155 + (208 - 155) * $ratio)
  $b = [int](255 + (127 - 255) * $ratio)
  $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, $r, $gr, $b))
  $bar = New-RoundedRect $x ($baseY - $h / 2) $barWidth $h ($barWidth / 2)
  $g.FillPath($brush, $bar)
  $bar.Dispose()
  $brush.Dispose()
}

$g.Dispose()
$master = Join-Path $assets "icon-512.png"
$bmp.Save($master, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()

function Resize-Icon([string]$source, [int]$target, [string]$dest) {
  $src = [System.Drawing.Image]::FromFile($source)
  $out = New-Object System.Drawing.Bitmap $target, $target
  $ctx = [System.Drawing.Graphics]::FromImage($out)
  $ctx.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $ctx.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $ctx.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $ctx.Clear([System.Drawing.Color]::Transparent)
  $ctx.DrawImage($src, 0, 0, $target, $target)
  $ctx.Dispose()
  $src.Dispose()
  $out.Save($dest, [System.Drawing.Imaging.ImageFormat]::Png)
  $out.Dispose()
}

Resize-Icon $master 192 (Join-Path $assets "icon-192.png")
Resize-Icon $master 180 (Join-Path $assets "icon-180.png")
Resize-Icon $master 32  (Join-Path $assets "icon-32.png")

Get-ChildItem $assets -Filter "icon-*.png" | Select-Object Name, Length
