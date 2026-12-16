# =====================================================================
#  MitaSync.ps1 - Dong bo cham cong MITA Pro -> App Nhan su
#  Chay tren may tinh cai MITA Pro. Doc gio cham tu co so du lieu cua
#  MITA Pro (Access .mdb/.accdb hoac SQL Server) va gui len app.
#  MITA Pro van dung binh thuong, chuong trinh nay chi DOC du lieu.
#
#  Cach dung (chay file CaiDat-MitaSync.bat la du):
#    MitaSync.ps1 -Install    : cai lich tu chay hang ngay + chay thu 1 lan
#    MitaSync.ps1             : dong bo ngay
#    MitaSync.ps1 -Discover   : ghi cau truc du lieu ra file de gui ky thuat
#    MitaSync.ps1 -Uninstall  : go lich tu chay
# =====================================================================
param([switch]$Install, [switch]$Uninstall, [switch]$Discover, [int]$Days = 0, [switch]$Is32)

$ProjectId = '__PROJECT__'
$ApiKey    = '__APIKEY__'
$SyncKey   = '__KEY__'
$RunTimes  = @(__TIMES__)
$AgentVer  = 'MitaSync 1.1'

# De trong = tu do tim. Neu tu do sai, dien tay:
#   Access : $DbPath  = 'C:\Program Files (x86)\Mita Pro\Data\MitaPro.mdb'
#   SQL    : $SqlConn = 'Server=.\SQLEXPRESS;Database=MITAPRO;Integrated Security=True'
$DbPath  = ''
$SqlConn = ''
# Neu file Access cua MITA Pro co mat khau, dien vao day:
$DbPassword = ''

$ErrorActionPreference = 'Stop'
$IC = [Globalization.CultureInfo]::InvariantCulture
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$LogFile = Join-Path $Dir 'MitaSync.log'
$StateFile = Join-Path $Dir 'MitaSync.state'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { [Net.ServicePointManager]::SecurityProtocol = 3072 }

function Log($m) {
  $l = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss', $IC) + '  ' + $m
  Write-Host $l
  try { Add-Content -Path $LogFile -Value $l -Encoding UTF8 } catch {}
}
function Self32 {
  # Driver Access cu (Jet) chi chay o PowerShell 32-bit
  $ps32 = Join-Path $env:WINDIR 'SysWOW64\WindowsPowerShell\v1.0\powershell.exe'
  if ([IntPtr]::Size -eq 8 -and -not $Is32 -and (Test-Path $ps32)) { return $ps32 }
  return $null
}

# ---------------- Lich tu chay ----------------
if ($Uninstall) {
  foreach ($t in $RunTimes) { $n = 'MitaSync_' + $t.Replace(':', ''); schtasks /Delete /TN $n /F 2>$null | Out-Null }
  Log 'Da go lich tu chay.'; exit 0
}
if ($Install) {
  $me = $MyInvocation.MyCommand.Path
  foreach ($t in $RunTimes) {
    $n = 'MitaSync_' + $t.Replace(':', '')
    $cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"' + $me + '\"'
    schtasks /Create /TN $n /TR $cmd /SC DAILY /ST $t /F | Out-Null
    Log ('Da cai lich tu chay luc ' + $t + ' hang ngay (' + $n + ')')
  }
  Log 'Chay thu dong bo lan dau...'
}

