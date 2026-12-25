param(
    [ValidatePattern('^[A-Za-z0-9_.-]+$')][string] $Login = 'user',
    [ValidatePattern('^[A-Za-z0-9_./:@-]+$')][string] $Context,
    [string] $IdentityFile,
    [switch] $Managed
)
$ErrorActionPreference = 'Stop'
$output = Join-Path $PSScriptRoot '../managed/out'
New-Item -ItemType Directory -Force -Path $output | Out-Null
$file = Join-Path $output ('preflight-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.txt')
$options = @('-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no', '-o', 'ConnectTimeout=10', '-o', 'NumberOfPasswordPrompts=1')
if ($IdentityFile) { $options += @('-o', 'IdentitiesOnly=yes', '-i', $IdentityFile) }
$script = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'preflight.sh')).Replace("`r", '')
if ($Managed) {
    $script += "`n" + (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'managed-status.sh')).Replace("`r", '')
}
# The SSH client prompts on the console. Only the remote command's stdout
# is recorded. The remote script reads no Secrets or kubeconfig credentials.
Write-Host "Checking $Login@k8-cp1. Use the local SSH prompt only."
$script | ssh.exe @options "$Login@k8-cp1" "tr -d '\r' | sh -s -- $Context" | Tee-Object -FilePath $file
if ($LASTEXITCODE -ne 0) { throw "Preflight failed. Partial report at $file" }
Write-Host "Report saved to $file"
