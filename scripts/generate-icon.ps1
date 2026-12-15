Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$assets = Join-Path $root "apps\desktop\src\main\assets"
New-Item -ItemType Directory -Force -Path $assets | Out-Null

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

function Add-Tile($g, [float]$x, [float]$y, [float]$size, [float]$radius, [string]$top, [string]$bottom) {
    $path = New-RoundedPath $x $y $size $size $radius
    $rect = New-Object System.Drawing.RectangleF($x, $y, $size, $size)
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, [System.Drawing.ColorTranslator]::FromHtml($top), [System.Drawing.ColorTranslator]::FromHtml($bottom), 55)
    $g.FillPath($brush, $path)
    $brush.Dispose()
    $path.Dispose()
}

function New-IconBitmap([int]$size, [bool]$tray) {
    $b = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($b)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    $s = $size / 1024.0
    $g.ScaleTransform($s, $s)
    if (-not $tray) {
        $bg = New-RoundedPath 64 64 896 896 210
        $rect = New-Object System.Drawing.RectangleF(64, 64, 896, 896)
        $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, [System.Drawing.ColorTranslator]::FromHtml("#22392A"), [System.Drawing.ColorTranslator]::FromHtml("#09110D"), 55)
        $g.FillPath($grad, $bg)
        $grad.Dispose()
        $border = New-Object System.Drawing.Pen([System.Drawing.ColorTranslator]::FromHtml("#3D5A46"), 14)
        $g.DrawPath($border, $bg)
        $border.Dispose()
        $bg.Dispose()
    }
    # Three grounded tiles and one raised launch tile: same four-block motif as the sidebar brand.
    Add-Tile $g 244 556 206 42 "#9BE66B" "#6FC64C"
    Add-Tile $g 562 556 206 42 "#B4F37C" "#7BD657"
    Add-Tile $g 244 262 206 42 "#BDF98A" "#87DD61"
    $shadow = New-RoundedPath 586 218 214 214 44
    $g.FillPath((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(90, 0, 0, 0))), $shadow)
    $shadow.Dispose()
    Add-Tile $g 570 200 214 44 "#E5FFB8" "#C3F686"
    $g.Dispose()
    return $b
}

(New-IconBitmap 1024 $false).Save((Join-Path $assets "icon-master.png"), [System.Drawing.Imaging.ImageFormat]::Png)
(New-IconBitmap 256 $false).Save((Join-Path $assets "icon.png"), [System.Drawing.Imaging.ImageFormat]::Png)
(New-IconBitmap 64 $true).Save((Join-Path $assets "tray.png"), [System.Drawing.Imaging.ImageFormat]::Png)

$sizes = @(16, 24, 32, 48, 64, 128, 256)
$pngs = @()
foreach ($sz in $sizes) {
    $b = New-IconBitmap $sz $false
    $ms = New-Object System.IO.MemoryStream
    $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngs += ,@($sz, $ms.ToArray())
    $b.Dispose()
    $ms.Dispose()
}
$icoPath = Join-Path $assets "icon.ico"
$fs = [System.IO.File]::Create($icoPath)
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$pngs.Count)
$offset = 6 + 16 * $pngs.Count
foreach ($entry in $pngs) {
    $sz = [int]$entry[0]; $data = [byte[]]$entry[1]
    $dim = if ($sz -ge 256) { 0 } else { $sz }
    $bw.Write([byte]$dim); $bw.Write([byte]$dim); $bw.Write([byte]0); $bw.Write([byte]0)
    $bw.Write([uint16]1); $bw.Write([uint16]32); $bw.Write([uint32]$data.Length); $bw.Write([uint32]$offset)
    $offset += $data.Length
}
foreach ($entry in $pngs) { $bw.Write([byte[]]$entry[1]) }
$bw.Dispose(); $fs.Dispose()
Write-Output "Generated icon.png, tray.png, icon.ico and icon-master.png in $assets"
