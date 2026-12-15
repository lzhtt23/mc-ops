Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$shots = Join-Path $root "docs\screenshots"
$outDir = Join-Path $root "docs\promo"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $p.AddArc($x, $y, $d, $d, 180, 90)
    $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    return $p
}

function New-Base([int]$w, [int]$h) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $rect = New-Object System.Drawing.RectangleF(0, 0, $w, $h)
    $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, [System.Drawing.ColorTranslator]::FromHtml("#17251C"), [System.Drawing.ColorTranslator]::FromHtml("#080D0A"), 35)
    $g.FillRectangle($bg, $rect)
    $bg.Dispose()
    $gridPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(10, 167, 234, 108), 1)
    for ($x = 0; $x -lt $w; $x += 48) { $g.DrawLine($gridPen, $x, 0, $x, $h) }
    for ($y = 0; $y -lt $h; $y += 48) { $g.DrawLine($gridPen, 0, $y, $w, $y) }
    $gridPen.Dispose()
    $glow = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(18, 167, 234, 108))
    $g.FillEllipse($glow, -260, -320, 980, 980)
    $g.FillEllipse($glow, $w - 520, $h - 520, 820, 820)
    $glow.Dispose()
    return @($bmp, $g)
}

function Add-Text($g, [string]$text, [float]$x, [float]$y, [float]$size, [string]$color, [string]$style = "Regular", [float]$width = 1200) {
    $fontStyle = [System.Drawing.FontStyle]::$style
    $font = New-Object System.Drawing.Font("Microsoft YaHei UI", $size, $fontStyle, [System.Drawing.GraphicsUnit]::Pixel)
    $brush = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml($color))
    $format = New-Object System.Drawing.StringFormat
    $format.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter
    $box = [System.Drawing.RectangleF]::new([float]$x, [float]$y, [float]$width, [float]($size * 1.6))
    $g.DrawString($text, $font, $brush, $box, $format)
    $format.Dispose(); $brush.Dispose(); $font.Dispose()
}

function Add-Pill($g, [string]$text, [float]$x, [float]$y, [float]$size = 22) {
    $font = New-Object System.Drawing.Font("Microsoft YaHei UI", $size, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $measure = $g.MeasureString($text, $font)
    $w = $measure.Width + 34; $h = $measure.Height + 12
    $path = New-RoundedPath $x $y $w $h ($h / 2)
    $fill = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(26, 167, 234, 108))
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(90, 167, 234, 108), 1)
    $g.FillPath($fill, $path); $g.DrawPath($pen, $path)
    $brush = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml("#BDF98A"))
    $g.DrawString($text, $font, $brush, $x + 17, $y + 5)
    $fill.Dispose(); $pen.Dispose(); $brush.Dispose(); $font.Dispose(); $path.Dispose()
}

function Add-Shot($g, [string]$file, [float]$x, [float]$y, [float]$w, [float]$h, [float]$radius = 22) {
    $img = [System.Drawing.Image]::FromFile((Join-Path $shots $file))
    $shadow = New-RoundedPath ($x + 12) ($y + 16) $w $h $radius
    $g.FillPath((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(110, 0, 0, 0))), $shadow)
    $shadow.Dispose()
    $clip = New-RoundedPath $x $y $w $h $radius
    $state = $g.Save()
    $g.SetClip($clip)
    $scale = [Math]::Max($w / $img.Width, $h / $img.Height)
    $dw = $img.Width * $scale; $dh = $img.Height * $scale
    $dx = $x + ($w - $dw) / 2; $dy = $y + ($h - $dh) / 2
    $g.DrawImage($img, $dx, $dy, $dw, $dh)
    $g.Restore($state)
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(110, 167, 234, 108), 2)
    $g.DrawPath($pen, $clip)
    $pen.Dispose(); $clip.Dispose(); $img.Dispose()
}

function Add-Logo($g, [string]$file, [float]$x, [float]$y, [float]$size) {
    $img = [System.Drawing.Image]::FromFile((Join-Path $root $file))
    $g.DrawImage($img, $x, $y, $size, $size)
    $img.Dispose()
}

# Hero
$hero = New-Base 1600 900; $bmp = $hero[0]; $g = $hero[1]
Add-Logo $g "apps\desktop\src\main\assets\icon.png" 80 66 92
Add-Text $g "MC·OPS" 190 78 28 "#A7EA6C" "Bold" 300
Add-Text $g "LOCAL MINECRAFT LAUNCHER & SERVER DESK" 190 113 15 "#71877A" "Regular" 620
Add-Pill $g "0.3.0 PREVIEW" 80 214 20
Add-Text $g "把启动器和服务端，" 80 282 64 "#F4F8F5" "Bold" 560
Add-Text $g "收回自己手里。" 80 368 64 "#A7EA6C" "Bold" 560
Add-Text $g "微软正版登录 · Forge / NeoForge · Modrinth / CurseForge" 83 482 22 "#C0CCC3" "Regular" 560
Add-Text $g "皮肤披风工作室 · AI 模组工坊 · 本地世界备份" 83 522 22 "#C0CCC3" "Regular" 560
Add-Text $g "本地优先 · 数据自己掌握 · Windows x64" 83 586 18 "#71877A" "Regular" 560
Add-Shot $g "10-game-instance.jpg" 720 150 810 458 26
Add-Shot $g "12-skin-studio.jpg" 850 590 680 250 20
$bmp.Save((Join-Path $outDir "01-hero.jpg"), [System.Drawing.Imaging.ImageFormat]::Jpeg)
$g.Dispose(); $bmp.Dispose()

