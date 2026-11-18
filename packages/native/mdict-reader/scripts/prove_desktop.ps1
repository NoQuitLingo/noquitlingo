param(
    [string]$DictionaryRoot,
    [string]$Word = "apple",
    [string]$ImageKey,
    [string]$AudioKey
)
$ErrorActionPreference = "Stop"
$nativeRoot = Split-Path $PSScriptRoot -Parent

# Trusted operator entry point, not renderer IPC. Folder management is P1.
if (-not $DictionaryRoot) {
    Add-Type -AssemblyName System.Windows.Forms
    $picker = New-Object System.Windows.Forms.FolderBrowserDialog
    $picker.Description = "Select the folder containing the original MDX/MDD (read-only, no import)"
    if ($picker.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { return }
    $DictionaryRoot = $picker.SelectedPath
    $picker.Dispose()
}
$DictionaryRoot = (Resolve-Path -LiteralPath $DictionaryRoot).Path
$mdxs = @(Get-ChildItem -LiteralPath $DictionaryRoot -File | Where-Object { $_.Extension -ieq ".mdx" })
if ($mdxs.Count -ne 1) { throw "P0 expects one MDX in the selected dictionary folder." }
$mdx = $mdxs[0]
$mdd = [System.IO.Path]::ChangeExtension($mdx.Name, ".mdd")
$css = Get-ChildItem -LiteralPath $DictionaryRoot -File | Where-Object { $_.Extension -ieq ".css" } | Sort-Object Name | Select-Object -First 1

cargo build --locked --release --manifest-path "$nativeRoot/Cargo.toml" --bin mdict-proof
if ($LASTEXITCODE -ne 0) { throw "Native helper build failed." }
$arguments = @("--root", $DictionaryRoot, "--mdx", $mdx.Name, "--query", $Word)
if (Test-Path -LiteralPath (Join-Path $DictionaryRoot $mdd)) { $arguments += @("--mdd", $mdd) }
if ($css) { $arguments += @("--css", $css.Name) }
if ($ImageKey) { $arguments += @("--image", $ImageKey) }
if ($AudioKey) { $arguments += @("--audio", $AudioKey) }
& "$nativeRoot/target/release/mdict-proof.exe" @arguments
if ($LASTEXITCODE -ne 0) { throw "Direct-reader proof failed. No copy/conversion fallback is permitted." }
