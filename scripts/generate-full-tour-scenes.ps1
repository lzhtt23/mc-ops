Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$shots = Join-Path $root "docs\screenshots"
$outDir = Join-Path $root "docs\promo\scenes"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $p.AddArc($x, $y, $d, $d, 180, 90); $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90); $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $p.CloseFigure(); return $p
}
function New-Base {
    $bmp = New-Object System.Drawing.Bitmap(1920, 1080, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $rect = New-Object System.Drawing.RectangleF(0, 0, 1920, 1080)
    $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, [System.Drawing.ColorTranslator]::FromHtml("#17271D"), [System.Drawing.ColorTranslator]::FromHtml("#070C09"), 30)
    $g.FillRectangle($bg, $rect); $bg.Dispose()
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(9, 167, 234, 108), 1)
    for ($x = 0; $x -lt 1920; $x += 48) { $g.DrawLine($pen, $x, 0, $x, 1080) }
    for ($y = 0; $y -lt 1080; $y += 48) { $g.DrawLine($pen, 0, $y, 1920, $y) }
    $pen.Dispose()
    $glow = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(20, 167, 234, 108))
    $g.FillEllipse($glow, -360, -440, 1150, 1150); $g.FillEllipse($glow, 1450, 720, 900, 900); $glow.Dispose()
    return @($bmp, $g)
}
function Add-Text($g, [string]$text, [float]$x, [float]$y, [float]$size, [string]$color, [string]$style = "Regular", [float]$width = 1500, [float]$height = 0) {
    $font = New-Object System.Drawing.Font("Microsoft YaHei UI", $size, [System.Drawing.FontStyle]::$style, [System.Drawing.GraphicsUnit]::Pixel)
    $brush = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml($color))
    $format = New-Object System.Drawing.StringFormat; $format.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter
    if ($height -le 0) { $height = $size * 1.6 }
    $box = [System.Drawing.RectangleF]::new([float]$x, [float]$y, [float]$width, [float]$height)
    $g.DrawString($text, $font, $brush, $box, $format)
    $format.Dispose(); $brush.Dispose(); $font.Dispose()
}
function Add-Pill($g, [string]$text, [float]$x, [float]$y, [float]$size = 24) {
    $font = New-Object System.Drawing.Font("Microsoft YaHei UI", $size, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $m = $g.MeasureString($text, $font); $w = $m.Width + 36; $h = $m.Height + 14
    $path = New-RoundedPath $x $y $w $h ($h / 2)
    $g.FillPath((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(26, 167, 234, 108))), $path)
    $g.DrawPath((New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(90, 167, 234, 108), 1)), $path)
    $g.DrawString($text, $font, (New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml("#C8F9A0"))), $x + 18, $y + 6)
    $path.Dispose(); $font.Dispose()
}
function Add-Shot($g, [string]$file, [float]$x, [float]$y, [float]$w, [float]$h, [float]$radius = 24) {
    $img = [System.Drawing.Image]::FromFile((Join-Path $shots $file))
    $shadow = New-RoundedPath ($x + 12) ($y + 16) $w $h $radius
    $g.FillPath((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(110, 0, 0, 0))), $shadow); $shadow.Dispose()
    $clip = New-RoundedPath $x $y $w $h $radius; $state = $g.Save(); $g.SetClip($clip)
    $scale = [Math]::Max($w / $img.Width, $h / $img.Height); $dw = $img.Width * $scale; $dh = $img.Height * $scale
    $g.DrawImage($img, $x + ($w - $dw) / 2, $y + ($h - $dh) / 2, $dw, $dh); $g.Restore($state)
    $g.DrawPath((New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(110, 167, 234, 108), 2)), $clip)
    $clip.Dispose(); $img.Dispose()
}
function Add-Header($g, [string]$chapter, [string]$title, [string]$subtitle) {
    Add-Text $g $chapter 84 54 22 "#A7EA6C" "Bold" 900
    Add-Text $g $title 82 96 58 "#F4F8F5" "Bold" 1500
    Add-Text $g $subtitle 86 182 24 "#AAB9AE" "Regular" 1500
}
function Add-Feature($g, [string]$title, [string]$desc, [float]$x, [float]$y, [float]$w, [float]$h) {
    $path = New-RoundedPath $x $y $w $h 20
    $g.FillPath((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(235, 20, 33, 25))), $path)
    $g.DrawPath((New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(58, 167, 234, 108), 1)), $path)
    Add-Text $g $title ($x + 26) ($y + 22) 29 "#F4F8F5" "Bold" ($w - 40) 48
    Add-Text $g $desc ($x + 26) ($y + 78) 20 "#A6B6AA" "Regular" ($w - 42) ($h - 88)
    $path.Dispose()
}
function Save-Scene($bmp, $g, [string]$name) {
    $g.Dispose(); $bmp.Save((Join-Path $outDir $name), [System.Drawing.Imaging.ImageFormat]::Jpeg); $bmp.Dispose()
}

# 01 Hero uses existing image; scenes start at 02.
$b = New-Base; $bmp = $b[0]; $g = $b[1]
Add-Header $g "01 / 游戏与账户" "一个入口，管好所有游戏实例" "离线账户与微软正版会话同时支持；版本安装、导入和启动不再分散。"
Add-Shot $g "10-game-instance.jpg" 84 282 1080 598
Add-Shot $g "09-game-wizard.jpg" 1210 270 620 345
Add-Feature $g "账户与版本" "离线账户 / BYO Azure 微软登录`nVanilla · Fabric · Quilt`nForge · NeoForge 官方安装器`n导入现有 .minecraft" 1210 650 620 240
Save-Scene $bmp $g "02-install.jpg"

