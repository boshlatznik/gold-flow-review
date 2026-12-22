<#
  GOLD FLOW · תוכנית חיבור מדפסת לספק או לקוח
  ============================================
  קובץ אחד. לחיצה כפולה: בחירת מדפסת, ואז קוד לשליחה להבעלים.
  פונה רק החוצה אל האתר (HTTPS). עולה לבד עם Windows, ונבדק כל 5 דקות: אם נפל — עולה שוב. עותק אחד בלבד (1.2.0, ביקורת 10.12.2026 #6).

  -SelfTest   בדיקה בלי אתר
  -Once       סבב אחד
#>
param(
  [switch]$Once,
  [switch]$SelfTest
)

$ErrorActionPreference = "Stop"
$Version = "1.2.0"
$DefaultServer = "https://gold-mes.vercel.app"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Drawing

$script:Root = Join-Path $env:LOCALAPPDATA "GoldFlowConnector"
$ConfigPath = Join-Path $script:Root "config.json"
$LogPath = Join-Path $script:Root "agent.log"
$script:AgentId = ""
$script:Simulate = $false

function Write-Log([string]$Message) {
  $line = "{0}  {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
  Add-Content -Path $LogPath -Value $line -Encoding UTF8
  if ((Test-Path $LogPath) -and (Get-Item $LogPath).Length -gt 2MB) {
    $tail = Get-Content $LogPath -Tail 2000 -Encoding UTF8
    Set-Content -Path $LogPath -Value $tail -Encoding UTF8
  }
}

# Hand-built JSON. JavaScriptSerializer reflects a PowerShell hashtable or a Get-Printer
# CimInstance and throws on PSParameterizedProperty ("circular reference").
function Escape-JsonString([string]$Text) {
  if ($null -eq $Text) { return '""' }
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('"')
  foreach ($ch in $Text.ToCharArray()) {
    $code = [int]$ch
    switch ($code) {
      34 { [void]$sb.Append('\"'); break }
      92 { [void]$sb.Append('\\'); break }
      8 { [void]$sb.Append('\b'); break }
      12 { [void]$sb.Append('\f'); break }
      10 { [void]$sb.Append('\n'); break }
      13 { [void]$sb.Append('\r'); break }
      9 { [void]$sb.Append('\t'); break }
      default {
        if ($code -lt 32) { [void]$sb.AppendFormat('\u{0:x4}', $code) } else { [void]$sb.Append($ch) }
      }
    }
  }
  [void]$sb.Append('"')
  return $sb.ToString()
}

function Format-JsonValue($Value, [int]$Depth = 0) {
  if ($null -eq $Value -or $Depth -gt 6) { return "null" }
  if ($Value -is [bool]) { if ($Value) { return "true" } else { return "false" } }
  if ($Value -is [byte] -or $Value -is [int] -or $Value -is [long]) { return [string]([int64]$Value) }
  # Arrays and lists only. Do not walk a CimInstance: it is enumerable and circular.
  if (($Value -is [System.Array] -or $Value -is [System.Collections.IList]) -and -not ($Value -is [string])) {
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($item in @($Value)) { [void]$parts.Add((Format-JsonValue $item ($Depth + 1))) }
    return "[" + ([string]::Join(",", $parts.ToArray())) + "]"
  }
  if ($Value -is [System.Collections.IDictionary]) {
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($key in @($Value.Keys)) {
      [void]$parts.Add(((Escape-JsonString ([string]$key)) + ":" + (Format-JsonValue $Value[$key] ($Depth + 1))))
    }
    return "{" + ([string]::Join(",", $parts.ToArray())) + "}"
  }
  return (Escape-JsonString ([string]$Value))
}

function ConvertTo-AgentJson($Body) {
  if ($null -eq $Body) { return "{}" }
  return (Format-JsonValue $Body)
}

function New-SharedRow([string]$Name, [string]$Paper, [string]$Model) {
  $kind = if ($Paper -eq "label") { "label" } else { "a4" }
  return @{ name = [string]$Name; paper = [string]$kind; model = [string]$Model }
}

# Same rows the printer window sends: strings taken off the live Get-Printer object, nothing else.
function Convert-PrinterChoice($Printer) {
  $name = [string]$Printer.Name
  if (-not $name) { return $null }
  $driver = [string]$Printer.DriverName
  $paper = if ($name -match "Brother|QL-|מדבקות" -or $driver -match "Brother|QL-") { "label" } else { "a4" }
  return (New-SharedRow $name $paper $driver)
}

function Ensure-Root {
  New-Item -ItemType Directory -Force -Path $script:Root | Out-Null
}

function Read-Config {
  if (-not (Test-Path $ConfigPath)) { return $false }
  $cfg = Get-Content $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $script:Server = if ($cfg.server) { ([string]$cfg.server).TrimEnd("/") } else { $DefaultServer }
  $script:Token = [string]$cfg.token
  $script:AgentId = [string]$cfg.agentId
  $script:Code = [string]$cfg.code
  $script:Linked = ($cfg.linked -eq $true)
  $script:Simulate = ($cfg.simulate -eq $true)
  $script:Shared = @()
  if ($cfg.shared) {
    foreach ($item in @($cfg.shared)) {
      $script:Shared += @{ name = [string]$item.name; paper = [string]$item.paper; model = [string]$item.model }
    }
  }
  return [bool]$script:Token
}

function Save-Config {
  Ensure-Root
  $cfg = @{
    server = $script:Server
    token = $script:Token
    agentId = [string]$script:AgentId
    code = [string]$script:Code
    linked = [bool]$script:Linked
    simulate = [bool]$script:Simulate
    shared = @($script:Shared)
  }
  [IO.File]::WriteAllText($ConfigPath, (ConvertTo-AgentJson $cfg), [Text.UTF8Encoding]::new($false))
  try {
    $acl = Get-Acl $ConfigPath
    $acl.SetAccessRuleProtection($true, $false)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule("$env:USERDOMAIN\$env:USERNAME", "FullControl", "Allow")
    $acl.SetAccessRule($rule)
    Set-Acl $ConfigPath $acl
  } catch {}
}

function Invoke-Site([string]$Action, $Body, [bool]$WithToken) {
  $json = ConvertTo-AgentJson $Body
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  $headers = @{}
  if ($WithToken) { $headers.Authorization = "Bearer $script:Token" }
  return Invoke-RestMethod -Method Post -Uri "$script:Server/api/print-agent/$Action" -Headers $headers `
    -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 60
}

function Invoke-Agent([string]$Action, $Body) {
  return Invoke-Site $Action $Body $true
}

function Resolve-JobPrinter([string]$Target) {
  if ($Target -like "remote:*") {
    $rest = $Target.Substring(7)
    $colon = $rest.IndexOf(":")
    if ($colon -lt 1) { throw "יעד הדפסה לא תקין" }
    $id = $rest.Substring(0, $colon)
    $name = $rest.Substring($colon + 1)
    if ($script:AgentId -and $id -ne $script:AgentId) { throw "העבודה לא למחשב הזה" }
    return $name
  }
  if ($Target -like "win:*") { return $Target.Substring(4) }
  return $Target
}

function Save-JobFile([string]$JobId, [string]$Ext, [byte[]]$Bytes) {
  $out = Join-Path $script:Root "out"
  New-Item -ItemType Directory -Force -Path $out | Out-Null
  $file = Join-Path $out ("{0}-{1}.{2}" -f (Get-Date -Format "yyyyMMdd-HHmmss"), $JobId, $Ext)
  [IO.File]::WriteAllBytes($file, $Bytes)
  return $file
}

function Send-RawSpool([string]$PrinterName, [byte[]]$Bytes) {
  if (-not ("RawPrinter.Raw" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
namespace RawPrinter {
  public class Raw {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    public struct DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
    [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
    [DllImport("winspool.drv", SetLastError=true)] public static extern bool ClosePrinter(IntPtr h);
    [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern bool StartDocPrinter(IntPtr h, int level, ref DOCINFO di);
    [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndDocPrinter(IntPtr h);
    [DllImport("winspool.drv", SetLastError=true)] public static extern bool StartPagePrinter(IntPtr h);
    [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndPagePrinter(IntPtr h);
    [DllImport("winspool.drv", SetLastError=true)]
    public static extern bool WritePrinter(IntPtr h, byte[] b, int c, out int w);
  }
}
"@
  }
  $handle = [IntPtr]::Zero
  if (-not [RawPrinter.Raw]::OpenPrinter($PrinterName, [ref]$handle, [IntPtr]::Zero)) { throw "לא נפתחה המדפסת '$PrinterName'" }
  try {
    $info = New-Object RawPrinter.Raw+DOCINFO
    $info.pDocName = "GOLD FLOW"
    $info.pDataType = "RAW"
    if (-not [RawPrinter.Raw]::StartDocPrinter($handle, 1, [ref]$info)) { throw "המדפסת '$PrinterName' לא קיבלה עבודת מדבקות" }
    try {
      [void][RawPrinter.Raw]::StartPagePrinter($handle)
      $written = 0
      if (-not [RawPrinter.Raw]::WritePrinter($handle, $Bytes, $Bytes.Length, [ref]$written)) { throw "שליחת המדבקות נכשלה" }
      [void][RawPrinter.Raw]::EndPagePrinter($handle)
    } finally {
      [void][RawPrinter.Raw]::EndDocPrinter($handle)
    }
  } finally {
    [void][RawPrinter.Raw]::ClosePrinter($handle)
  }
}

function Print-Pages([string]$PrinterName, $Pages, [int]$Copies, [string]$Title) {
  $images = @($Pages | ForEach-Object { [Drawing.Image]::FromStream((New-Object IO.MemoryStream (, [Convert]::FromBase64String([string]$_)))) })
  try {
    $doc = New-Object Drawing.Printing.PrintDocument
    $doc.PrinterSettings.PrinterName = $PrinterName
    if (-not $doc.PrinterSettings.IsValid) { throw "המדפסת '$PrinterName' לא מותקנת במחשב הזה" }
    $doc.DocumentName = if ($Title) { $Title } else { "GOLD FLOW" }
    $doc.PrinterSettings.Copies = [Math]::Max(1, $Copies)
    $doc.OriginAtMargins = $false
    $doc.PrintController = New-Object Drawing.Printing.StandardPrintController
    if ($PrinterName -match "Print to PDF|Adobe PDF") {
      $doc.PrinterSettings.PrintToFile = $true
      $doc.PrinterSettings.PrintFileName = Join-Path $script:Root ("out\print-{0}.pdf" -f (Get-Date -Format "yyyyMMdd-HHmmss"))
      New-Item -ItemType Directory -Force -Path (Join-Path $script:Root "out") | Out-Null
    }
    $script:pageIndex = 0
    $doc.add_PrintPage({
      param($sender, $e)
      $img = $images[$script:pageIndex]
      $e.Graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $w = $e.PageBounds.Width; $h = $e.PageBounds.Height
      $x = -$e.PageSettings.HardMarginX; $y = -$e.PageSettings.HardMarginY
      $e.Graphics.DrawImage($img, [single]$x, [single]$y, [single]$w, [single]$h)
      $script:pageIndex++
      $e.HasMorePages = $script:pageIndex -lt $images.Count
    })
    $doc.Print()
  } finally {
    $images | ForEach-Object { $_.Dispose() }
  }
}

# 1.2.0 (ביקורת #16): הדפסה דרך הדרייבר רצה בצד, עם זמן מוגבל. דרייבר תקוע או חלון שנפתח במחשב לא מקפיאים את התוכנית: אחרי 90 שניות
# העבודה נכשלת עם הסבר, והעבודות הבאות ממשיכות
function Print-PagesTimed([string]$PrinterName, $Pages, [int]$Copies, [string]$Title, [int]$Seconds = 90) {
  $ps = [powershell]::Create()
  $body = ${function:Print-Pages}.ToString()
  $null = $ps.AddScript("param(`$n, `$p, `$c, `$t, `$r)`nAdd-Type -AssemblyName System.Drawing`n`$ErrorActionPreference = 'Stop'`n`$script:Root = `$r`nfunction Print-Pages {`n$body`n}`nPrint-Pages `$n `$p `$c `$t")
  $null = $ps.AddParameter("n", $PrinterName).AddParameter("p", @($Pages)).AddParameter("c", [Math]::Max(1, $Copies)).AddParameter("t", $Title).AddParameter("r", $script:Root)
  $handle = $ps.BeginInvoke()
  if (-not $handle.AsyncWaitHandle.WaitOne($Seconds * 1000)) {
    try { $null = $ps.BeginStop($null, $null) } catch {}
    throw "המדפסת '$PrinterName' לא סיימה לקבל את העבודה תוך $Seconds שניות (הדרייבר תקוע, או חלון פתוח במחשב). לבדוק את המדפסת ולהדפיס שוב"
  }
  try {
    $null = $ps.EndInvoke($handle)
    if ($ps.Streams.Error.Count -gt 0) { throw $ps.Streams.Error[0].Exception }
  } finally {
    $ps.Dispose()
  }
}

