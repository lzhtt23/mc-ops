$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$promo = Join-Path $root "docs\promo"
$ff = $env:MCOPS_FFMPEG
if (-not $ff) {
    $ff = Get-ChildItem "$env:LOCALAPPDATA\Overwolf\Extensions" -Recurse -Filter "ffmpeg.exe" -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
}
if (-not $ff -or -not (Test-Path $ff)) { throw "ffmpeg not found. Set MCOPS_FFMPEG to ffmpeg.exe." }

$hero = Join-Path $promo "01-hero.jpg"
$features = Join-Path $promo "02-features.jpg"
$release = Join-Path $promo "03-release.jpg"
$end = Join-Path $promo "04-endcard.jpg"
$out = Join-Path $promo "MC-Ops-0.3.0-promo.mp4"

$filter = @"
[0:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1+0.035*on/180':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=6,setpts=PTS-STARTPTS,fps=30,settb=1/30[v0];
[1:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1.035-0.025*on/180':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=6,setpts=PTS-STARTPTS,fps=30,settb=1/30[v1];
[2:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1+0.03*on/150':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=5,setpts=PTS-STARTPTS,fps=30,settb=1/30[v2];
[3:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='1+0.018*on/120':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=30,trim=duration=4,setpts=PTS-STARTPTS,fps=30,settb=1/30[v3];
[v0][v1]xfade=transition=fade:duration=0.6:offset=5.4[x1];
[x1][v2]xfade=transition=fade:duration=0.6:offset=10.8[x2];
[x2][v3]xfade=transition=fade:duration=0.6:offset=15.3,format=yuv420p[v]
"@

$audio = "aevalsrc=0.075*sin(2*PI*110*t)+0.05*sin(2*PI*164.81*t)+0.04*sin(2*PI*220*t)+0.025*sin(2*PI*329.63*t):s=48000:d=19.7"

& $ff -y `
    -loop 1 -framerate 30 -t 6 -i $hero `
    -loop 1 -framerate 30 -t 6 -i $features `
    -loop 1 -framerate 30 -t 5 -i $release `
    -loop 1 -framerate 30 -t 4 -i $end `
    -f lavfi -i $audio `
    -filter_complex $filter `
    -map "[v]" -map 4:a `
    -af "tremolo=f=0.18:d=0.25,lowpass=f=1400,afade=t=in:st=0:d=1.5,afade=t=out:st=17.4:d=2.3,volume=0.65" `
    -c:v libx264 -preset medium -crf 20 -r 30 -pix_fmt yuv420p `
    -c:a aac -b:a 160k -movflags +faststart -shortest $out

$poster = Join-Path $promo "video-poster.jpg"
& $ff -y -ss 2.0 -i $out -frames:v 1 -q:v 2 $poster
Write-Output "Generated $out"
Write-Output "Generated $poster"
