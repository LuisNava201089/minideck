#Requires -Version 7.2
# Prueba de instalación en CI (docs/plan-instalador.md, sesión I7b).
#
# SOLO corre en el runner de GitHub Actions (job "instalar" de
# .github/workflows/instalador.yml): instala, actualiza y desinstala
# installer\Output\MiniDeck-Setup.exe DE VERDAD (archivos, clave Run, accesos,
# reglas de firewall). Nunca se corre en un PC: la primera instrucción es una
# guarda que sale con 1 sin tocar nada fuera de GitHub Actions, y la segunda se
# niega si el equipo ya tiene datos de MiniDeck, un MiniDeck instalado o el
# valor Run (un runner recién creado no tiene nada de eso).
#
# Qué hace:
#   (a) datos FICTICIOS en la carpeta de datos (config.local.json con un token
#       aleatorio que nunca se imprime, buttons.local.json mínimo e
#       iconos\<sha256>.png) y sus SHA256; la regla vieja "MiniDeck" del README.
#   (b) instala en silencio con las tres tareas; (c) comprueba programa, Run,
#       accesos, entrada de Aplicaciones, las dos reglas del punto 4 del plan,
#       que la regla vieja ya no está y que los datos no cambiaron (SHA256).
#   (d) reinstala (actualizar) y repite (c).
#   (e) desinstala y comprueba que se fue todo menos los datos.
#   (f) una línea "PASA <chequeo>" o "FALLA <chequeo>: <motivo>" por chequeo;
#       un chequeo esperado que no corrió es FALLA; con alguna FALLA, sale con 1.
#       Si algo falla a mitad, igual desinstala al final.
# No arranca la bandeja ni node, no abre el puerto ni hace pedidos de red: solo
# ejecuta el instalador y el desinstalador (que corren MiniDeck.exe --salir,
# --firewall y --red, como en cualquier instalación).

if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows') {
    [Console]::Error.WriteLine('prueba-instalacion.ps1 solo corre en el runner de CI (GitHub Actions en Windows): no se tocó nada.')
    exit 1
}

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
# netsh sale con 1 cuando la regla no existe: eso se mira a mano, no es una excepción.
$PSNativeCommandUseErrorActionPreference = $false
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

# ---------------------------------------------------------------- rutas

$Repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$Instalador = Join-Path $Repo 'installer\Output\MiniDeck-Setup.exe'
$Netsh = Join-Path $env:SystemRoot 'System32\netsh.exe'
# Las carpetas como las calcula Inno ({userappdata}, {localappdata},
# {userprograms}, {userdesktop}): con la API de carpetas del shell, no con TEMP.
$Datos = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'MiniDeck'
$Programa = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\MiniDeck'
$AccesoInicio = Join-Path ([Environment]::GetFolderPath('Programs')) 'MiniDeck.lnk'
$AccesoEscritorio = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'MiniDeck.lnk'
$ExeInstalado = Join-Path $Programa 'MiniDeck.exe'
$NodeInstalado = Join-Path $Programa 'runtime\node.exe'
$Desinstalador = Join-Path $Programa 'unins000.exe'
$ClaveRun = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
# AppId de installer\MiniDeck.iss (una prueba exige que sea el mismo).
$ClaveAplicaciones = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\' + '{C8B70C33-813D-42DC-AE69-6D2EE1BB94E7}_is1'
$Temporal = Join-Path $env:RUNNER_TEMP 'prueba-instalacion'
$EsperaDesinstalarSegundos = 60
$ArchivosPrograma = @('MiniDeck.exe', 'MiniDeck.ico', 'runtime\node.exe', 'app\src\index.ts', 'unins000.exe')