function Print-Pdf([string]$PrinterName, [byte[]]$Bytes, [int]$Copies, [string]$Title) {
  # עבודות A4 מהאתר מגיעות כתמונות עמוד (png-pages) ומודפסות בלי תוכנת PDF.
  # PDF נשלח לתוכנה שרשומה ב־Windows להדפסה אל המדפסת שנבחרה (פעולת PrintTo).
  $path = Join-Path $env:TEMP ("gold-flow-{0}.pdf" -f [guid]::NewGuid().ToString("n"))
  [IO.File]::WriteAllBytes($path, $Bytes)
  try {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $path
    $psi.Verb = "printto"
    $psi.Arguments = '"' + $PrinterName + '"'
    $psi.UseShellExecute = $true
    $psi.CreateNoWindow = $true
    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $proc = [System.Diagnostics.Process]::Start($psi)
    if (-not $proc) { throw "לא נמצאה ב־Windows תוכנה שמדפיסה PDF אל '$PrinterName'" }
    for ($c = 1; $c -lt [Math]::Max(1, $Copies); $c++) {
      $again = [System.Diagnostics.Process]::Start($psi)
      if ($again) { $again.WaitForExit(60000) | Out-Null }
    }
    $proc.WaitForExit(60000) | Out-Null
  } catch {
    throw "הדפסת PDF נכשלה: $($_.Exception.Message). עמוד A4 מהאתר יוצא כתמונה ולא תלוי בזה."
  } finally {
    Start-Sleep -Seconds 2
    Remove-Item $path -Force -ErrorAction SilentlyContinue
  }
}

