# Genera los iconos PNG de la PWA sin dependencias externas.
# Usa System.Drawing (incluido en Windows /.NET Framework).
Add-Type -AssemblyName System.Drawing

$outDir = Join-Path $PSScriptRoot '..\frontend\public\icons'
$outDir = [System.IO.Path]::GetFullPath($outDir)
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function New-Icon([int]$size, [string]$file, [bool]$maskable) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.Clear([System.Drawing.Color]::Transparent)

  $rect = New-Object System.Drawing.Rectangle(0, 0, $size, $size)
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.Color]::FromArgb(255, 136, 19, 55),
    [System.Drawing.Color]::FromArgb(255, 190, 18, 60),
    45.0
  )

  if ($maskable) {
    # Maskable: fondo a sangre completa; el contenido queda en la zona segura.
    $g.FillRectangle($brush, $rect)
  } else {
    $radius = [float]($size * 0.22)
    $path = New-RoundedPath 0 0 $size $size $radius
    $g.FillPath($brush, $path)
    $path.Dispose()
  }
  $brush.Dispose()

  # Anillo decorativo (salame visto desde arriba).
  $ringInset = [float]($size * 0.27)
  $ringSize = $size - ($ringInset * 2)
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(70, 255, 255, 255), [float]($size * 0.012))
  $g.DrawEllipse($pen, $ringInset, $ringInset, $ringSize, $ringSize)
  $pen.Dispose()

  # Monograma CS centrado.
  $fontSize = if ($maskable) { $size * 0.30 } else { $size * 0.36 }
  $font = New-Object System.Drawing.Font('Segoe UI', [float]$fontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $format = New-Object System.Drawing.StringFormat
  $format.Alignment = [System.Drawing.StringAlignment]::Center
  $format.LineAlignment = [System.Drawing.StringAlignment]::Center
  $textBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
  $textRect = New-Object System.Drawing.RectangleF(0, 0, [float]$size, [float]$size)
  $g.DrawString('CS', $font, $textBrush, $textRect, $format)

  $font.Dispose()
  $textBrush.Dispose()
  $format.Dispose()
  $g.Dispose()

  $target = Join-Path $outDir $file
  $bmp.Save($target, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Output "ok $file ($size x $size)"
}

New-Icon 192 'icon-192.png' $false
New-Icon 512 'icon-512.png' $false
New-Icon 512 'maskable-512.png' $true
New-Icon 180 'apple-touch-icon.png' $false