# El valor "MiniDeck" de la clave Run tal cual (sin expandir variables), o $null.
function Get-ValorRun {
    $clave = Get-Item -LiteralPath $ClaveRun -ErrorAction SilentlyContinue
    if ($null -eq $clave) { return $null }
    return $clave.GetValue('MiniDeck', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
}

if ((Test-Path -LiteralPath $Datos) -or (Test-Path -LiteralPath $Programa) -or $null -ne (Get-ValorRun)) {
    [Console]::Error.WriteLine('Ya hay datos de MiniDeck, un MiniDeck instalado o el valor Run: no es un runner limpio. No se tocó nada.')
    exit 1
}

# ---------------------------------------------------------------- PASA / FALLA

$script:Resultados = [ordered]@{}
$script:Fallas = 0
$script:DesinstalacionCorrio = $false

function Add-Resultado {
    param([Parameter(Mandatory)][string]$Nombre, [bool]$Pasa, [string]$motivo)
    if ($script:Resultados.Contains($Nombre)) {
        $Pasa = $false
        $motivo = "el chequeo corrió dos veces ($motivo)"
    }
    if ($Pasa) {
        Write-Output "PASA $Nombre"
    } else {
        if ([string]::IsNullOrWhiteSpace($motivo)) { $motivo = 'sin motivo' }
        Write-Output "FALLA ${Nombre}: $motivo"
        $script:Fallas++
    }
    $script:Resultados[$Nombre] = $Pasa
}

# Corre un chequeo. PASA solo si el bloque no devuelve nada: cualquier salida
# (el motivo) o excepción es FALLA. Así un bloque que se rompe nunca pasa.
# (Los bloques no usan $Nombre, $Prueba, $pasa, $motivo ni $salida: los verían
# de esta función.)
function Test-Chequeo {
    param([Parameter(Mandatory)][string]$Nombre, [Parameter(Mandatory)][scriptblock]$Prueba)
    $pasa = $false
    $motivo = 'no terminó'
    try {
        $salida = @(& $Prueba)
        if ($salida.Count -eq 0) {
            $pasa = $true
        } else {
            $motivo = (@($salida | ForEach-Object { "$_".Trim() }) -join ' | ')
            if ([string]::IsNullOrWhiteSpace($motivo)) { $motivo = 'el chequeo devolvió algo sin texto' }
        }
    } catch {
        $motivo = "excepción: $($_.Exception.Message)"
    }
    Add-Resultado -Nombre $Nombre -Pasa $pasa -motivo $motivo
}

# ---------------------------------------------------------------- ayudas

# Corre un exe creado por esta prueba (el instalador o el desinstalador) y espera.
# Devuelve un motivo si no salió con 0. Si no termina, cierra ESE proceso (por PID).
function Invoke-Proceso {
    param([Parameter(Mandatory)][string]$Exe, [Parameter(Mandatory)][string]$Argumentos, [int]$Segundos = 600)
    $p = Start-Process -FilePath $Exe -ArgumentList $Argumentos -PassThru
    $null = $p.Handle
    if (-not $p.WaitForExit($Segundos * 1000)) {
        Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
        return "no terminó en $Segundos s (se cerró el proceso $($p.Id), que creó esta prueba)"
    }
    if ($p.ExitCode -ne 0) { return "salió con $($p.ExitCode)" }
}

# Las reglas con ese nombre exacto según "netsh advfirewall firewall show rule
# name=<regla> verbose": un arreglo de diccionarios campo -> valor (vacío si
# netsh dice que no hay ninguna). Cualquier otra respuesta de netsh es excepción.
function Get-Regla {
    param([Parameter(Mandatory)][string]$Nombre)
    $lineas = @(& $Netsh advfirewall firewall show rule "name=$Nombre" verbose)
    $codigo = $LASTEXITCODE
    $texto = ($lineas -join "`n").Trim()
    if ($texto -match 'No rules match the specified criteria') { return , @() }
    if ($codigo -ne 0) { throw "netsh salió con $codigo al leer la regla '$Nombre': $texto" }
    $reglas = [System.Collections.Generic.List[object]]::new()
    $actual = $null
    foreach ($linea in $lineas) {
        if ($linea -match '^Rule Name:\s*(.*)$') {
            $actual = [ordered]@{ 'Rule Name' = $Matches[1].Trim() }
            $reglas.Add($actual)
        } elseif ($null -ne $actual -and $linea -match '^([A-Za-z][A-Za-z ]*):\s*(.*)$') {
            $actual[$Matches[1].Trim()] = $Matches[2].Trim()
        }
    }
    if ($reglas.Count -eq 0) { throw "netsh no mostró la regla '$Nombre' ni dijo que no existe: $texto" }
    return , $reglas.ToArray()
}

# "Domain,Public" y "Public, Domain" son lo mismo.
function ConvertTo-Perfiles {
    param([string]$Texto)
    return ((@($Texto -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' }) | Sort-Object) -join ',')
}

# Motivos (uno por campo distinto) si la regla no es exactamente una con esos valores.
function Test-Regla {
    param([Parameter(Mandatory)][string]$Nombre, [Parameter(Mandatory)][System.Collections.IDictionary]$Esperado)
    $reglas = Get-Regla -Nombre $Nombre
    if ($reglas.Count -ne 1) { return "hay $($reglas.Count) reglas con ese nombre (se esperaba exactamente una)" }
    $regla = $reglas[0]
    if ($regla['Rule Name'] -cne $Nombre) { return "netsh devolvió la regla '$($regla['Rule Name'])'" }
    foreach ($campo in $Esperado.Keys) {
        $valor = if ($regla.Contains($campo)) { [string]$regla[$campo] } else { '(no está)' }
        $quiero = [string]$Esperado[$campo]
        if ($campo -eq 'Profiles') {
            $valor = ConvertTo-Perfiles $valor
            $quiero = ConvertTo-Perfiles $quiero
        }
        if ($valor -ne $quiero) { "$campo es '$valor' y se esperaba '$quiero'" }
    }
}

function Test-Acceso {
    param([Parameter(Mandatory)][string]$Ruta)
    if (-not (Test-Path -LiteralPath $Ruta -PathType Leaf)) { return 'no existe' }
    $destino = (New-Object -ComObject WScript.Shell).CreateShortcut($Ruta).TargetPath
    if ($destino -ne $ExeInstalado) { return "apunta a '$destino' y se esperaba '$ExeInstalado'" }
}

# Motivos si algún archivo de datos falta o cambió su SHA256 (nunca se miran fechas).
function Compare-Datos {
    foreach ($archivo in $script:Huellas.Keys) {
        $ruta = Join-Path $Datos $archivo
        if (-not (Test-Path -LiteralPath $ruta -PathType Leaf)) { "falta $archivo"; continue }
        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $ruta).Hash
        if ($hash -cne $script:Huellas[$archivo]) { "cambió el SHA256 de $archivo" }
    }
    if ($script:Huellas.Count -ne 3) { "se esperaban 3 archivos de datos con huella y hay $($script:Huellas.Count)" }
}

# Espera hasta $EsperaDesinstalarSegundos a que se vayan la carpeta del programa
# y la entrada de Aplicaciones (el desinstalador sigue desde una copia temporal).
function Wait-Desinstalado {
    $limite = (Get-Date).AddSeconds($EsperaDesinstalarSegundos)
    while ((Test-Path -LiteralPath $Programa) -or (Test-Path -LiteralPath $ClaveAplicaciones)) {
        if ((Get-Date) -gt $limite) {
            $quedan = @()
            if (Test-Path -LiteralPath $Programa) { $quedan += 'la carpeta del programa' }
            if (Test-Path -LiteralPath $ClaveAplicaciones) { $quedan += 'la entrada de Aplicaciones' }
            return "después de $EsperaDesinstalarSegundos s siguen: $($quedan -join ' y ')"
        }
        Start-Sleep -Milliseconds 500
    }
}

# ---------------------------------------------------------------- fases

$ReglaPermitir = [ordered]@{
    'Enabled' = 'Yes'; 'Direction' = 'In'; 'Profiles' = 'Private'; 'RemoteIP' = 'LocalSubnet'
    'Protocol' = 'TCP'; 'LocalPort' = '47800'; 'Program' = $NodeInstalado; 'Action' = 'Allow'
}
$ReglaBloquear = [ordered]@{
    'Enabled' = 'Yes'; 'Direction' = 'In'; 'Profiles' = 'Domain,Public'; 'Program' = $NodeInstalado; 'Action' = 'Block'
}

function Get-ChequeosInstalado {
    param([string]$Fase)
    @("${Fase}: el instalador sale con 0") +
    @($ArchivosPrograma | ForEach-Object { "${Fase}: archivo $_" }) +
    @(
        "${Fase}: valor MiniDeck de la clave Run",
        "${Fase}: acceso MiniDeck.lnk en el menú Inicio",
        "${Fase}: acceso MiniDeck.lnk en el escritorio",
        "${Fase}: entrada de Aplicaciones",
        "${Fase}: regla MiniDeck iPad",
        "${Fase}: regla MiniDeck bloqueo red publica",
        "${Fase}: regla vieja MiniDeck borrada",
        "${Fase}: datos intactos (mismos SHA256)"
    )
}

function Get-ChequeosDesinstalado {
    param([string]$Fase)
    @(
        "${Fase}: el desinstalador sale con 0",
        "${Fase}: carpeta del programa y entrada de Aplicaciones borradas",
        "${Fase}: valor MiniDeck de Run quitado",
        "${Fase}: acceso del menú Inicio borrado",
        "${Fase}: acceso del escritorio borrado",
        "${Fase}: regla MiniDeck iPad borrada",
        "${Fase}: regla MiniDeck bloqueo red publica borrada",
        "${Fase}: datos intactos (mismos SHA256)"
    )
}

# (b)/(d) instalar o actualizar, y (c) comprobar.
function Invoke-Instalar {
    param([Parameter(Mandatory)][string]$Fase)
    $Log = Join-Path $Temporal "$Fase.log"
    Test-Chequeo "${Fase}: el instalador sale con 0" {
        Invoke-Proceso -Exe $Instalador -Argumentos ('/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /TASKS="desktopicon,inicio,firewall" /LOG="' + $Log + '"')
    }
    foreach ($archivo in $ArchivosPrograma) {
        Test-Chequeo "${Fase}: archivo $archivo" {
            if (-not (Test-Path -LiteralPath (Join-Path $Programa $archivo) -PathType Leaf)) { 'no está en la carpeta del programa' }
        }
    }
    Test-Chequeo "${Fase}: valor MiniDeck de la clave Run" {
        $valor = Get-ValorRun
        $quiero = '"' + $ExeInstalado + '"'
        if ($null -eq $valor) { 'no existe' } elseif ($valor -ne $quiero) { "es '$valor' y se esperaba '$quiero'" }
    }
    Test-Chequeo "${Fase}: acceso MiniDeck.lnk en el menú Inicio" { Test-Acceso -Ruta $AccesoInicio }
    Test-Chequeo "${Fase}: acceso MiniDeck.lnk en el escritorio" { Test-Acceso -Ruta $AccesoEscritorio }
    Test-Chequeo "${Fase}: entrada de Aplicaciones" {
        if (-not (Test-Path -LiteralPath $ClaveAplicaciones)) { 'no existe' }
    }
    Test-Chequeo "${Fase}: regla MiniDeck iPad" { Test-Regla -Nombre 'MiniDeck iPad' -Esperado $ReglaPermitir }
    Test-Chequeo "${Fase}: regla MiniDeck bloqueo red publica" { Test-Regla -Nombre 'MiniDeck bloqueo red publica' -Esperado $ReglaBloquear }
    Test-Chequeo "${Fase}: regla vieja MiniDeck borrada" {
        $viejas = Get-Regla -Nombre 'MiniDeck'
        if ($viejas.Count -ne 0) { "sigue ($($viejas.Count))" }
    }
    Test-Chequeo "${Fase}: datos intactos (mismos SHA256)" { Compare-Datos }
}

# (e) desinstalar y comprobar.
function Invoke-Desinstalar {
    param([Parameter(Mandatory)][string]$Fase)
    $script:DesinstalacionCorrio = $true
    $LogDesinstalar = Join-Path $Temporal "$Fase.log"
    Test-Chequeo "${Fase}: el desinstalador sale con 0" {
        if (-not (Test-Path -LiteralPath $Desinstalador -PathType Leaf)) {
            'no está unins000.exe'
        } else {
            Invoke-Proceso -Exe $Desinstalador -Argumentos ('/VERYSILENT /SUPPRESSMSGBOXES /LOG="' + $LogDesinstalar + '"')
        }
    }
    Test-Chequeo "${Fase}: carpeta del programa y entrada de Aplicaciones borradas" { Wait-Desinstalado }
    Test-Chequeo "${Fase}: valor MiniDeck de Run quitado" {
        $valor = Get-ValorRun
        if ($null -ne $valor) { "sigue: '$valor'" }
    }
    Test-Chequeo "${Fase}: acceso del menú Inicio borrado" { if (Test-Path -LiteralPath $AccesoInicio) { 'sigue' } }
    Test-Chequeo "${Fase}: acceso del escritorio borrado" { if (Test-Path -LiteralPath $AccesoEscritorio) { 'sigue' } }
    Test-Chequeo "${Fase}: regla MiniDeck iPad borrada" {
        $quedan = Get-Regla -Nombre 'MiniDeck iPad'
        if ($quedan.Count -ne 0) { "sigue ($($quedan.Count))" }
    }
    Test-Chequeo "${Fase}: regla MiniDeck bloqueo red publica borrada" {
        $quedan = Get-Regla -Nombre 'MiniDeck bloqueo red publica'
        if ($quedan.Count -ne 0) { "sigue ($($quedan.Count))" }
    }
    Test-Chequeo "${Fase}: datos intactos (mismos SHA256)" { Compare-Datos }
}

# Todo lo que tiene que imprimir PASA. Si uno no corrió (el script se cortó o
# un cambio se lo saltó), al final es FALLA.
$ChequeosEsperados = @(
    'preparación: instalador construido',
    'preparación: datos ficticios',
    'preparación: regla vieja MiniDeck creada'
) + (Get-ChequeosInstalado 'instalar') + (Get-ChequeosInstalado 'actualizar') + (Get-ChequeosDesinstalado 'desinstalar') + @(
    'la prueba llegó al final',
    'logs de Inno sin el token'
)

# ---------------------------------------------------------------- la prueba

$script:Huellas = [ordered]@{}
# PNG válido de 1x1 (firma, IHDR, IDAT, IEND con sus CRC).
$PngFicticio = [Convert]::FromBase64String('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==')
$BotonesFicticios = '{"version":2,"profiles":[{"id":"general","name":"General","buttons":[{"id":"copiar","label":"Copiar","color":"#3B82F6","action":{"type":"hotkey","keys":["ctrl","c"]}}]}]}'

try {
    $null = New-Item -ItemType Directory -Path $Temporal -Force
    Test-Chequeo 'preparación: instalador construido' {
        if (-not (Test-Path -LiteralPath $Instalador -PathType Leaf)) { 'no está installer\Output\MiniDeck-Setup.exe' }
    }

    # (a) Datos ficticios. El token: 32 bytes aleatorios en hex, como uno real;
    # solo vive en config.local.json y en una variable que nunca se imprime.
    $null = New-Item -ItemType Directory -Path (Join-Path $Datos 'iconos') -Force
    $bytesToken = [byte[]]::new(32)
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytesToken)
    $script:TokenFicticio = [Convert]::ToHexString($bytesToken).ToLowerInvariant()
    [System.IO.File]::WriteAllBytes((Join-Path $Datos 'config.local.json'), [System.Text.Encoding]::UTF8.GetBytes('{"port":47800,"token":"' + $script:TokenFicticio + '"}'))
    [System.IO.File]::WriteAllBytes((Join-Path $Datos 'buttons.local.json'), [System.Text.Encoding]::UTF8.GetBytes($BotonesFicticios))
    $hashPng = [Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData($PngFicticio)).ToLowerInvariant()
    $imagen = "iconos\$hashPng.png"
    [System.IO.File]::WriteAllBytes((Join-Path $Datos $imagen), $PngFicticio)
    foreach ($archivo in @('config.local.json', 'buttons.local.json', $imagen)) {
        $script:Huellas[$archivo] = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $Datos $archivo)).Hash
    }
    Test-Chequeo 'preparación: datos ficticios' {
        if ($script:Huellas.Count -ne 3) { "hay $($script:Huellas.Count) huellas y se esperaban 3" }
        $base = [System.IO.Path]::GetFileNameWithoutExtension($imagen)
        if ($script:Huellas[$imagen].ToLowerInvariant() -cne $base) { 'el nombre de la imagen no es su sha256' }
        $json = Get-Content -LiteralPath (Join-Path $Datos 'buttons.local.json') -Raw | ConvertFrom-Json
        if ($json.version -ne 2) { 'buttons.local.json no es versión 2' }
    }

    Test-Chequeo 'preparación: regla vieja MiniDeck creada' {
        $null = & $Netsh advfirewall firewall add rule 'name=MiniDeck' 'dir=in' 'action=allow' 'protocol=TCP' 'localport=47800'
        if ($LASTEXITCODE -ne 0) {
            "netsh add rule salió con $LASTEXITCODE"
        } else {
            $viejas = Get-Regla -Nombre 'MiniDeck'
            if ($viejas.Count -ne 1) { "netsh muestra $($viejas.Count) reglas MiniDeck" }
        }
    }

    Invoke-Instalar -Fase 'instalar'
    Invoke-Instalar -Fase 'actualizar'
    Invoke-Desinstalar -Fase 'desinstalar'
    Add-Resultado -Nombre 'la prueba llegó al final' -Pasa $true
} catch {
    Add-Resultado -Nombre 'la prueba llegó al final' -Pasa $false -motivo "excepción: $($_.Exception.Message)"
} finally {
    # Si se cortó antes de desinstalar, igual se desinstala lo que quedó.
    if (-not $script:DesinstalacionCorrio -and (Test-Path -LiteralPath $Desinstalador)) {
        Write-Output 'Limpieza: se desinstala lo que quedó instalado.'
        Invoke-Desinstalar -Fase 'limpieza'
    }
}