function Invoke-Job($Job) {
  $started = Get-Date
  try {
    $printer = Resolve-JobPrinter ([string]$Job.target)
    switch ($Job.format) {
      { $_ -in "ql-raster", "raw" } {
        $bytes = [Convert]::FromBase64String([string]$Job.payload)
        if ($script:Simulate) { Save-JobFile $Job.id "bin" $bytes | Out-Null }
        else { Send-RawSpool $printer $bytes }
      }
      "png-pages" {
        $doc = $Job.payload | ConvertFrom-Json
        if ($script:Simulate) {
          $n = 0
          foreach ($page in @($doc.pages)) {
            $n++
            Save-JobFile "$($Job.id)-$n" "png" ([Convert]::FromBase64String([string]$page)) | Out-Null
          }
        } else {
          Print-PagesTimed $printer @($doc.pages) ([int]$Job.copies) ([string]$doc.title)
        }
      }
      "pdf" {
        $bytes = [Convert]::FromBase64String([string]$Job.payload)
        if ($script:Simulate) { Save-JobFile $Job.id "pdf" $bytes | Out-Null }
        else { Print-Pdf $printer $bytes ([int]$Job.copies) "GOLD FLOW" }
      }
      default { throw "סוג עבודה לא מוכר: $($Job.format)" }
    }
    Invoke-Agent "result" @{ id = $Job.id; ok = $true } | Out-Null
    Write-Log ("הודפס: {0} → {1} ({2:N1} שנ׳)" -f $Job.format, $printer, ((Get-Date) - $started).TotalSeconds)
    return "הודפס · $printer"
  } catch {
    $message = $_.Exception.Message
    try { Invoke-Agent "result" @{ id = $Job.id; ok = $false; error = $message } | Out-Null } catch {}
    Write-Log "נכשל: $($Job.format) → $($Job.target): $message"
    return "נכשל · $message"
  }
}

