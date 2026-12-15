$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$promo = Join-Path $root "docs\promo"
$scenes = Join-Path $promo "scenes"
$ff = $env:MCOPS_FFMPEG
if (-not $ff) {
    $ff = Get-ChildItem "$env:LOCALAPPDATA\Overwolf\Extensions" -Recurse -Filter "ffmpeg.exe" -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
}
if (-not $ff -or -not (Test-Path $ff)) { throw "ffmpeg not found. Set MCOPS_FFMPEG to ffmpeg.exe." }

$music = Join-Path $promo "tour-music.wav"
if (-not (Test-Path $music)) {
    & python (Join-Path $root "scripts\generate-tour-music.py") $music
    if ($LASTEXITCODE -ne 0) { throw "music synthesis failed" }
}

$out = Join-Path $promo "MC-Ops-0.3.0-full-tour.mp4"
$poster = Join-Path $promo "full-tour-poster.jpg"
$filter = @"
[0:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1+0.03*on/150':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=5,setpts=PTS-STARTPTS,fps=30,settb=1/30[v0];
[1:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1.025-0.018*on/180':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=6,setpts=PTS-STARTPTS,fps=30,settb=1/30[v1];
[2:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1+0.022*on/180':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=6,setpts=PTS-STARTPTS,fps=30,settb=1/30[v2];
[3:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1.022-0.018*on/180':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=6,setpts=PTS-STARTPTS,fps=30,settb=1/30[v3];
[4:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1+0.022*on/150':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=5,setpts=PTS-STARTPTS,fps=30,settb=1/30[v4];
[5:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1.02-0.015*on/180':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=6,setpts=PTS-STARTPTS,fps=30,settb=1/30[v5];
[6:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1+0.018*on/210':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=7,setpts=PTS-STARTPTS,fps=30,settb=1/30[v6];
[7:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1+0.015*on/120':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=4,setpts=PTS-STARTPTS,fps=30,settb=1/30[v7];
[v0][v1]xfade=transition=fade:duration=0.6:offset=4.4[x1];
[x1][v2]xfade=transition=fade:duration=0.6:offset=9.8[x2];
[x2][v3]xfade=transition=fade:duration=0.6:offset=15.2[x3];
[x3][v4]xfade=transition=fade:duration=0.6:offset=20.6[x4];
[x4][v5]xfade=transition=fade:duration=0.6:offset=25.0[x5];
[x5][v6]xfade=transition=fade:duration=0.6:offset=30.4[x6];
[x6][v7]xfade=transition=fade:duration=0.6:offset=36.8,format=yuv420p[v]
"@

& $ff -y `
    -loop 1 -framerate 30 -t 5 -i (Join-Path $promo "01-hero.jpg") `
    -loop 1 -framerate 30 -t 6 -i (Join-Path $scenes "02-install.jpg") `
    -loop 1 -framerate 30 -t 6 -i (Join-Path $scenes "03-launch.jpg") `
    -loop 1 -framerate 30 -t 6 -i (Join-Path $scenes "04-content.jpg") `
    -loop 1 -framerate 30 -t 5 -i (Join-Path $scenes "05-skin.jpg") `
    -loop 1 -framerate 30 -t 6 -i (Join-Path $scenes "06-ai.jpg") `
    -loop 1 -framerate 30 -t 7 -i (Join-Path $scenes "07-server.jpg") `
    -loop 1 -framerate 30 -t 4 -i (Join-Path $promo "04-endcard.jpg") `
    -i $music `
    -filter_complex $filter `
    -map "[v]" -map 8:a `
    -c:v libx264 -preset medium -crf 19 -r 30 -pix_fmt yuv420p `
    -c:a aac -b:a 192k -movflags +faststart -shortest $out

& $ff -y -ss 3 -i $out -frames:v 1 -update 1 -q:v 2 $poster
Write-Output "Generated $out"
Write-Output "Generated $poster"