# Features
$feat = New-Base 1600 900; $bmp = $feat[0]; $g = $feat[1]
Add-Text $g "一个桌面入口，" 80 58 48 "#F4F8F5" "Bold" 900
Add-Text $g "覆盖整条 Minecraft 工作流。" 80 118 48 "#A7EA6C" "Bold" 1100
Add-Text $g "从安装版本到进入世界，从管理模组到维护服务器。" 84 194 20 "#A9B8AD" "Regular" 1200
$cards = @(
    @{img="10-game-instance.jpg"; title="游戏库与实例"; desc="原版 / Fabric / Quilt / Forge / NeoForge"},
    @{img="09-game-wizard.jpg"; title="版本安装向导"; desc="离线账户、共享仓库、导入现有 .minecraft"},
    @{img="12-skin-studio.jpg"; title="皮肤与披风"; desc="查询下载、64×64 像素编辑、正版上传"},
    @{img="11-forge-running.jpg"; title="真实客户端启动"; desc="Forge 1.20.1 实机运行，日志与崩溃诊断"}
)
$i = 0
foreach ($c in $cards) {
    $col = $i % 2; $row = [math]::Floor($i / 2)
    $x = 80 + $col * 760; $y = 262 + $row * 300
    $card = New-RoundedPath $x $y 700 268 22
    $g.FillPath((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(235, 20, 32, 25))), $card)
    $g.DrawPath((New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(55, 167, 234, 108), 1)), $card)
    Add-Shot $g $c.img ($x + 16) ($y + 16) 310 236 16
    Add-Text $g $c.title ($x + 350) ($y + 50) 26 "#F4F8F5" "Bold" 330
    Add-Text $g $c.desc ($x + 350) ($y + 94) 16 "#9EB0A2" "Regular" 320
    $card.Dispose(); $i++
}
$bmp.Save((Join-Path $outDir "02-features.jpg"), [System.Drawing.Imaging.ImageFormat]::Jpeg)
$g.Dispose(); $bmp.Dispose()

# Release
$rel = New-Base 1600 900; $bmp = $rel[0]; $g = $rel[1]
Add-Logo $g "apps\desktop\src\main\assets\icon.png" 80 70 108
Add-Text $g "MC·OPS 0.3.0" 222 84 30 "#A7EA6C" "Bold" 700
Add-Text $g "PREVIEW RELEASE" 224 125 16 "#71877A" "Regular" 400
Add-Text $g "离线能玩，" 82 264 76 "#F4F8F5" "Bold" 800
Add-Text $g "正版也能连。" 82 366 76 "#A7EA6C" "Bold" 800
Add-Text $g "本地启动器 + 服务器工作台，一套安装，两种模式。" 86 500 24 "#B9C7BD" "Regular" 760
Add-Pill $g "微软正版登录" 86 568 20
Add-Pill $g "Forge / NeoForge" 330 568 20
Add-Pill $g "资源中心" 610 568 20
Add-Pill $g "AI 模组工坊" 800 568 20
Add-Text $g "Windows x64 · 便携包 · 自动更新未启用" 86 668 17 "#71877A" "Regular" 700
Add-Shot $g "03-overview.jpg" 900 210 620 430 26
Add-Shot $g "08-game-library.jpg" 760 590 760 250 20
$bmp.Save((Join-Path $outDir "03-release.jpg"), [System.Drawing.Imaging.ImageFormat]::Jpeg)
$g.Dispose(); $bmp.Dispose()

# End card
$end = New-Base 1920 1080; $bmp = $end[0]; $g = $end[1]
Add-Logo $g "apps\desktop\src\main\assets\icon.png" 160 146 164
Add-Text $g "MC·OPS" 370 166 64 "#F4F8F5" "Bold" 700
Add-Text $g "LOCAL MINECRAFT LAUNCHER & SERVER DESK" 372 244 20 "#A7EA6C" "Regular" 900
Add-Text $g "本地优先，" 160 448 72 "#F4F8F5" "Bold" 900
Add-Text $g "数据自己掌握。" 160 542 72 "#A7EA6C" "Bold" 1000
Add-Text $g "微软正版登录 · Forge / NeoForge · 资源中心 · 皮肤披风 · AI 模组工坊" 164 680 28 "#C0CCC3" "Regular" 1500
Add-Pill $g "PUBLIC PREVIEW" 164 770 24
Add-Text $g "github.com/lzhtt23/mc-ops" 420 778 24 "#A7EA6C" "Bold" 900
Add-Text $g "MIT License · Windows x64" 164 864 20 "#71877A" "Regular" 900
$bmp.Save((Join-Path $outDir "04-endcard.jpg"), [System.Drawing.Imaging.ImageFormat]::Jpeg)
$g.Dispose(); $bmp.Dispose()

Write-Output "Generated promotional images in $outDir"