function Shared-Body {
  # List of string dictionaries, not the Get-Printer objects. PowerShell unrolls a returned list,
  # so one printer would leave as an object and the site would drop it: the comma keeps it a list.
  $list = New-Object "System.Collections.Generic.List[object]"
  foreach ($item in @($script:Shared)) {
    $name = [string]$item.name
    if (-not $name) { continue }
    $paper = if ([string]$item.paper -eq "label") { "label" } else { "a4" }
    [void]$list.Add((New-SharedRow $name $paper ([string]$item.model)))
  }
  return ,([object[]]$list.ToArray())
}

function Send-Hello {
  $reply = Invoke-Agent "hello" @{ computer = $env:COMPUTERNAME; version = $Version; shared = (Shared-Body) }
  if ($reply.linked -eq $true) {
    $script:Linked = $true
    if ($reply.agentId) { $script:AgentId = [string]$reply.agentId }
    Save-Config
  }
  return $reply
}

# הקוד פג לפני שהודבק באתר (בעלים 10.11: "צריך אפשרות הארכה"): אותו קוד חוזר להיות תקף ל־72 שעות, בלי התקנה מחדש
function Extend-Code {
  try {
    $reply = Invoke-Agent "extend" $null
  } catch {
    Show-Message ("לא הצלחתי להאריך את הקוד.`n`n" + (Get-ErrorText $_)) $true
    return
  }
  if ($reply.linked -eq $true) {
    $script:Expired = $false
    Show-Message "המחשב כבר מחובר לאתר. אין צורך בקוד."
    return
  }
  if (-not $reply.ok) {
    Show-Message "האתר לא האריך את הקוד." $true
    return
  }
  $script:Expired = $false
  $script:stop = $false
  $script:wait = 2
  Write-Log "הקוד הוארך עד $($reply.expiresAt)"
  if ($script:trayTimer) { $script:trayTimer.Start() }
  Set-Status "ממתין שהקוד יודבק באתר"
  Show-Message ("הקוד {0} תקף שוב ל־72 שעות. זה אותו קוד ששלחתם להבעלים: אין צורך לשלוח קוד חדש." -f $script:Code)
}

function Get-ErrorText($Err) {
  $ex = $Err.Exception
  if (-not $ex) { return [string]$Err }
  $text = [string]$ex.Message
  $inner = $ex.InnerException
  if ($inner -and $inner.Message -and $text.IndexOf([string]$inner.Message) -lt 0) {
    $text = $text + "`n" + [string]$inner.Message
  }
  return $text
}

function Test-NetworkError($Err) {
  $ex = $Err.Exception
  if (-not $ex) { return $false }
  if ($ex -is [System.Net.WebException] -or $ex.InnerException -is [System.Net.WebException]) { return $true }
  $text = Get-ErrorText $Err
  return $text -match "Unable to connect|remote name could not be resolved|timed out|The operation has timed out|השם המרוחק|הזמן הקצוב"
}

function Show-Message([string]$Text, [bool]$IsError = $false) {
  Add-Type -AssemblyName System.Windows.Forms
  $icon = if ($IsError) { [Windows.Forms.MessageBoxIcon]::Error } else { [Windows.Forms.MessageBoxIcon]::Information }
  $options = [Windows.Forms.MessageBoxOptions]::RtlReading -bor [Windows.Forms.MessageBoxOptions]::RightAlign
  [void][Windows.Forms.MessageBox]::Show($Text, "GOLD FLOW", [Windows.Forms.MessageBoxButtons]::OK, $icon, [Windows.Forms.MessageBoxDefaultButton]::Button1, $options)
}

