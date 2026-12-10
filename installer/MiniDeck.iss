; Instalador de MiniDeck para Windows (docs/plan-instalador.md, sesión I7;
; ADR-001, Reconciliación 2026-12, decisiones 2, 4, 7, 10 y 11).
;
; Lo compila installer/construir.mjs con Inno Setup 7 (ISCC /DAppVersion=<x.y.z>,
; la versión de server/package.json). Instala dist\MiniDeck en
; %LOCALAPPDATA%\Programs\MiniDeck sin pedir admin. Los datos (token, botones,
; OBS, imágenes, logs) viven en la carpeta de datos del usuario y nunca se
; borran desde aquí: solo node --borrar-datos, si se responde Sí al desinstalar.
;
; Lo que ejecuta (todo con rutas fijas de {app}, entre comillas, sin cmd):
;   MiniDeck.exe --salir | --firewall estado | --red          (sin elevar)
;   MiniDeck.exe --firewall instalar | quitar                 (elevado: 1 UAC)
;   runtime\node.exe app\src\index.ts --data-dir <datos> --migrate-from <repo>
;   runtime\node.exe app\src\index.ts --data-dir <datos> --borrar-datos
;   runtime\node.exe app\src\autostart.ts remove --solo-la-de-minideck
;
; Orden al instalar: PrepareToInstall (--salir) -> archivos, accesos y clave Run
; -> ssPostInstall: migración (antes de cualquier primer arranque) -> firewall
; -> --red -> "Abrir MiniDeck" (solo si la migración no falló).
; Orden al desinstalar: InitializeUninstall (--salir) -> usUninstall: ¿borrar
; datos? y reglas de firewall (con node y MiniDeck.exe todavía en {app}) -> Inno
; borra {app}, accesos y el valor Run.
; Sin mutex de Inno (corrección C11 del plan): Inno lo mira al arrancar, antes de
; PrepareToInstall, y con la bandeja abierta --salir no alcanzaba a correr. El
; único cierre es --salir; si sale con 1, se pide cerrarlo desde la bandeja y se
; aborta sin tocar nada.

#if Ver < EncodeVer(7, 1, 0)
  #error Hace falta Inno Setup 7.1 o posterior (docs/plan-instalador.md, corrección C1).
#endif

#ifndef AppVersion
  #error Falta /DAppVersion=x.y.z: compila con node installer/construir.mjs.
#endif

