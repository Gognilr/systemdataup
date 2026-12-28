# Windows PowerShell (STA): one source for the browser artwork and Windows icon.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
$repoRoot = Split-Path -Parent $PSScriptRoot
$brand = Join-Path $repoRoot 'src\src\BackupMonitor.Api\wwwroot\assets\brand'
$source = Join-Path $brand 'backupmonitor-mark.svg'
$raw = [IO.File]::ReadAllText($source)
[xml] $svg = $raw
$svg.PreserveWhitespace = $true
$svg.LoadXml($raw)
$mark = $svg.SelectSingleNode('//*[@id="leevun-mark"]')
if (-not $mark -or $svg.DocumentElement.GetAttribute('viewBox') -ne '0 0 128 128') { throw 'Expected the 128-unit brand mark.' }
$drawings = @(
    foreach ($shape in $mark.ChildNodes) {
        if ($shape.NodeType -ne [Xml.XmlNodeType]::Element) { continue }
        if ($shape.LocalName -ne 'path' -or $shape.HasAttribute('transform') -or $shape.Attributes.Count -ne 2 -or -not $shape.HasAttribute('d') -or -not $shape.HasAttribute('fill')) { throw 'Unsupported mark shape; expected path with d and fill only.' }
        [pscustomobject]@{ Geometry=[Windows.Media.Geometry]::Parse($shape.GetAttribute('d')); Brush=[Windows.Media.BrushConverter]::new().ConvertFromInvariantString($shape.GetAttribute('fill')) }
    }
)
if (-not $drawings.Count) { throw 'Empty mark.' }
# Downsample the actual paths; no hand-redrawn Windows approximation.
$images = foreach ($size in 16,24,32,48,64,128,256) {
    $visual = [Windows.Media.DrawingVisual]::new()
    $dc = $visual.RenderOpen()
    try {
        $dc.PushTransform([Windows.Media.ScaleTransform]::new($size/128.0, $size/128.0))
        foreach ($part in $drawings) { $dc.DrawGeometry($part.Brush, $null, $part.Geometry) }
        $dc.Pop()
    } finally { $dc.Close() }
    $bitmap = [Windows.Media.Imaging.RenderTargetBitmap]::new($size,$size,96,96,[Windows.Media.PixelFormats]::Pbgra32)
    $bitmap.Render($visual)
    $encoder = [Windows.Media.Imaging.PngBitmapEncoder]::new()
    $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
    $memory = [IO.MemoryStream]::new()
    try { $encoder.Save($memory); [pscustomobject]@{ Size=$size; Bytes=$memory.ToArray() } }
    finally { $memory.Dispose() }
}
$outputIcon = Join-Path $repoRoot 'src\assets\backupmonitor.ico'
$stream = [IO.MemoryStream]::new()
$writer = [IO.BinaryWriter]::new($stream)
try {
    $writer.Write([UInt16]0); $writer.Write([UInt16]1); $writer.Write([UInt16]$images.Count)
    $offset = 6 + 16 * $images.Count
    foreach ($image in $images) {
        $dimension = [byte]($image.Size % 256)
        $writer.Write($dimension); $writer.Write($dimension); $writer.Write([UInt16]0)
        $writer.Write([UInt16]1); $writer.Write([UInt16]32); $writer.Write([UInt32]$image.Bytes.Length); $writer.Write([UInt32]$offset)
        $offset += $image.Bytes.Length
    }
    foreach ($image in $images) { $writer.Write([byte[]]$image.Bytes) }
    $writer.Flush()
    [IO.File]::WriteAllBytes($outputIcon, $stream.ToArray())
} finally { $writer.Dispose(); $stream.Dispose() }

# Keep the wordmark's text/layout unchanged. All three SVGs remain standalone
# (external image references inside SVG favicons are not portable).
Copy-Item -LiteralPath $source -Destination (Join-Path $brand 'favicon.svg') -Force
$wordFile = Join-Path $brand 'backupmonitor-wordmark.svg'
$word = [IO.File]::ReadAllText($wordFile)
$pattern = '(?s)<g id="leevun-mark">.*?</g>'
$sourceGroup = [regex]::Match($raw,$pattern)
if (-not $sourceGroup.Success -or [regex]::Matches($word,$pattern).Count -ne 1) { throw 'Expected a unique embedded mark in wordmark.' }
[IO.File]::WriteAllText($wordFile,[regex]::Replace($word,$pattern,$sourceGroup.Value),[Text.UTF8Encoding]::new($false))
Get-Item -LiteralPath $outputIcon | Select-Object FullName,Length