function Show-Code([string]$PairCode) {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  [Windows.Forms.Application]::EnableVisualStyles()
  $form = New-Object Windows.Forms.Form
  $form.Text = "GOLD FLOW · קוד חיבור"
  $form.RightToLeft = "Yes"
  $form.RightToLeftLayout = $true
  $form.StartPosition = "CenterScreen"
  $form.FormBorderStyle = "FixedDialog"
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.ClientSize = New-Object Drawing.Size(480, 240)
  $form.Font = New-Object Drawing.Font("Segoe UI", 11)
  $form.TopMost = $true
  $label = New-Object Windows.Forms.Label
  $label.Text = "שלחו את הקוד הזה להבעלים בוואטסאפ או במייל. תקף 72 שעות, פעם אחת. פג? לחיצה ימנית על האייקון ליד השעון: «הארכת הקוד»."
  $label.SetBounds(16, 16, 448, 48)
  $form.Controls.Add($label)
  $box = New-Object Windows.Forms.TextBox
  $box.Text = $PairCode
  $box.ReadOnly = $true
  $box.TextAlign = "Center"
  $box.Font = New-Object Drawing.Font("Segoe UI", 28, [Drawing.FontStyle]::Bold)
  $box.RightToLeft = "No"
  $box.SetBounds(16, 72, 448, 56)
  $form.Controls.Add($box)
  $copy = New-Object Windows.Forms.Button
  $copy.Text = "העתקה"
  $copy.SetBounds(16, 148, 140, 40)
  $copy.Add_Click({
    [Windows.Forms.Clipboard]::SetText($script:Code)
    $script:copyButton.Text = "הועתק"
  })
  $script:copyButton = $copy
  $form.Controls.Add($copy)
  $ok = New-Object Windows.Forms.Button
  $ok.Text = "סיום"
  $ok.SetBounds(168, 148, 120, 40)
  $ok.DialogResult = [Windows.Forms.DialogResult]::OK
  $form.AcceptButton = $ok
  $form.Controls.Add($ok)
  $form.Add_Shown({ $box.SelectAll() })
  [void]$form.ShowDialog()
}

function Show-PrinterPicker {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  [Windows.Forms.Application]::EnableVisualStyles()
  $found = @()
  try { $found = @(Get-Printer | Where-Object { [string]$_.Name -notmatch "OneNote|Fax|XPS" }) } catch { $found = @() }
  $names = New-Object System.Collections.Generic.List[string]
  $drivers = New-Object System.Collections.Generic.List[string]
  $papers = @{}
  foreach ($p in $found) {
    $row = Convert-PrinterChoice $p
    if (-not $row) { continue }
    [void]$names.Add([string]$row.name)
    [void]$drivers.Add([string]$row.model)
    $papers[[string]$row.name] = [string]$row.paper
  }
  $form = New-Object Windows.Forms.Form
  $form.Text = "GOLD FLOW · בחירת מדפסת"
  $form.RightToLeft = "Yes"
  $form.RightToLeftLayout = $true
  $form.StartPosition = "CenterScreen"
  $form.FormBorderStyle = "FixedDialog"
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.ClientSize = New-Object Drawing.Size(520, 460)
  $form.Font = New-Object Drawing.Font("Segoe UI", 11)
  $form.TopMost = $true
  $intro = New-Object Windows.Forms.Label
  $intro.Text = "סמנו את המדפסת שאות הזהב תדפיס אליה. אפשר יותר מאחת."
  $intro.SetBounds(16, 12, 488, 36)
  $form.Controls.Add($intro)
  $list = New-Object Windows.Forms.CheckedListBox
  $list.CheckOnClick = $true
  $list.SetBounds(16, 52, 488, 280)
  foreach ($name in $names) {
    $kind = if ($papers[$name] -eq "label") { "מדבקות" } else { "דף A4" }
    [void]$list.Items.Add(("{0}  ·  {1}" -f $name, $kind))
  }
  $form.Controls.Add($list)
  $script:pickNames = $names
  $script:pickDrivers = $drivers
  $script:pickPapers = $papers
  $script:pickList = $list
  $toggle = New-Object Windows.Forms.Button
  $toggle.Text = "החלפת סוג (A4 / מדבקות)"
  $toggle.SetBounds(16, 340, 240, 34)
  $toggle.Add_Click({
    $i = $script:pickList.SelectedIndex
    if ($i -lt 0 -or $i -ge $script:pickNames.Count) { return }
    $name = [string]$script:pickNames[$i]
    $script:pickPapers[$name] = $(if ($script:pickPapers[$name] -eq "label") { "a4" } else { "label" })
    $kind = if ($script:pickPapers[$name] -eq "label") { "מדבקות" } else { "דף A4" }
    $checked = $script:pickList.GetItemChecked($i)
    $script:pickList.Items[$i] = "{0}  ·  {1}" -f $name, $kind
    $script:pickList.SetItemChecked($i, $checked)
  })
  $form.Controls.Add($toggle)
  $sim = New-Object Windows.Forms.CheckBox
  $sim.Text = "בדיקה בלי מדפסת (שומר קבצים)"
  $sim.SetBounds(16, 380, 488, 28)
  $form.Controls.Add($sim)
  $ok = New-Object Windows.Forms.Button
  $ok.Text = "המשך"
  $ok.SetBounds(16, 414, 120, 36)
  $ok.DialogResult = [Windows.Forms.DialogResult]::OK
  $form.AcceptButton = $ok
  $form.Controls.Add($ok)
  if ($form.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) { return $false }
  $shared = @()
  for ($i = 0; $i -lt $script:pickNames.Count; $i++) {
    if (-not $script:pickList.GetItemChecked($i)) { continue }
    $name = [string]$script:pickNames[$i]
    $shared += (New-SharedRow $name ([string]$script:pickPapers[$name]) ([string]$script:pickDrivers[$i]))
  }
  $script:Simulate = [bool]$sim.Checked
  if ($script:Simulate -and $shared.Count -eq 0) {
    $shared += @{ name = "מדפסת בדיקה"; paper = "a4"; model = "simulate" }
  }
  if ($shared.Count -eq 0) {
    Show-Message "בחרו מדפסת אחת לפחות." $true
    return $false
  }
  $script:Shared = $shared
  return $true
}