[Setup]
AppId={{C8B70C33-813D-42DC-AE69-6D2EE1BB94E7}
AppName=MiniDeck
AppVersion={#AppVersion}
AppVerName=MiniDeck {#AppVersion}
DefaultDirName={localappdata}\Programs\MiniDeck
PrivilegesRequired=lowest
DisableDirPage=yes
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
SetupIconFile=..\dist\MiniDeck\MiniDeck.ico
UninstallDisplayIcon={app}\MiniDeck.ico
CloseApplications=no
OutputDir=Output
OutputBaseFilename=MiniDeck-Setup
Compression=lzma2
SolidCompression=yes
; El log de Setup (en la carpeta temporal del usuario) guarda lo que dijeron
; la migración y los demás pasos: es el "Mira el log" de los avisos.
SetupLogging=yes

[Languages]
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"

[Tasks]
Name: "desktopicon"; Description: "Crear un acceso directo en el escritorio"
Name: "inicio"; Description: "Abrir MiniDeck al iniciar sesión"
Name: "firewall"; Description: "Abrir el puerto para el iPad en redes privadas"

[Files]
Source: "..\dist\MiniDeck\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\MiniDeck"; Filename: "{app}\MiniDeck.exe"
Name: "{autodesktop}\MiniDeck"; Filename: "{app}\MiniDeck.exe"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "MiniDeck"; ValueData: """{app}\MiniDeck.exe"""; Flags: uninsdeletevalue; Tasks: inicio
; Al actualizar sin la tarea "inicio", quita el valor que dejó una instalación anterior.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "MiniDeck"; Flags: deletevalue; Tasks: not inicio

[Run]
Filename: "{app}\MiniDeck.exe"; Description: "Abrir MiniDeck"; Flags: postinstall nowait skipifsilent; Check: PuedeAbrir

[Code]
const
  MSG_CARPETA_REPO = 'Esa no es la carpeta server del repo de MiniDeck: tiene que tener config.local.json y src\index.ts.';
  MSG_REPO_CORRIENDO = 'Detén el MiniDeck del repo (en la carpeta server: npm run autostart:stop) y pulsa Reintentar.';
  MSG_NO_MIGRO = 'No se migró; MiniDeck no se abrió para no crear un emparejamiento nuevo. Mira el log.';
  MSG_NO_MIGRO_DESPUES = 'Para migrar después, cierra MiniDeck si lo abriste y vuelve a correr este instalador con la casilla "Ya usaba MiniDeck desde el repo".';
  MSG_TAREA_REPO = 'No se pudo retirar el arranque del modo repo (la tarea MiniDeck). Si queda, al iniciar sesión los dos MiniDeck compiten por el puerto. Quítala desde la carpeta server del repo con: npm run autostart:remove';
  MSG_FIREWALL_DESPUES = 'No se abrió el puerto para el iPad (se rechazó el permiso de administrador o falló). MiniDeck queda instalado igual. Para hacerlo después, abre el Símbolo del sistema como administrador y corre:';
  CMD_FIREWALL_INSTALAR = '"%LOCALAPPDATA%\Programs\MiniDeck\MiniDeck.exe" --firewall instalar';
  MSG_RED_PUBLICA = 'Tu red está como Pública: el iPad no podrá conectar. Si es la red de tu casa, márcala como Privada en Configuración → Red e Internet → (tu red) → Tipo de perfil de red.';
  MSG_BORRAR_DATOS = '¿Borrar también tu configuración y el emparejamiento del iPad?';
  MSG_BORRAR_DATOS_NO = 'Si respondes No (recomendado), al reinstalar MiniDeck el iPad sigue emparejado.';
  MSG_FIREWALL_QUITAR = 'No se quitaron las reglas de firewall de MiniDeck (se rechazó el permiso de administrador o falló). Para quitarlas después, abre el Símbolo del sistema como administrador y corre:';
  CMD_QUITAR_PERMITIR = 'netsh advfirewall firewall delete rule name="MiniDeck iPad"';
  CMD_QUITAR_BLOQUEO = 'netsh advfirewall firewall delete rule name="MiniDeck bloqueo red publica"';
  MSG_ABIERTO_DESINSTALAR = 'MiniDeck sigue abierto y no se pudo cerrar solo. Ciérralo desde su ícono en la bandeja (clic derecho, Salir) y vuelve a desinstalar.';

var
  // Migración en dos páginas: la casilla (PaginaPregunta) y la carpeta
  // (PaginaMigracion), que se salta sin la casilla. Inno valida el campo de un
  // TInputDirWizardPage al pasarlo: si la casilla viviera ahí, el campo vacío
  // abortaría /VERYSILENT.
  PaginaPregunta: TWizardPage;
  PaginaMigracion: TInputDirWizardPage;
  CasillaMigrar: TNewCheckBox;
  // La migración falló o se canceló: no se abre MiniDeck (crearía un token nuevo).
  NoAbrir: Boolean;

// ---------------------------------------------------------------- rutas fijas

function CarpetaPrograma: String;
begin
  Result := ExpandConstant('{app}');
end;

function ExeMiniDeck: String;
begin
  Result := ExpandConstant('{app}\MiniDeck.exe');
end;

function ExeNode: String;
begin
  Result := ExpandConstant('{app}\runtime\node.exe');
end;

function CarpetaApp: String;
begin
  Result := ExpandConstant('{app}\app');
end;

function ScriptIndex: String;
begin
  Result := ExpandConstant('{app}\app\src\index.ts');
end;

function ScriptAutostart: String;
begin
  Result := ExpandConstant('{app}\app\src\autostart.ts');
end;

// La carpeta de datos (la misma que usa la bandeja). Solo va a --data-dir.
function CarpetaDatos: String;
begin
  Result := ExpandConstant('{userappdata}\MiniDeck');
end;

// Una ruta entre comillas para la línea de comandos, sin la barra final: en
// "C:\x\" la barra escaparía la comilla y el argumento se juntaría con el siguiente.
function Comillas(const Ruta: String): String;
begin
  Result := '"' + RemoveBackslash(Ruta) + '"';
end;

// ---------------------------------------------------------------- avisos y salida

procedure Aviso(const Texto: String);
begin
  Log(Texto);
  SuppressibleMsgBox(Texto, mbInformation, MB_OK, IDOK);
end;

// Lo que dijo un proceso (stdout y stderr), al log y como texto para un aviso.
function TextoSalida(const Captura: TExecOutput): String;
var
  I: Integer;
begin
  Result := '';
  for I := 0 to GetArrayLength(Captura.StdOut) - 1 do
  begin
    Log('  ' + Captura.StdOut[I]);
    Result := Result + Captura.StdOut[I] + #13#10;
  end;
  for I := 0 to GetArrayLength(Captura.StdErr) - 1 do
  begin
    Log('  ' + Captura.StdErr[I]);
    Result := Result + Captura.StdErr[I] + #13#10;
  end;
  if Captura.Error then
    Log('  (no se pudo leer toda la salida)');
  Result := Trim(Result);
end;

function ConDetalle(const Texto, Detalle: String): String;
begin
  if Detalle = '' then
    Result := Texto
  else
    Result := Texto + #13#10#13#10 + Detalle;
end;

// ---------------------------------------------------------------- instalar: cerrar MiniDeck

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Codigo: Integer;
begin
  Result := '';
  if FileExists(ExeMiniDeck) then
  begin
    Log('Cerrando MiniDeck (--salir)');
    if Exec(ExeMiniDeck, '--salir', CarpetaPrograma, SW_HIDE, ewWaitUntilTerminated, Codigo) and (Codigo = 1) then
      Result := 'MiniDeck sigue abierto y no se pudo cerrar solo. Ciérralo desde su ícono en la bandeja (clic derecho, Salir) y vuelve a intentar.';
  end;
end;

// ---------------------------------------------------------------- página de migración

// En /SILENT y /VERYSILENT la casilla vale desmarcada: no se migra.
function MigrarMarcado: Boolean;
begin
  Result := (not WizardSilent) and (CasillaMigrar <> nil) and CasillaMigrar.Checked;
end;

function CarpetaRepo: String;
begin
  Result := RemoveBackslash(Trim(PaginaMigracion.Values[0]));
end;

// La carpeta server del repo: absoluta, sin comillas y con config.local.json y
// src\index.ts. Solo mira que existan: no los abre ni los lee.
function CarpetaRepoValida(const Carpeta: String): Boolean;
var
  Dir: String;
begin
  Dir := RemoveBackslash(Trim(Carpeta));
  Result := (Length(Dir) > 3) and (Pos('"', Dir) = 0) and
    ((Copy(Dir, 2, 2) = ':\') or (Copy(Dir, 1, 2) = '\\')) and
    DirExists(Dir) and
    FileExists(AddBackslash(Dir) + 'config.local.json') and
    FileExists(AddBackslash(Dir) + 'src\index.ts');
end;

procedure InitializeWizard;
var
  Explicacion: TNewStaticText;
begin
  // Página 1: la casilla, desmarcada.
  PaginaPregunta := CreateCustomPage(wpSelectTasks,
    '¿Ya usabas MiniDeck desde el repo?',
    'Así el iPad no se vuelve a emparejar.');

  Explicacion := TNewStaticText.Create(PaginaPregunta);
  Explicacion.Parent := PaginaPregunta.Surface;
  Explicacion.Left := 0;
  Explicacion.Top := 0;
  Explicacion.Width := PaginaPregunta.SurfaceWidth;
  Explicacion.WordWrap := True;
  Explicacion.AutoSize := True;
  Explicacion.Caption :=
    'Si ya usabas MiniDeck con npm start, marca la casilla y, en la página siguiente, elige la carpeta server del repo. ' +
    'MiniDeck copia tu configuración, tus botones, OBS y las imágenes; el repo queda igual. ' +
    'Si no, deja la casilla sin marcar.';

  CasillaMigrar := TNewCheckBox.Create(PaginaPregunta);
  CasillaMigrar.Parent := PaginaPregunta.Surface;
  CasillaMigrar.Caption := 'Ya usaba MiniDeck desde el repo';
  CasillaMigrar.Left := 0;
  CasillaMigrar.Top := Explicacion.Top + Explicacion.Height + ScaleY(12);
  CasillaMigrar.Width := PaginaPregunta.SurfaceWidth;
  CasillaMigrar.Height := ScaleY(17);
  CasillaMigrar.Checked := False;

  // Página 2: la carpeta, vacía. ShouldSkipPage la salta sin la casilla.
  PaginaMigracion := CreateInputDirPage(PaginaPregunta.ID,
    'Carpeta server del repo',
    'Así el iPad no se vuelve a emparejar.',
    'Elige la carpeta server del repo (la que tiene config.local.json y src\index.ts). ' +
    'El MiniDeck del repo tiene que estar detenido.',
    False, '');
  PaginaMigracion.Add('Carpeta server del repo:');
  PaginaMigracion.Values[0] := '';
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PaginaMigracion <> nil) and (PageID = PaginaMigracion.ID) and not MigrarMarcado;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (PaginaMigracion <> nil) and (CurPageID = PaginaMigracion.ID) and MigrarMarcado then
    if not CarpetaRepoValida(PaginaMigracion.Values[0]) then
    begin
      SuppressibleMsgBox(MSG_CARPETA_REPO, mbError, MB_OK, IDOK);
      Result := False;
    end;
end;

// ---------------------------------------------------------------- ssPostInstall: migrar

procedure QuitarClaveRun;
begin
  // Sin migrar, el arranque al iniciar sesión crearía un token nuevo.
  if RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'MiniDeck') then
    Log('Se quitó el arranque al iniciar sesión hasta que se migre.');
end;

procedure RetirarTareaRepo;
var
  Codigo: Integer;
  Captura: TExecOutput;
  Detalle: String;
begin
  Log('Retirando la tarea MiniDeck del modo repo');
  try
    if not ExecAndCaptureOutput(ExeNode, Comillas(ScriptAutostart) + ' remove --solo-la-de-minideck', CarpetaApp, SW_HIDE, ewWaitUntilTerminated, Codigo, Captura) then
      Codigo := -1;
  except
    Codigo := -1;
  end;
  Detalle := TextoSalida(Captura);
  Log('autostart remove: código ' + IntToStr(Codigo));
  if Codigo <> 0 then
    Aviso(ConDetalle(MSG_TAREA_REPO, Detalle))
  else if Pos('no se tocó', Detalle) > 0 then
    // Sale con 0 pero no la quitó (la tarea MiniDeck corre otra cosa): se avisa igual.
    Aviso(Detalle);
end;

procedure Migrar;
var
  Codigo: Integer;
  Captura: TExecOutput;
  Detalle: String;
  Repetir: Boolean;
begin
  if not MigrarMarcado then
    Exit;
  repeat
    Repetir := False;
    Log('Migrando desde el repo (--migrate-from)');
    try
      // Si no se pudo ejecutar, Codigo traería un error de Windows (3 o 5 son
      // "ruta no encontrada" y "acceso denegado"): se cambia por -1.
      if not ExecAndCaptureOutput(ExeNode, Comillas(ScriptIndex) + ' --data-dir ' + Comillas(CarpetaDatos) + ' --migrate-from ' + Comillas(CarpetaRepo), CarpetaApp, SW_HIDE, ewWaitUntilTerminated, Codigo, Captura) then
        Codigo := -1;
    except
      Codigo := -1;
    end;
    Detalle := TextoSalida(Captura);
    Log('--migrate-from: código ' + IntToStr(Codigo));
    if (Codigo = 0) or (Codigo = 3) then
    begin
      RetirarTareaRepo;
      Exit;
    end;
    if Codigo = 5 then
      Repetir := SuppressibleMsgBox(MSG_REPO_CORRIENDO, mbError, MB_RETRYCANCEL, IDCANCEL) = IDRETRY;
  until not Repetir;
  // Error, o Cancelar con el MiniDeck del repo corriendo: nada de primer arranque.
  NoAbrir := True;
  QuitarClaveRun;
  Log(MSG_NO_MIGRO);
  SuppressibleMsgBox(ConDetalle(MSG_NO_MIGRO, Detalle) + #13#10#13#10 + MSG_NO_MIGRO_DESPUES, mbCriticalError, MB_OK, IDOK);
end;

function PuedeAbrir: Boolean;
begin
  Result := not NoAbrir;
end;

// ---------------------------------------------------------------- ssPostInstall: firewall

// 0 = las dos reglas existen, 2 = falta alguna, 1 = no pudo leer; -1 = no corrió.
function EstadoFirewall: Integer;
var
  Codigo: Integer;
begin
  // Si Exec falla, Codigo es un error de Windows (2 = archivo no encontrado):
  // nunca se confunde con "falta alguna".
  if not Exec(ExeMiniDeck, '--firewall estado', CarpetaPrograma, SW_HIDE, ewWaitUntilTerminated, Codigo) then
    Codigo := -1;
  Log('--firewall estado: ' + IntToStr(Codigo));
  Result := Codigo;
end;

procedure AvisoRedPublica;
var
  Codigo: Integer;
  Captura: TExecOutput;
begin
  try
    if not ExecAndCaptureOutput(ExeMiniDeck, '--red', CarpetaPrograma, SW_HIDE, ewWaitUntilTerminated, Codigo, Captura) then
      Exit;
  except
    Exit;
  end;
  if (Codigo = 0) and (GetArrayLength(Captura.StdOut) > 0) then
  begin
    Log('--red: ' + Captura.StdOut[0]);
    if Trim(Captura.StdOut[0]) = 'publica' then
      Aviso(MSG_RED_PUBLICA);
  end;
end;

procedure Firewall;
var
  Error: Integer;
  Elevado: Boolean;
begin
  if not WizardIsTaskSelected('firewall') then
    Exit;
  if EstadoFirewall <> 0 then
  begin
    Log('Abriendo el puerto para el iPad (--firewall instalar, con UAC)');
    Elevado := ShellExec('runas', ExeMiniDeck, '--firewall instalar', CarpetaPrograma, SW_HIDE, ewWaitUntilTerminated, Error);
    if not Elevado then
      Log('UAC rechazado o error al elevar: ' + IntToStr(Error) + ' ' + SysErrorMessage(Error));
    // ShellExec no da el código de salida: se vuelve a mirar el estado.
    if (not Elevado) or (EstadoFirewall <> 0) then
      Aviso(MSG_FIREWALL_DESPUES + #13#10#13#10 + CMD_FIREWALL_INSTALAR);
  end;
  AvisoRedPublica;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    // Primero la migración: antes de cualquier primer arranque de node.
    Migrar;
    Firewall;
  end;
end;

// ---------------------------------------------------------------- desinstalar

function InitializeUninstall: Boolean;
var
  Codigo: Integer;
begin
  Result := True;
  if FileExists(ExeMiniDeck) then
  begin
    Log('Cerrando MiniDeck (--salir)');
    if Exec(ExeMiniDeck, '--salir', CarpetaPrograma, SW_HIDE, ewWaitUntilTerminated, Codigo) and (Codigo = 1) then
    begin
      // Sigue abierto: no se desinstala nada (Inno aún no tocó ningún archivo).
      Log(MSG_ABIERTO_DESINSTALAR);
      SuppressibleMsgBox(MSG_ABIERTO_DESINSTALAR, mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
end;

// No por defecto; en /SILENT y /VERYSILENT, No sin preguntar.
function PreguntarBorrarDatos: Boolean;
begin
  if UninstallSilent then
    Result := False
  else
    Result := SuppressibleMsgBox(MSG_BORRAR_DATOS + #13#10#13#10 + MSG_BORRAR_DATOS_NO, mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES;
end;

procedure BorrarDatos;
var
  Codigo: Integer;
  Captura: TExecOutput;
  Detalle: String;
begin
  Log('Borrando los datos de MiniDeck (--borrar-datos)');
  try
    if not ExecAndCaptureOutput(ExeNode, Comillas(ScriptIndex) + ' --data-dir ' + Comillas(CarpetaDatos) + ' --borrar-datos', CarpetaApp, SW_HIDE, ewWaitUntilTerminated, Codigo, Captura) then
      Codigo := -1;
  except
    Codigo := -1;
  end;
  Detalle := TextoSalida(Captura);
  Log('--borrar-datos: código ' + IntToStr(Codigo));
  if Codigo = 0 then
    Aviso(ConDetalle('Datos de MiniDeck:', Detalle))
  else
    Aviso(ConDetalle('No se borraron los datos de MiniDeck (código ' + IntToStr(Codigo) + ').', Detalle));
end;

procedure QuitarFirewall;
var
  Error: Integer;
  Elevado: Boolean;
begin
  if EstadoFirewall <> 2 then
  begin
    Log('Quitando las reglas de firewall (--firewall quitar, con UAC)');
    Elevado := ShellExec('runas', ExeMiniDeck, '--firewall quitar', CarpetaPrograma, SW_HIDE, ewWaitUntilTerminated, Error);
    if not Elevado then
      Log('UAC rechazado o error al elevar: ' + IntToStr(Error) + ' ' + SysErrorMessage(Error));
    // MiniDeck.exe no va a estar después: el aviso da los comandos para quitarlas a mano.
    if (not Elevado) or (EstadoFirewall <> 2) then
      Aviso(MSG_FIREWALL_QUITAR + #13#10#13#10 + CMD_QUITAR_PERMITIR + #13#10 + CMD_QUITAR_BLOQUEO);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  // usUninstall: antes de que Inno borre {app} (node y MiniDeck.exe siguen ahí).
  if CurUninstallStep = usUninstall then
  begin
    if PreguntarBorrarDatos then
      BorrarDatos;
    QuitarFirewall;
  end;
end;
