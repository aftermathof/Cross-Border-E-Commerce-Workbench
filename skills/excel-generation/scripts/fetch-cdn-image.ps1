param([Parameter(Mandatory=$true)][uri]$ImageUrl, [switch]$MercadoOnly)
$ErrorActionPreference = 'Stop'
# Keep stdout binary and stderr machine-readable across Windows console code pages.
trap {
    $reason = 'CDN_NETWORK'
    for ($cause = $_.Exception; $null -ne $cause; $cause = $cause.InnerException) {
        if ($cause.Message -cmatch '^CDN_(LIMIT|ORIGIN|REDIRECT|HTTP_[0-9]{3})$') {
            $reason = $cause.Message
            break
        }
        if ($cause -is [Net.WebException]) {
            if ($cause.Response -is [Net.HttpWebResponse]) {
                $reason = 'CDN_HTTP_' + [int]$cause.Response.StatusCode
                $cause.Response.Close()
            } elseif ($cause.Status -eq [Net.WebExceptionStatus]::Timeout) { $reason = 'CDN_TIMEOUT' }
            break
        }
    }
    [Console]::Error.WriteLine($reason)
    exit 1
}
$allowed = @('mlstatic.com','media-amazon.com','ssl-images-amazon.com','images-amazon.com')
if ($MercadoOnly) { $allowed = @('mlstatic.com') }
$limit = 8388608
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
for ($hop=0; $hop -lt 4; $hop++) {
    $domain = $ImageUrl.DnsSafeHost.ToLowerInvariant()
    $domainMatched = $allowed | Where-Object { $domain -eq $_ -or $domain.EndsWith('.'+$_) }
    if ($ImageUrl.Scheme -ne 'https' -or $ImageUrl.Port -ne 443 -or $ImageUrl.UserInfo -or !$domainMatched) {
        throw 'CDN_ORIGIN'
    }
    $request = [Net.HttpWebRequest]::Create($ImageUrl)
    $request.AllowAutoRedirect = $false
    $request.Timeout = 12000
    $request.ReadWriteTimeout = 8000
    $request.UserAgent = 'Mozilla/5.0'
    $request.Accept = 'image/*'
    $response = $request.GetResponse()
    try {
        if ([int]$response.StatusCode -in @(301,302,303,307,308)) {
            if (!$response.Headers['Location']) { throw 'CDN_REDIRECT' }
            $ImageUrl = [uri]::new($ImageUrl, $response.Headers['Location'])
            continue
        }
        if ([int]$response.StatusCode -ne 200) { throw ('CDN_HTTP_' + [int]$response.StatusCode) }
        if ($response.ContentLength -gt $limit) { throw 'CDN_LIMIT' }
        $inputStream = $response.GetResponseStream()
        $result = [IO.MemoryStream]::new()
        try {
            $buffer = [byte[]]::new(65536)
            while (($count = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                if ($result.Length + $count -gt $limit) { throw 'CDN_LIMIT' }
                $result.Write($buffer,0,$count)
            }
            $result.Position = 0
            $result.CopyTo([Console]::OpenStandardOutput())
        }
        finally { $result.Dispose(); $inputStream.Dispose() }
        exit 0
    }
    finally { $response.Close() }
}
throw 'CDN_REDIRECT'