function Install-Autostart {
  $task = "GOLD FLOW Connector"
  $current = ""
  try { $current = [Diagnostics.Process]::GetCurrentProcess().MainModule.FileName } catch { $current = "" }
  $dest = Join-Path $script:Root "GoldFlowConnector.exe"
  $isExe = $current -and ($current -like "*.exe") -and ($current -notmatch "powershell|pwsh")
  if ($isExe -and ($current -ne $dest)) { Copy-Item $current $dest -Force }
  if ($isExe -and (Test-Path $dest)) {
    $action = New-ScheduledTaskAction -Execute $dest
  } else {
    $file = $PSCommandPath
    $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$file`""
  }
  # בכניסה ל־Windows וכל 5 דקות (1.2.0): תוכנית שנסגרה או נפלה עולה שוב לבד. עותק שני לא עולה (IgnoreNew, וגם mutex)
  $triggers = @(
    (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"),
    (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650))
  )
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
  Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $triggers -Settings $settings -Description "GOLD FLOW supplier printer (at log on and every 5 minutes; a second copy does not start)" | Out-Null
  return ($isExe -and ($current -ne $dest) -and (Test-Path $dest))
}

function Start-FirstRun {
  $script:Server = $DefaultServer
  if (-not (Show-PrinterPicker)) { [Environment]::Exit(0) }
  try {
    $reply = Invoke-Site "enroll" @{ computer = $env:COMPUTERNAME; version = $Version; shared = (Shared-Body) } $false
  } catch {
    $detail = Get-ErrorText $_
    if (Test-NetworkError $_) { Show-Message "אין חיבור לאתר.`n`n$detail" $true }
    else { Show-Message "לא הצלחתי להכין את הבקשה לאתר.`n`n$detail" $true }
    [Environment]::Exit(1)
  }
  if (-not $reply.code -or -not $reply.token) {
    Show-Message "האתר לא החזיר קוד." $true
    [Environment]::Exit(1)
  }
  $script:Token = [string]$reply.token
  $script:Code = [string]$reply.code
  $script:Linked = $false
  $script:AgentId = ""
  Save-Config
  Show-Code $script:Code
  $handoff = Install-Autostart
  if ($handoff) {
    try { $script:Mutex.ReleaseMutex() } catch {}
    Start-Process (Join-Path $script:Root "GoldFlowConnector.exe")
    [Environment]::Exit(0)
  }
}

function Set-Status([string]$Text) {
  if ($script:statusItem) { $script:statusItem.Text = $Text }
  if ($script:icon) {
    $shown = $Text
    if ($shown.Length -gt 63) { $shown = $shown.Substring(0, 63) }
    $script:icon.Text = $shown
  }
}

function Invoke-Step {
  if ($script:busy) { return }
  $script:busy = $true
  try {
    if (((Get-Date) - $script:lastHello).TotalSeconds -ge 60) {
      Send-Hello | Out-Null
      $script:lastHello = Get-Date
    }
    $reply = Invoke-Agent "jobs" $null
    $script:Refused = $null
    if ($reply.linked -eq $false) { $script:Linked = $false }
    if ($reply.job) {
      Set-Status "מדפיס…"
      Set-Status (Invoke-Job $reply.job)
      $script:wait = 1
    } else {
      $script:wait = if ($reply.wait) { [Math]::Max(1, [Math]::Min(330, [int]$reply.wait)) } else { 15 }
      if ($script:Linked) { Set-Status ("מחובר · {0} מדפסות" -f @($script:Shared).Count) }
      else { Set-Status "ממתין שהקוד יודבק באתר" }
    }
  } catch {
    $status = $_.Exception.Response.StatusCode.value__
    $body = [string]$_.ErrorDetails.Message
    if ($status -eq 401 -and -not $script:Linked -and $body -match '"expired"\s*:\s*true') {
      # הקוד פג לפני שהודבק: לא נעצרים. מציעים הארכה פעם אחת, ובודקים שוב כל דקה
      if (-not $script:Expired) {
        $script:Expired = $true
        Write-Log "הקוד פג לפני שהודבק באתר."
        if ($script:icon) { $script:icon.ShowBalloonTip(15000, "GOLD FLOW", "הקוד פג. לחיצה ימנית על האייקון: «הארכת הקוד».", [Windows.Forms.ToolTipIcon]::Warning) }
      }
      Set-Status "הקוד פג · לחיצה ימנית: הארכת הקוד"
      $script:wait = 60
    } elseif ($status -eq 401) {
      # עד 1.1.3 התוכנית נעצרה עד הכניסה הבאה ל־Windows. 1.2.0 (ביקורת #6): מחכים 10 דקות, קוראים שוב את ההגדרות (אולי חובר מחדש)
      # ומנסים שוב. ביומן פעם בשעה
      if (-not $script:Refused -or ((Get-Date) - $script:Refused).TotalMinutes -ge 60) { Write-Log "החיבור לא תקף. בודק שוב כל 10 דקות."; $script:Refused = Get-Date }
      Set-Status "החיבור בוטל או שפג · בודק שוב"
      try { [void](Read-Config) } catch {}
      $script:wait = 600
      if ($Once) { $script:stop = $true }
    } else {
      $detail = Get-ErrorText $_
      if (Test-NetworkError $_) {
        Write-Log "אין חיבור לאתר: $detail"
        Set-Status "אין חיבור לאתר"
      } else {
        Write-Log "שגיאה בהכנת הבקשה: $detail"
        Set-Status "שגיאה בהכנת הבקשה"
      }
      $script:wait = 30
    }
  } finally {
    $script:busy = $false
  }
}

function Start-Loop([bool]$WithTray) {
  $script:wait = 2
  $script:lastHello = [DateTime]::MinValue
  $script:busy = $false
  Ensure-Root
  Write-Log "תוכנית החיבור עלתה · גרסה $Version"
  if (-not $WithTray) { Invoke-Step; return }
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  [Windows.Forms.Application]::EnableVisualStyles()
  $script:icon = New-Object Windows.Forms.NotifyIcon
  $script:icon.Icon = [System.Drawing.SystemIcons]::Application
  $script:icon.Visible = $true
  $menu = New-Object Windows.Forms.ContextMenuStrip
  $script:statusItem = $menu.Items.Add("מתחבר…")
  $script:statusItem.Enabled = $false
  $show = $menu.Items.Add("הצגת הקוד")
  $show.Add_Click({ if ($script:Code) { Show-Code $script:Code } })
  $extend = $menu.Items.Add("הארכת הקוד ב־72 שעות")
  $extend.Add_Click({ Extend-Code })
  # רק לפני שהמחשב חובר לאתר: אחרי החיבור אין קוד ואין תוקף
  $menu.Add_Opening({ $extend.Visible = -not $script:Linked })
  $openOut = $menu.Items.Add("תיקיית קבצי בדיקה")
  $openOut.Add_Click({
    $out = Join-Path $script:Root "out"
    New-Item -ItemType Directory -Force -Path $out | Out-Null
    Start-Process explorer.exe $out
  })
  $exit = $menu.Items.Add("יציאה")
  $exit.Add_Click({
    $script:icon.Visible = $false
    [Windows.Forms.Application]::Exit()
  })
  $script:icon.ContextMenuStrip = $menu
  $timer = New-Object Windows.Forms.Timer
  $timer.Interval = 1500
  $script:trayTimer = $timer
  $timer.Add_Tick({
    Invoke-Step
    if ($script:stop) { $script:trayTimer.Stop(); return }
    $script:trayTimer.Interval = [Math]::Max(1000, $script:wait * 1000)
  })
  $timer.Start()
  [Windows.Forms.Application]::Run()
  if ($script:icon) { $script:icon.Visible = $false }
}

function Invoke-EnrollAgainstMock {
  # Real Get-Printer objects, the same Convert-PrinterChoice the window uses, posted to a local enroll endpoint.
  $live = @(Get-Printer | Where-Object { [string]$_.Name -notmatch "OneNote|Fax|XPS" })
  if ($live.Count -lt 1) { throw "Get-Printer returned no shareable printer" }
  $script:Shared = @()
  foreach ($p in $live) {
    $row = Convert-PrinterChoice $p
    if ($row) { $script:Shared += $row }
  }
  if (@($script:Shared).Count -lt 1) { throw "Convert-PrinterChoice dropped every printer" }
  # One printer is the usual case, and the one where a list stops being a list.
  $script:Shared = @($script:Shared | Select-Object -First 1)
  $port = 18765
  $sync = [hashtable]::Synchronized(@{ ready = $false; body = ""; path = ""; error = "" })
  $rs = [runspacefactory]::CreateRunspace()
  $rs.Open()
  $ps = [powershell]::Create()
  $ps.Runspace = $rs
  [void]$ps.AddScript({
    param($port, $sync)
    $listener = New-Object System.Net.HttpListener
    $listener.Prefixes.Add("http://127.0.0.1:$port/")
    $listener.Start()
    $sync.ready = $true
    try {
      $wait = $listener.BeginGetContext($null, $null)
      if (-not $wait.AsyncWaitHandle.WaitOne(15000)) { throw "no enroll request arrived" }
      $ctx = $listener.EndGetContext($wait)
      $sync.path = $ctx.Request.Url.AbsolutePath
      $reader = New-Object IO.StreamReader($ctx.Request.InputStream, [Text.Encoding]::UTF8)
      $sync.body = $reader.ReadToEnd()
      $token = "npa_" + ("a" * 48)
      $json = '{"ok":true,"code":"ABCD-EFG2","token":"' + $token + '"}'
      $buf = [Text.Encoding]::UTF8.GetBytes($json)
      $ctx.Response.StatusCode = 200
      $ctx.Response.ContentType = "application/json; charset=utf-8"
      $ctx.Response.ContentLength64 = $buf.Length
      $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
      $ctx.Response.OutputStream.Close()
    } catch {
      $sync.error = $_.Exception.Message
    } finally {
      $listener.Stop()
    }
  }).AddArgument($port).AddArgument($sync)
  $handle = $ps.BeginInvoke()
  $deadline = (Get-Date).AddSeconds(8)
  while (-not $sync.ready) {
    if ((Get-Date) -gt $deadline) { throw "mock enroll listener did not start" }
    Start-Sleep -Milliseconds 40
  }
  $script:Server = "http://127.0.0.1:$port"
  $siteError = $null
  try {
    $reply = Invoke-Site "enroll" @{ computer = [string]$env:COMPUTERNAME; version = [string]$Version; shared = (Shared-Body) } $false
  } catch {
    $siteError = $_
  }
  if (-not $handle.AsyncWaitHandle.WaitOne(20000)) { throw "mock enroll listener hung" }
  try { $ps.EndInvoke($handle) | Out-Null } catch {}
  $ps.Dispose()
  $rs.Close()
  if ($siteError) { throw $siteError }
  if ($sync.error) { throw "mock enroll failed: $($sync.error)" }
  if ($sync.path -ne "/api/print-agent/enroll") { throw "posted to $($sync.path)" }
  if ([string]$reply.code -ne "ABCD-EFG2") { throw "enroll reply was not parsed: $($reply | Out-String)" }
  if ($sync.body -match "PSParameterizedProperty|CimInstance") { throw "payload still contains a live printer object: $($sync.body)" }
  if ($sync.body -notmatch '"shared":[[]') { throw "shared is not a list: $($sync.body)" }
  $posted = $sync.body | ConvertFrom-Json
  $got = @($posted.shared | ForEach-Object { [string]$_.name })
  foreach ($row in @($script:Shared)) {
    if ($got -notcontains [string]$row.name) { throw "enroll JSON missing printer '$($row.name)'. body=$($sync.body)" }
  }
  foreach ($row in @($posted.shared)) {
    if ([string]$row.paper -notin @("a4", "label")) { throw "bad paper in $($sync.body)" }
    if (-not [string]$row.name) { throw "empty printer name in $($sync.body)" }
  }
  # Heartbeat and job result use the same serializer.
  $hello = ConvertTo-AgentJson @{ computer = "CI"; version = [string]$Version; shared = (Shared-Body) }
  $result = ConvertTo-AgentJson @{ id = "job-1"; ok = $false; error = "נגמר הנייר" }
  if ($hello -notmatch '"shared":[[]') { throw "hello shared is not a list: $hello" }
  if ($hello -notmatch '"name"' -or $result -notmatch "נגמר הנייר") { throw "hello/result JSON is wrong: $hello $result" }
  Write-Host "ENROLL OK $($got -join ', ')"
}

function Invoke-SelfTest {
  $script:AgentId = ""
  $name = Resolve-JobPrinter "remote:11111111-1111-1111-1111-111111111111:HP LaserJet"
  if ($name -ne "HP LaserJet") { throw "parse failed: $name" }
  $script:AgentId = "22222222-2222-2222-2222-222222222222"
  $blocked = $false
  try { Resolve-JobPrinter "remote:11111111-1111-1111-1111-111111111111:HP LaserJet" | Out-Null } catch { $blocked = $true }
  if (-not $blocked) { throw "a job for another computer was accepted" }
  $png = [Convert]::FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
  $img = [Drawing.Image]::FromStream((New-Object IO.MemoryStream (, $png)))
  $out = Join-Path $env:TEMP "gold-flow-connector-selftest.png"
  $img.Save($out, [Drawing.Imaging.ImageFormat]::Png)
  $img.Dispose()
  if (-not (Test-Path $out) -or (Get-Item $out).Length -lt 50) { throw "png was not written" }
  Invoke-EnrollAgainstMock
  Set-Content -Path (Join-Path $env:TEMP "gold-flow-selftest.ok") -Value "ok" -Encoding ASCII
  Write-Host "SELFTEST OK $out"
}

# ps2exe does not always bind -SelfTest onto the param block; the raw command line still has it
$cmdArgs = [Environment]::GetCommandLineArgs()
if ($SelfTest -or ($cmdArgs -contains "-SelfTest")) {
  try { Invoke-SelfTest } catch { Write-Error $_; [Environment]::Exit(1) }
  [Environment]::Exit(0)
}
Ensure-Root
# עותק אחד בלבד (1.2.0): המשימה מפעילה כל 5 דקות, ולחיצה כפולה נוספת על הקובץ לא מריצה עוד אחד
$script:Mutex = New-Object Threading.Mutex($false, "Global\GoldFlowConnector")
$owned = $false
try { $owned = $script:Mutex.WaitOne(30000) } catch [Threading.AbandonedMutexException] { $owned = $true }
if (-not $owned -and -not $Once) { [Environment]::Exit(0) }
if (-not (Read-Config)) { Start-FirstRun }
if ($Once) { Start-Loop $false; [Environment]::Exit(0) }
Start-Loop $true