$b = New-Base; $bmp = $b[0]; $g = $b[1]
Add-Header $g "02 / 启动与模组" "从点击开始，到进入世界" "完整启动参数、进程会话、日志、退出码与基础崩溃诊断。"
Add-Shot $g "11-forge-running.jpg" 84 270 1120 662
Add-Feature $g "启动与加入" "微软正版 / 离线模式`n服务器自动加入本机端口`n窗口尺寸、内存、Java 设置" 1250 270 580 196
Add-Feature $g "Mods 管理" "本地 jar 导入、启停与回收`n启动前异常退出诊断`n实时日志与导出" 1250 492 580 196
Add-Pill $g "Forge 1.20.1 实机运行" 1250 738 22
Save-Scene $bmp $g "03-launch.jpg"

$b = New-Base; $bmp = $b[0]; $g = $b[1]
Add-Header $g "03 / 资源中心" "模组、资源包、光影，一站配齐" "Modrinth 无需密钥；CurseForge 通过可选 API Key 接入。"
Add-Feature $g "双资源源" "Modrinth · CurseForge`n按项目类型、MC 版本和加载器过滤`n搜索结果、版本列表与主文件解析" 84 280 860 220
Add-Feature $g "安全下载" "SHA-512 / SHA-1 校验`n先写临时文件再原子替换`n旧文件保留 .bak" 976 280 860 220
Add-Feature $g "依赖与前置" "Modrinth 必需前置自动递归安装`n可选依赖不自动加入`nIris / Oculus / OptiFine 光影前置检测" 84 530 860 220
Add-Feature $g "覆盖内容" "模组 · 资源包 · 光影`n直接安装到实例对应目录`n运行中的实例禁止修改内容" 976 530 860 220
Add-Pill $g "MODRINTH" 86 800 26
Add-Pill $g "CURSEFORGE" 338 800 26
Add-Pill $g "SHA-512 VERIFIED" 620 800 26
Save-Scene $bmp $g "04-content.jpg"

$b = New-Base; $bmp = $b[0]; $g = $b[1]
Add-Header $g "04 / 皮肤与披风" "查询、编辑、上传，一套完成" "公开皮肤查询 + 64×64 像素编辑器 + 正版账户操作。"
Add-Shot $g "12-skin-studio.jpg" 150 240 1620 830
Save-Scene $bmp $g "05-skin.jpg"

$b = New-Base; $bmp = $b[0]; $g = $b[1]
Add-Header $g "05 / AI 模组工坊" "把想法交给 AI，从源码走到构建" "OpenAI 兼容接口或本机 Ollama；API Key 使用系统安全存储。"
Add-Feature $g "01 描述功能" "填写模组名称、Mod ID`nJava 包名、主类名`n自然语言描述玩法" 84 290 420 245
Add-Feature $g "02 生成源码" "动态解析 Yarn / Loader / Fabric API`nFabric Loom 项目模板`n主类源码写入隔离目录" 558 290 420 245
Add-Feature $g "03 Gradle 构建" "Java 21 + Gradle 构建编排`n捕获并展示构建日志`n查找 build/libs 输出 jar" 1032 290 420 245
Add-Feature $g "04 确认安装" "构建成功后手动确认`n复制 jar 到实例 Mods`n未构建源码不会进入 Mods" 1506 290 330 245
Add-Feature $g "受控工作区" "ai-projects 目录边界`n路径穿越校验`n模型返回 JSON 解析与标识符校验" 84 590 860 220
Add-Feature $g "接口配置" "默认地址 http://127.0.0.1:11434/v1`n模型 ID 与 API Key 独立配置`n支持 OpenAI 兼容云端服务" 976 590 860 220
Add-Pill $g "OPENAI COMPATIBLE" 86 864 24
Add-Pill $g "LOCAL OLLAMA" 470 864 24
Add-Pill $g "FABRIC LOOM" 770 864 24
Save-Scene $bmp $g "06-ai.jpg"

$b = New-Base; $bmp = $b[0]; $g = $b[1]
Add-Header $g "06 / 服务端工作台" "开服、管服、备份，留在本机" "服务器进程与界面分离；关闭窗口后继续运行，后台服务常驻。"
Add-Shot $g "03-overview.jpg" 84 270 860 475
Add-Shot $g "04-console.jpg" 976 270 860 475
Add-Shot $g "06-properties.jpg" 84 550 860 410
Add-Shot $g "07-backups.jpg" 976 550 860 410
Save-Scene $bmp $g "07-server.jpg"

$b = New-Base; $bmp = $b[0]; $g = $b[1]
Add-Header $g "07 / 本地优先" "所有数据，都在自己手里" "MC-Ops 0.3.0 — 本地 Minecraft 启动器与服务器工作台。"
Add-Feature $g "服务端能力" "Vanilla / Paper 安装与 Java 21 准备`nEULA 门禁、启停、自动重启熔断`n玩家 OP / 白名单 / 封禁 / 踢出`nserver.properties 保留注释编辑`n一致快照备份、恢复前自动备份与回滚`n每 6/12/24/48/168 小时自动备份" 84 300 1120 520
Add-Feature $g "桌面体验" "Windows 托盘常驻`n后台服务异常清理残留 Java`n本地命名管道通信 + 随机令牌`n渲染进程沙箱、上下文隔离、CSP`nMIT License · Public Preview" 1250 300 580 520
Save-Scene $bmp $g "08-workflow.jpg"

Write-Output "Generated full-tour scenes in $outDir"