# ---------------- Ket noi co so du lieu ----------------
$NotReg = 'not registered|khong duoc dang ky|không được đăng ký|chua duoc dang ky'
$Locked = 'in use|already opened|exclusive|locked|could not use|cannot open|being used|dang duoc su dung|đang được sử dụng|permission|denied'
function Open-Access($path) {
  # Mo file Access chi doc; neu MITA Pro dang khoa file thi mo ban sao trong thu muc TEMP
  $ext = [IO.Path]::GetExtension($path).ToLower()
  $provs = @('Microsoft.ACE.OLEDB.16.0', 'Microsoft.ACE.OLEDB.12.0')
  if ($ext -eq '.mdb') { $provs += 'Microsoft.Jet.OLEDB.4.0' }
  $pw = $(if ($DbPassword) { ";Jet OLEDB:Database Password=$DbPassword" } else { '' })
  $errs = @(); $copy = $null
  foreach ($src in @($path, 'COPY')) {
    if ($src -eq 'COPY') {
      if (-not ($errs -match $Locked)) { break }
      $copy = Join-Path $env:TEMP ('MitaSync_copy' + $ext)
      try { Copy-Item -LiteralPath $path -Destination $copy -Force; $src = $copy } catch { $errs += ('Sao chep file loi: ' + $_.Exception.Message); break }
    }
    foreach ($p in $provs) {
      try { $c = New-Object System.Data.OleDb.OleDbConnection("Provider=$p;Data Source=$src;Mode=Read$pw;Persist Security Info=False;"); $c.Open(); return $c }
      catch { $errs += ($p + ': ' + $_.Exception.Message.Trim()) }
    }
  }
  throw ('ACCESS|' + ($errs -join ' || '))
}
function Open-Sql($cs) { $c = New-Object System.Data.SqlClient.SqlConnection($cs); $c.Open(); return $c }
function Query($conn, $sql) {
  $cmd = $conn.CreateCommand(); $cmd.CommandText = $sql; $cmd.CommandTimeout = 120
  $t = New-Object System.Data.DataTable; $r = $cmd.ExecuteReader(); $t.Load($r); $r.Close(); return ,$t
}
function Get-Tables($conn) {
  if ($conn -is [System.Data.OleDb.OleDbConnection]) {
    $s = $conn.GetSchema('Tables'); $out = @()
    foreach ($row in $s.Rows) { if ($row.TABLE_TYPE -eq 'TABLE') { $out += [string]$row.TABLE_NAME } }
    return $out
  }
  $t = Query $conn "SELECT TABLE_SCHEMA + '.' + TABLE_NAME AS N FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE='BASE TABLE'"
  $out = @(); foreach ($row in $t.Rows) { $out += [string]$row.N }; return $out
}
function Q($conn, $name) {
  if ($conn -is [System.Data.OleDb.OleDbConnection]) { return '[' + $name + ']' }
  return (($name -split '\.') | ForEach-Object { '[' + $_ + ']' }) -join '.'
}
function Get-Cols($conn, $table) {
  $t = Query $conn ('SELECT TOP 1 * FROM ' + (Q $conn $table))
  $out = @(); foreach ($c in $t.Columns) { $out += New-Object PSObject -Property @{ Name = $c.ColumnName; Type = $c.DataType.Name } }
  return $out
}
function Find-AccessFiles {
  $roots = @(${env:ProgramFiles(x86)}, $env:ProgramFiles, 'C:\', 'D:\', 'E:\', [Environment]::GetFolderPath('MyDocuments'), [Environment]::GetFolderPath('Desktop')) | Where-Object { $_ -and (Test-Path $_) }
  $dirs = @()
  foreach ($r in $roots) { try { $dirs += Get-ChildItem -Path $r -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'mita|ronald|cham ?cong|attendance|wise' } } catch {} }
  $files = @()
  foreach ($d in $dirs) { try { $files += Get-ChildItem -Path $d.FullName -Recurse -Include *.mdb, *.accdb -ErrorAction SilentlyContinue } catch {} }
  return $files | Sort-Object Length -Descending
}
function Find-SqlConns {
  $out = @()
  foreach ($k in @('HKLM:\SOFTWARE\Microsoft\Microsoft SQL Server\Instance Names\SQL', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Microsoft SQL Server\Instance Names\SQL')) {
    if (Test-Path $k) { (Get-Item $k).Property | ForEach-Object { if ($_ -eq 'MSSQLSERVER') { $out += '.' } else { $out += ('.\' + $_) } } }
  }
  return $out | Select-Object -Unique
}
$PunchRe = '^(dbo\.)?(checkinout|checkinoutdata|att_?log|attlog|chamcong|dulieuchamcong|dulieu_chamcong|tbl_?checkinout|checkinoutlog)$'
$UserRe  = '^(dbo\.)?(userinfo|userinfor|nhanvien|tblnhanvien|employee|employees|user_?info|tbl_?userinfo)$'

function Connect-Mita {
  if ($SqlConn) { return @{ Conn = (Open-Sql $SqlConn); Info = 'SQL ' + $SqlConn } }
  $files = $(if ($DbPath) { @(Get-Item -LiteralPath $DbPath) } else { @(Find-AccessFiles) })
  $tried = @(); $allErr = @()
  foreach ($f in $files) {
    try {
      $c = Open-Access $f.FullName
      if ($DbPath -or ((Get-Tables $c) -match $PunchRe)) { return @{ Conn = $c; Info = 'Access ' + $f.FullName } }
      $c.Close(); $tried += ($f.FullName + ' (khong co bang cham cong)')
    } catch {
      $m = $_.Exception.Message -replace '^ACCESS\|', ''
      $tried += ($f.FullName + ' => ' + $m); $allErr += ($m -split ' \|\| ')
    }
  }
  if (-not $DbPath) {
    foreach ($srv in (Find-SqlConns)) {
      try {
        $m = Open-Sql ("Server=$srv;Database=master;Integrated Security=True;Connect Timeout=5")
        $dbs = Query $m "SELECT name FROM sys.databases WHERE database_id > 4"; $m.Close()
        foreach ($d in $dbs.Rows) {
          try { $cs = "Server=$srv;Database=$($d.name);Integrated Security=True"; $c = Open-Sql $cs; if ((Get-Tables $c) -match $PunchRe) { return @{ Conn = $c; Info = 'SQL ' + $cs } }; $c.Close() } catch {}
        }
      } catch { $tried += ('SQL ' + $srv + ' => ' + $_.Exception.Message) }
    }
  }
  foreach ($t in $tried) { Log ('  Da thu: ' + $t) }
  if (-not $files.Count -and -not $tried.Count) { throw 'Khong tim thay file du lieu MITA Pro (.mdb/.accdb) hay SQL Server. Dien duong dan vao $DbPath o dau file MitaSync.ps1.' }
  # Chi chuyen sang 32-bit khi moi loi deu la "driver chua dang ky"
  $real = @($allErr | Where-Object { $_ -and ($_ -notmatch $NotReg) })
  if ($allErr.Count -and -not $real.Count -and [IntPtr]::Size -eq 8 -and -not $Is32) { return @{ Need32 = $true } }
  $first = $(if ($real.Count) { $real[0] } elseif ($allErr.Count) { $allErr[0] } else { $tried[0] })
  $hint = ''
  if ($first -match 'password|mat khau|mật khẩu') { $hint = ' => File co mat khau: dien $DbPassword o dau file MitaSync.ps1.' }
  elseif ($first -match $NotReg) { $hint = ' => Cai "Microsoft Access Database Engine 2016 Redistributable" (ban x86, hoac x64 neu may dung Office 64-bit) roi chay lai.' }
  elseif ($first -match $Locked) { $hint = ' => File dang bi khoa: tat MITA Pro roi chay lai de kiem tra.' }
  $f0 = $(if ($files.Count) { $files[0].FullName } else { '' })
  throw ('Khong mo duoc du lieu MITA Pro ' + $f0 + ' : ' + $first + $hint)
}

# ---------------- Gui len app ----------------
function J($s) {
  $s = [string]$s; $sb = New-Object Text.StringBuilder
  foreach ($ch in $s.ToCharArray()) {
    $c = [int]$ch
    if ($ch -eq '"') { [void]$sb.Append('\"') } elseif ($ch -eq '\') { [void]$sb.Append('\\') }
    elseif ($c -lt 32) { [void]$sb.Append(('\u{0:x4}' -f $c)) } else { [void]$sb.Append($ch) }
  }
  return '"' + $sb.ToString() + '"'
}
function FStr($s) { return '{"stringValue":' + (J $s) + '}' }
function Send-Doc($date, $rowsJson, $info, $err, $count) {
  $now = [DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", $IC)
  $body = '{"fields":{"key":' + (FStr $SyncKey) + ',"date":' + (FStr $date) + ',"source":' + (FStr 'MITA Pro') + ',"host":' + (FStr $env:COMPUTERNAME) +
    ',"agent":' + (FStr $AgentVer) + ',"info":' + (FStr $info) + ',"error":' + (FStr $err) + ',"count":{"integerValue":"' + $count + '"}' +
    ',"sentAt":{"timestampValue":"' + $now + '"},"rows":{"arrayValue":{' + $(if ($rowsJson) { '"values":[' + $rowsJson + ']' } else { '' }) + '}}}}'
  $url = "https://firestore.googleapis.com/v1/projects/$ProjectId/databases/(default)/documents/attInbox?key=$ApiKey"
  $wc = New-Object System.Net.WebClient
  $wc.Headers.Add('Content-Type', 'application/json; charset=utf-8')
  try { [void]$wc.UploadData($url, 'POST', [Text.Encoding]::UTF8.GetBytes($body)) }
  catch {
    $msg = $_.Exception.Message
    try { $resp = $_.Exception.InnerException.Response; if (-not $resp) { $resp = $_.Exception.Response }; if ($resp) { $msg += ' ' + (New-Object IO.StreamReader($resp.GetResponseStream())).ReadToEnd() } } catch {}
    throw ('Gui len app loi: ' + $msg)
  }
}

# ---------------- Chuong trinh chinh ----------------
$conn = $null
try {
  $cx = Connect-Mita
  if ($cx.Need32) {
    $ps32 = Self32
    if ($ps32) {
      Log 'Chuyen sang PowerShell 32-bit de doc file Access...'
      $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $MyInvocation.MyCommand.Path, '-Is32')
      if ($Discover) { $a += '-Discover' }; if ($Days -gt 0) { $a += @('-Days', $Days) }
      & $ps32 @a; exit $LASTEXITCODE
    }
    throw 'Khong co PowerShell 32-bit de doc file Access.'
  }
  $conn = $cx.Conn; $info = $cx.Info
  Log ('Ket noi: ' + $info)
  $tables = Get-Tables $conn

  if ($Discover) {
    $f = Join-Path $Dir 'MitaSync-cautruc.txt'
    $o = @("Ket noi: $info", "Bang: " + ($tables -join ', '), '')
    foreach ($t in $tables) {
      if ($t -match 'check|att|user|nhanvien|employee|cham|dulieu|machine|dept|phong') {
        try { $cols = Get-Cols $conn $t; $o += "[$t] " + (($cols | ForEach-Object { $_.Name + ':' + $_.Type }) -join ', ')
          $s = Query $conn ('SELECT TOP 3 * FROM ' + (Q $conn $t)); foreach ($r in $s.Rows) { $o += '   ' + (($r.ItemArray | ForEach-Object { [string]$_ }) -join ' | ') } } catch { $o += "[$t] loi: $($_.Exception.Message)" }
      }
    }
    $o | Set-Content -Path $f -Encoding UTF8
    Log "Da ghi cau truc vao $f - gui file nay cho bo phan ky thuat."; exit 0
  }

  $pt = $tables | Where-Object { $_ -match $PunchRe } | Select-Object -First 1
  if (-not $pt) { throw 'Khong thay bang du lieu cham cong (CHECKINOUT...). Chay -Discover va gui file cau truc.' }
  $pc = Get-Cols $conn $pt
  $tCol = $null
  foreach ($want in @('^checktime$', '^timestr$', '^checkdatetime$', '^datetime$', '^thoigian$', '^(time|checkinout|logtime|punchtime)$', 'time|gio', 'date|ngay')) {
    if (-not $tCol) { $tCol = ($pc | Where-Object { $_.Type -eq 'DateTime' -and $_.Name -match $want } | Select-Object -First 1) }
  }
  if (-not $tCol) { $tCol = ($pc | Where-Object { $_.Name -match '^(checktime|timestr|checkdatetime|datetime|time|thoigian)$' } | Select-Object -First 1) }
  $uCol = ($pc | Where-Object { $_.Name -match '^(userenrollnumber|enrollnumber|badgenumber|userid|user_id|pin|machamcong|manv|employeeid|emp_?id|id_?nv)$' } | Select-Object -First 1)
  if (-not $tCol -or -not $uCol) { throw "Bang $pt khong nhan ra cot ma / cot gio. Chay -Discover va gui file cau truc." }

  # Danh sach nguoi: ma hien thi + ten
  $users = @{}
  $ut = $tables | Where-Object { $_ -match $UserRe } | Select-Object -First 1
  if ($ut) {
    $ucs = Get-Cols $conn $ut; $names = $ucs | ForEach-Object { $_.Name }
    $kCol = $names | Where-Object { $_ -ieq $uCol.Name } | Select-Object -First 1
    $codeCol = $names | Where-Object { $_ -match '^(badgenumber|userfullcode|usercode|manv|machamcong|ssn)$' } | Select-Object -First 1
    if ($uCol.Name -match 'enroll') { $codeCol = $kCol }
    $nameCol = $names | Where-Object { $_ -match '^(name|userfullname|username|hoten|tennv|ten|fullname)$' } | Select-Object -First 1
    if ($kCol) {
      $ud = Query $conn ('SELECT * FROM ' + (Q $conn $ut))
      foreach ($r in $ud.Rows) { $users[[string]$r[$kCol]] = @{ Code = $(if ($codeCol) { [string]$r[$codeCol] } else { [string]$r[$kCol] }); Name = $(if ($nameCol) { [string]$r[$nameCol] } else { '' }) } }
    }
  }

  # Khoang ngay can gui: tu lan gui truoc lui 3 ngay (de nhan lai nguoi moi ghep ma), lan dau 7 ngay
  $since = (Get-Date).Date.AddDays(-7)
  if (Test-Path $StateFile) { try { $since = ([DateTime]::ParseExact((Get-Content $StateFile -TotalCount 1).Trim(), 'yyyy-MM-dd HH:mm:ss', $IC)).Date.AddDays(-3) } catch {} }
  if ($Days -gt 0) { $since = (Get-Date).Date.AddDays(-$Days) }
  if ($since -lt (Get-Date).Date.AddDays(-45)) { $since = (Get-Date).Date.AddDays(-45) }

  $tq = Q $conn $tCol.Name; $uq = Q $conn $uCol.Name
  if ($tCol.Type -eq 'DateTime') {
    $lit = $(if ($conn -is [System.Data.OleDb.OleDbConnection]) { '#' + $since.ToString('MM/dd/yyyy', $IC) + '#' } else { "'" + $since.ToString('yyyyMMdd', $IC) + "'" })
    $data = Query $conn ("SELECT $uq AS U, $tq AS T FROM " + (Q $conn $pt) + " WHERE $tq >= $lit")
  } else { $data = Query $conn ("SELECT $uq AS U, $tq AS T FROM " + (Q $conn $pt)) }

  $byDay = @{}; $cnt = 0
  foreach ($r in $data.Rows) {
    $t = $r.T; if ($t -isnot [DateTime]) { try { $t = [DateTime]::Parse([string]$t, [Globalization.CultureInfo]::GetCultureInfo('vi-VN')) } catch { continue } }
    if ($t -lt $since) { continue }
    $d = $t.ToString('yyyy-MM-dd', $IC); $k = [string]$r.U
    if (-not $byDay.ContainsKey($d)) { $byDay[$d] = @{} }
    if (-not $byDay[$d].ContainsKey($k)) { $byDay[$d][$k] = New-Object System.Collections.ArrayList }
    $hm = $t.ToString('HH:mm', $IC); if (-not $byDay[$d][$k].Contains($hm)) { [void]$byDay[$d][$k].Add($hm) }
    $cnt++
  }
  foreach ($d in ($byDay.Keys | Sort-Object)) {
    $rows = @()
    foreach ($k in $byDay[$d].Keys) {
      $u = $users[$k]; $code = $(if ($u -and $u.Code) { $u.Code } else { $k }); $nm = $(if ($u) { $u.Name } else { '' })
      $ts = ($byDay[$d][$k] | Sort-Object | ForEach-Object { FStr $_ }) -join ','
      $rows += '{"mapValue":{"fields":{"id":' + (FStr $code) + ',"name":' + (FStr $nm) + ',"times":{"arrayValue":{"values":[' + $ts + ']}}}}}'
    }
    Send-Doc $d ($rows -join ',') $info '' $byDay[$d].Count
    Log ("Da gui ngay $d : " + $byDay[$d].Count + ' nguoi')
  }
  Send-Doc 'ping' '' $info '' $cnt
  (Get-Date).ToString('yyyy-MM-dd HH:mm:ss', $IC) | Set-Content -Path $StateFile
  Log ("Xong. $cnt lan cham tu " + $since.ToString('dd/MM/yyyy', $IC) + '.')
}
catch {
  $e = $_.Exception.Message
  Log ('LOI: ' + $e)
  try { Send-Doc 'ping' '' '' $e 0 } catch { Log ('Khong bao loi len app duoc: ' + $_.Exception.Message) }
  exit 1
}
finally { if ($conn) { try { $conn.Close() } catch {} } }
