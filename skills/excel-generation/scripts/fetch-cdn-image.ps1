param([Parameter(Mandatory=$true)][uri]$ImageUrl)
$ErrorActionPreference = 'Stop'
$allowed = @('mlstatic.com','media-amazon.com','ssl-images-amazon.com','images-amazon.com')
$limit = 8388608
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
for ($hop=0; $hop -lt 4; $hop++) {
    $domain = $ImageUrl.DnsSafeHost.ToLowerInvariant()
    $domainMatched = $allowed | Where-Object { $domain -eq $_ -or $domain.EndsWith('.'+$_) }
    if ($ImageUrl.Scheme -ne 'https' -or $ImageUrl.Port -ne 443 -or $ImageUrl.UserInfo -or !$domainMatched) {
        throw 'Unsupported image origin.'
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
            $ImageUrl = [uri]::new($ImageUrl, $response.Headers['Location'])
            continue
        }
        if ([int]$response.StatusCode -ne 200 -or $response.ContentLength -gt $limit) { throw 'Invalid image response.' }
        $inputStream = $response.GetResponseStream()
        $result = [IO.MemoryStream]::new()
        try {
            $buffer = [byte[]]::new(65536)
            while (($count = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                if ($result.Length + $count -gt $limit) { throw 'Image too large.' }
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
throw 'Too many redirects.'