# El token no puede estar en ningún log de Inno (instalar, actualizar, desinstalar).
Test-Chequeo 'logs de Inno sin el token' {
    $logs = @(Get-ChildItem -LiteralPath $Temporal -Filter '*.log' -File)
    if ($logs.Count -eq 0) { 'no hay logs de Inno' }
    foreach ($archivoLog in $logs) {
        if ([System.IO.File]::ReadAllText($archivoLog.FullName).Contains($script:TokenFicticio)) { "$($archivoLog.Name) contiene el token" }
    }
}

foreach ($esperado in $ChequeosEsperados) {
    if (-not $script:Resultados.Contains($esperado)) {
        Write-Output "FALLA ${esperado}: no corrió"
        $script:Fallas++
    }
}

# Con alguna FALLA, los logs de Inno ayudan a ver qué pasó; solo si no tienen el
# token, y sin que GitHub interprete comandos "::" que vinieran adentro.
if ($script:Fallas -gt 0 -and $script:Resultados.Contains('logs de Inno sin el token') -and $script:Resultados['logs de Inno sin el token']) {
    $marca = [guid]::NewGuid().ToString('N')
    foreach ($archivoLog in @(Get-ChildItem -LiteralPath $Temporal -Filter '*.log' -File)) {
        Write-Output "::group::Log de Inno: $($archivoLog.Name)"
        Write-Output "::stop-commands::$marca"
        Get-Content -LiteralPath $archivoLog.FullName | Write-Output
        Write-Output "::${marca}::"
        Write-Output '::endgroup::'
    }
}

$pasan = @($script:Resultados.Values | Where-Object { $_ }).Count
Write-Output "Resumen: $pasan PASA, $($script:Fallas) FALLA ($($ChequeosEsperados.Count) chequeos esperados)."
if ($script:Fallas -gt 0) {
    Write-Output 'La prueba de instalación FALLA.'
    exit 1
}
exit 0
