#define AppName "Enterprise IT Network Manager Agent"
#define AppShortName "EIT Manager Agent"
#define AppVersion "2.0.0"
#define AppPublisher "Enterprise IT Network Manager"
#define ServiceName "EndpointManagementAgent"

[Setup]
AppId={{8E9D5C40-9C61-4E2F-9F42-77B3A1D2C001}
AppName={#AppName}
AppVerName={#AppName} {#AppVersion}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={autopf}\{#AppShortName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
PrivilegesRequired=admin
OutputDir=..\release
OutputBaseFilename=EIT-Manager-Agent-Setup-x64
SetupIconFile=..\desktop\assets\installer.ico
UninstallDisplayIcon={app}\EndpointManagementAgent.exe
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
Name: "startservice"; Description: "Start the Endpoint Management Agent Windows Service immediately after installation"; GroupDescription: "Service Control:"

[Files]
Source: "..\build\agent-publish\win-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[UninstallRun]
Filename: "{sys}\sc.exe"; Parameters: "stop {#ServiceName}"; Flags: runhidden waituntilterminated; RunOnceId: "StopAgentSvc"
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM EndpointManagementAgent.exe /T"; Flags: runhidden waituntilterminated; RunOnceId: "KillAgentExe"
Filename: "{sys}\sc.exe"; Parameters: "delete {#ServiceName}"; Flags: runhidden waituntilterminated; RunOnceId: "DeleteAgentSvc"

[Code]
var
  ServerConfigPage: TInputQueryWizardPage;

function EscapeJsonString(const Value: String): String;
var
  I: Integer;
  Ch: Char;
begin
  Result := '';
  for I := 1 to Length(Value) do
  begin
    Ch := Value[I];
    if Ch = '\' then
      Result := Result + '\\'
    else if Ch = '"' then
      Result := Result + '\"'
    else if Ch = #13 then
      Result := Result + '\r'
    else if Ch = #10 then
      Result := Result + '\n'
    else if Ch = #9 then
      Result := Result + '\t'
    else
      Result := Result + Ch;
  end;
end;

function StartsWithLoopbackHttp(const Url: String): Boolean;
var
  Lower: String;
begin
  Lower := LowerCase(Trim(Url));
  Result := (Pos('http://127.0.0.1', Lower) = 1) or (Pos('http://localhost', Lower) = 1);
end;

procedure InitializeWizard;
var
  CliUrl, CliPin, CliToken: String;
begin
  ServerConfigPage := CreateInputQueryPage(
    wpSelectDir,
    'Management Server Connection',
    'Configure how this endpoint connects to Enterprise IT Network Manager',
    'Enter the internal management server URL and optional TLS pin / enrollment token. Leave Enrollment Token blank if provisioning later via Group Policy or %ProgramData%\EndpointManagementAgent\state\enrollment.token.'
  );
  ServerConfigPage.Add('Management Server URL (HTTPS recommended):', False);
  ServerConfigPage.Add('Pinned Server TLS Certificate SHA-256 (optional):', False);
  ServerConfigPage.Add('One-Time Enrollment Token (optional, stored locally only):', True);

  CliUrl := Trim(ExpandConstant('{param:SERVERURL|}'));
  CliPin := Trim(ExpandConstant('{param:PINSHA256|}'));
  CliToken := Trim(ExpandConstant('{param:TOKEN|}'));

  if CliUrl <> '' then
    ServerConfigPage.Values[0] := CliUrl
  else
    ServerConfigPage.Values[0] := 'https://endpoint-manager.example.internal/';

  ServerConfigPage.Values[1] := CliPin;
  ServerConfigPage.Values[2] := CliToken;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  UrlVal: String;
begin
  Result := True;
  if CurPageID = ServerConfigPage.ID then
  begin
    UrlVal := Trim(ServerConfigPage.Values[0]);
    if (UrlVal <> '') and (Pos('https://', LowerCase(UrlVal)) <> 1) and (Pos('http://', LowerCase(UrlVal)) <> 1) then
    begin
      MsgBox('Management Server URL must start with https:// or http://', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  Exec(ExpandConstant('{sys}\sc.exe'), 'stop {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(1500);
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM EndpointManagementAgent.exe /T', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ProgramDataRoot, StateDir, PkgDir, LogDir, TokenFile, ProdCfgFile, AppExe: String;
  ServerUrl, PinSha, TokenVal, AllowHttpStr, PinJson, JsonContent, BinPathArg: String;
  ResultCode: Integer;
begin
  if CurStep <> ssPostInstall then
    Exit;

  ProgramDataRoot := ExpandConstant('{commonappdata}\EndpointManagementAgent');
  StateDir := ProgramDataRoot + '\state';
  PkgDir := ProgramDataRoot + '\packages';
  LogDir := ProgramDataRoot + '\logs';
  ForceDirectories(StateDir);
  ForceDirectories(PkgDir);
  ForceDirectories(LogDir);

  ServerUrl := Trim(ServerConfigPage.Values[0]);
  PinSha := Trim(ServerConfigPage.Values[1]);
  TokenVal := Trim(ServerConfigPage.Values[2]);

  if ServerUrl = '' then
    ServerUrl := 'https://endpoint-manager.example.internal/';

  if StartsWithLoopbackHttp(ServerUrl) then
    AllowHttpStr := 'true'
  else
    AllowHttpStr := 'false';

  if PinSha <> '' then
    PinJson := '"' + EscapeJsonString(PinSha) + '"'
  else
    PinJson := 'null';

  JsonContent :=
    '{' + #13#10 +
    '  "Agent": {' + #13#10 +
    '    "Server": {' + #13#10 +
    '      "BaseUrl": "' + EscapeJsonString(ServerUrl) + '",' + #13#10 +
    '      "AllowHttpForLoopbackDevelopment": ' + AllowHttpStr + ',' + #13#10 +
    '      "PinnedCertificateSha256": ' + PinJson + #13#10 +
    '    }' + #13#10 +
    '  }' + #13#10 +
    '}' + #13#10;

  ProdCfgFile := ExpandConstant('{app}\appsettings.Production.json');
  SaveStringToFile(ProdCfgFile, AnsiString(JsonContent), False);

  TokenFile := StateDir + '\enrollment.token';
  if TokenVal <> '' then
    SaveStringToFile(TokenFile, AnsiString(TokenVal), False);

  AppExe := ExpandConstant('{app}\EndpointManagementAgent.exe');
  BinPathArg := '\"' + AppExe + '\"';

  Exec(ExpandConstant('{sys}\sc.exe'), 'query {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if ResultCode = 0 then
    Exec(ExpandConstant('{sys}\sc.exe'), 'config {#ServiceName} binPath= "' + BinPathArg + '" obj= "LocalSystem" start= delayed-auto displayname= "{#AppName}"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode)
  else
    Exec(ExpandConstant('{sys}\sc.exe'), 'create {#ServiceName} binPath= "' + BinPathArg + '" obj= "LocalSystem" start= delayed-auto displayname= "{#AppName}"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  Exec(ExpandConstant('{sys}\sc.exe'), 'description {#ServiceName} "Enterprise IT Network Manager Endpoint Telemetry, Diagnostics, and Deployment Agent."', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec(ExpandConstant('{sys}\sc.exe'), 'failure {#ServiceName} reset= 86400 actions= restart/10000/restart/30000/restart/60000', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  if WizardIsTaskSelected('startservice') or (TokenVal <> '') then
    Exec(ExpandConstant('{sys}\sc.exe'), 'start {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;
