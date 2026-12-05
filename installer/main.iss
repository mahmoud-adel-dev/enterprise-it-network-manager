#define AppName "Enterprise IT Network Manager"
#define AppExeName "Enterprise IT Network Manager.exe"
#define AppVersion "2.0.0"
#define AppPublisher "Enterprise IT Network Manager"
#define ServiceName "EnterpriseITNetworkManagerService"
#ifndef SourceDistDir
  #define SourceDistDir "..\build\desktop-packaged\Enterprise IT Network Manager-win32-x64"
#endif

[Setup]
AppId={{4E9187B2-6F34-4B9E-B112-8D1E4F9C2002}
AppName={#AppName}
AppVerName={#AppName} {#AppVersion}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
AllowNoIcons=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
PrivilegesRequired=admin
OutputDir=..\release
OutputBaseFilename=Enterprise-IT-Network-Manager-Setup-x64
SetupIconFile=..\desktop\assets\installer.ico
UninstallDisplayIcon={app}\{#AppExeName}
WizardImageFile=..\desktop\assets\wizard-banner.bmp
WizardSmallImageFile=..\desktop\assets\wizard-small.bmp
WizardStyle=modern
Compression=lzma2/ultra64
SolidCompression=yes
ShowLanguageDialog=auto
CloseApplications=yes
RestartApplications=no
UninstallDisplayName={#AppName} {#AppVersion}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "arabic"; MessagesFile: "compiler:Languages\Arabic.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "autostart"; Description: "Start {#AppName} Desktop Console when signing in to Windows"; GroupDescription: "Startup Options:"; Flags: unchecked

[Files]
Source: "{#SourceDistDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExeName}"; IconFilename: "{app}\resources\app\assets\app.ico"
Name: "{group}\Offline Windows Agent Installer"; Filename: "{app}\resources\agent"
Name: "{group}\{cm:UninstallProgram,{#AppName}}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; IconFilename: "{app}\resources\app\assets\app.ico"; Tasks: desktopicon
Name: "{commonstartup}\{#AppName}"; Filename: "{app}\{#AppExeName}"; IconFilename: "{app}\resources\app\assets\app.ico"; Tasks: autostart

[Run]
Filename: "{app}\{#AppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(AppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent runasoriginaluser

[Code]
var
  DeploymentModePage: TInputOptionWizardPage;

function IsServerServiceModeSelected: Boolean;
var
  CliMode: String;
begin
  CliMode := LowerCase(Trim(ExpandConstant('{param:MODE|}')));
  if CliMode = 'server' then
    Result := True
  else if CliMode = 'desktop' then
    Result := False
  else if Assigned(DeploymentModePage) then
    Result := (DeploymentModePage.SelectedValueIndex = 1)
  else
    Result := False;
end;

procedure InitializeWizard;
var
  CliMode: String;
begin
  DeploymentModePage := CreateInputOptionPage(
    wpSelectDir,
    'Select Deployment Architecture',
    'Choose how Enterprise IT Network Manager will operate on this Windows system',
    'All binaries, bundled Node.js runtime, native SQLite engine, and offline Windows Agent installer are included in both modes with zero internet connection required.',
    True,
    False
  );
  DeploymentModePage.Add('Desktop Administration Console (Recommended for IT workstations — starts local backend & worker on launch)');
  DeploymentModePage.Add('Enterprise Management Server (Registers and runs Windows Service in the background for continuous LAN monitoring & Agent check-ins)');

  CliMode := LowerCase(Trim(ExpandConstant('{param:MODE|}')));
  if CliMode = 'server' then
    DeploymentModePage.SelectedValueIndex := 1
  else
    DeploymentModePage.SelectedValueIndex := 0;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  AppDir, PsCmd: String;
  ResultCode: Integer;
begin
  Result := '';
  AppDir := ExpandConstant('{app}');

  // 1. Gracefully stop managed Windows Service if present
  Exec(ExpandConstant('{sys}\sc.exe'), 'stop {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(1500);

  // 2. Stop only desktop & runtime processes launched from AppDir (never unrelated host node.exe)
  PsCmd :=
    '$app = ''' + AppDir + '''; ' +
    'Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { ' +
    '  $_.ExecutablePath -and $_.ExecutablePath.StartsWith($app, [System.StringComparison]::OrdinalIgnoreCase) ' +
    '} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; ' +
    '$stamp = Get-Date -Format "yyyyMMdd-HHmmss"; ' +
    'foreach ($base in @((Join-Path $env:ProgramData "EnterpriseITNetworkManager"), (Join-Path $env:LOCALAPPDATA "EnterpriseITNetworkManager"))) { ' +
    '  $db = Join-Path $base "database\endpoint-manager.sqlite"; ' +
    '  if (Test-Path $db) { ' +
    '    $bk = Join-Path $base "backups"; New-Item -ItemType Directory -Force -Path $bk | Out-Null; ' +
    '    Copy-Item -Path $db -Destination (Join-Path $bk "pre-upgrade-$stamp.sqlite") -Force -ErrorAction SilentlyContinue; ' +
    '  } ' +
    '}';

  Exec(
    ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -ExecutionPolicy Bypass -Command "' + PsCmd + '"',
    '',
    SW_HIDE,
    ewWaitUntilTerminated,
    ResultCode
  );
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  NodeExe, BootstrapJs, AppDir, SvcMgrPs1, ResourcesDir, DataDir: String;
  ResultCode: Integer;
begin
  if CurStep <> ssPostInstall then
    Exit;

  if not IsServerServiceModeSelected then
    Exit;

  AppDir := ExpandConstant('{app}');
  ResourcesDir := AppDir + '\resources';
  NodeExe := ResourcesDir + '\runtime\node\node.exe';
  BootstrapJs := ResourcesDir + '\app\bootstrap-server.cjs';
  SvcMgrPs1 := ResourcesDir + '\app\service-manager.ps1';
  DataDir := ExpandConstant('{commonappdata}\EnterpriseITNetworkManager');

  // Ensure persistent server config (.env.production with per-machine secrets), DB & migrations exist cleanly
  if FileExists(NodeExe) and FileExists(BootstrapJs) then
  begin
    Exec(
      NodeExe,
      '"' + BootstrapJs + '"',
      ResourcesDir + '\runtime\app',
      SW_HIDE,
      ewWaitUntilTerminated,
      ResultCode
    );
  end;

  // Register and start EnterpriseITNetworkManagerService cleanly under NETWORK SERVICE
  if FileExists(SvcMgrPs1) then
  begin
    Exec(
      ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoProfile -ExecutionPolicy Bypass -File "' + SvcMgrPs1 + '" -Action install -InstallDir "' + ResourcesDir + '" -DataDir "' + DataDir + '"',
      ResourcesDir + '\app',
      SW_HIDE,
      ewWaitUntilTerminated,
      ResultCode
    );
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  AppDir, PsCmd, DataProg, DataLocal: String;
  ResultCode: Integer;
begin
  if CurUninstallStep = usUninstall then
  begin
    AppDir := ExpandConstant('{app}');
    Exec(ExpandConstant('{sys}\sc.exe'), 'stop {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Sleep(1200);
    Exec(ExpandConstant('{sys}\sc.exe'), 'delete {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

    PsCmd :=
      '$app = ''' + AppDir + '''; ' +
      'Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { ' +
      '  $_.ExecutablePath -and $_.ExecutablePath.StartsWith($app, [System.StringComparison]::OrdinalIgnoreCase) ' +
      '} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';

    Exec(
      ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoProfile -ExecutionPolicy Bypass -Command "' + PsCmd + '"',
      '',
      SW_HIDE,
      ewWaitUntilTerminated,
      ResultCode
    );
  end
  else if CurUninstallStep = usPostUninstall then
  begin
    DataProg := ExpandConstant('{commonappdata}\EnterpriseITNetworkManager');
    DataLocal := ExpandConstant('{localappdata}\EnterpriseITNetworkManager');
    if (DirExists(DataProg) or DirExists(DataLocal)) and (not UninstallSilent) then
    begin
      if MsgBox(
        'Enterprise IT Network Manager has preserved your SQLite database, encrypted vaults, configuration files, and backups.' + #13#10 + #13#10 +
        'Would you like to permanently DELETE all preserved databases, configuration keys, and logs?' + #13#10 +
        '(Choose No to keep your data safe for future upgrades.)',
        mbConfirmation,
        MB_YESNO or MB_DEFBUTTON2
      ) = IDYES then
      begin
        if DirExists(DataProg) then DelTree(DataProg, True, True, True);
        if DirExists(DataLocal) then DelTree(DataLocal, True, True, True);
      end;
    end;
  end;
end;
