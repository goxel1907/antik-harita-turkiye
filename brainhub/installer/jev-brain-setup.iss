; JEV-Brain (SPARTACUS R2544.268) Tek Tiklamali Windows 64-bit Kurulum Betigi
#ifndef ReleaseTag
  #define ReleaseTag "R2544.268"
#endif
#ifndef AppVersion
  #define AppVersion "2.5.218.268"
#endif
#ifndef StagingDir
  #define StagingDir "C:\JEV-Brain\dist-installer\_staging_client"
#endif
#ifndef OutputDir
  #define OutputDir "C:\JEV-Brain\dist-installer\jev-spartacus\1-Musteri-PC-Kurulum-EXE"
#endif
#ifndef OutputExeName
  #define OutputExeName "JEV-Brain-Kurulum-R2544.263"
#endif

[Setup]
AppId={{8D6E4A21-7C12-4F5A-9D82-254425900001}
AppName=JEV-Brain (SPARTACUS)
AppVersion={#AppVersion}
AppVerName=JEV-Brain SPARTACUS {#ReleaseTag}
AppPublisher=JEV-Brain
DefaultDirName=C:\JEV-Brain
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
LicenseFile=.\stage-license-bom.txt
InfoBeforeFile=.\stage-sysreq-bom.txt
OutputDir={#OutputDir}
OutputBaseFilename={#OutputExeName}
SetupLogging=yes
CloseApplications=yes

[Languages]
Name: "turkish"; MessagesFile: "compiler:Languages\Turkish.isl"

[Tasks]
Name: "desktopicon"; Description: "Masaustu kisayollarini olustur (Ofis, Kurulum Sihirbazi, Baslat, Acil Kapat)"; GroupDescription: "Ek Gorevler:"; Flags: checkedonce
Name: "autostart"; Description: "Windows acildiginda JEV-Brain'i otomatik baslat (7/24 kesintisiz calisma)"; GroupDescription: "Ek Gorevler:"; Flags: checkedonce
Name: "disablesleep"; Description: "Prizde Windows Uyku ve Hazirda Bekleme modunu kapat (7/24 icin onerilen)"; GroupDescription: "Ek Gorevler:"; Flags: checkedonce

[Files]
Source: "{#StagingDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autodesktop}\JEV-Brain Islem Ofisi"; Filename: "{app}\JEV-OFFICE.cmd"; WorkingDir: "{app}"
Name: "{autodesktop}\JEV-Brain Kurulum ve Uyelik"; Filename: "{app}\JEV-KURULUM-SIHIRBAZI.cmd"; WorkingDir: "{app}"
Name: "{autodesktop}\JEV-Brain Baslat"; Filename: "{app}\JEV-BASLAT.cmd"; WorkingDir: "{app}"
Name: "{autodesktop}\JEV-Brain Acil Canli Kapat"; Filename: "{app}\LIVE-KAPAT.cmd"; WorkingDir: "{app}"
Name: "{userstartup}\JEV-Brain Otomatik Baslat"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\JEV-OTOMATIK-BASLAT.ps1"" -Root ""{app}"""; WorkingDir: "{app}"; Tasks: autostart

[Run]
Filename: "powercfg.exe"; Parameters: "/change standby-timeout-ac 0"; Flags: runhidden waituntilterminated; Tasks: disablesleep
Filename: "powercfg.exe"; Parameters: "/change hibernate-timeout-ac 0"; Flags: runhidden waituntilterminated; Tasks: disablesleep
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\JEV-OTOMATIK-BASLAT.ps1"" -Root ""{app}"" -WaitNetworkSec 15"; Flags: nowait postinstall skipifsilent; Description: "JEV-Brain cekirdek ve Kurulum Sihirbazini simdi baslat"

[Code]
type
  TMemoryStatusEx = record
    dwLength: DWORD;
    dwMemoryLoad: DWORD;
    ullTotalPhys: Int64;
    ullAvailPhys: Int64;
    ullTotalPageFile: Int64;
    ullAvailPageFile: Int64;
    ullTotalVirtual: Int64;
    ullAvailVirtual: Int64;
    ullAvailExtendedVirtual: Int64;
  end;

function GlobalMemoryStatusEx(var lpBuffer: TMemoryStatusEx): BOOL;
  external 'GlobalMemoryStatusEx@kernel32.dll stdcall';

function GetTotalRamMb(): Int64;
var
  ms: TMemoryStatusEx;
begin
  Result := 0;
  ms.dwLength := SizeOf(ms);
  if GlobalMemoryStatusEx(ms) then
    Result := ms.ullTotalPhys div (1024 * 1024);
end;

function InitializeSetup(): Boolean;
var
  ramMb: Int64;
  msg: string;
begin
  Result := True;
  if not IsWin64 then begin
    MsgBox('JEV-Brain yalnizca 64-bit Windows 10 veya Windows 11 sistemlerde calisir.', mbCriticalError, MB_OK);
    Result := False;
    exit;
  end;
  ramMb := GetTotalRamMb();
  if (ramMb > 0) and (ramMb < 7500) then begin
    msg := 'UYARI: Bu bilgisayarda tespit edilen RAM (' + IntToStr(ramMb) + ' MB), minimum 8 GB (8192 MB) gereksiniminin altindadir.' + #13#10 +
           'Program acilabilir ancak 7/24 yogun analizde yavaslama yasanabilir.' + #13#10#13#10 +
           'Yine de kuruluma devam etmek istiyor musunuz?';
    if MsgBox(msg, mbConfirmation, MB_YESNO) = IDNO then
      Result := False;
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  freeMb, totalMb: Cardinal;
begin
  Result := True;
  if CurPageID = wpSelectDir then begin
    if GetSpaceOnDisk(ExtractFileDrive(WizardDirValue()), True, freeMb, totalMb) then begin
      if freeMb < 2500 then begin
        MsgBox('Secilen surucude en az 2.5 GB (onerilen 5 GB) bos disk alani bulunmalidir. Bos alan: ' + IntToStr(freeMb) + ' MB.', mbError, MB_OK);
        Result := False;
      end;
    end;
  end;
end;
