#!/usr/bin/env bash
# Monta o zip de instalação da Ponte NFC PsyTAG para Windows.
#
#   ./scripts/build-windows.sh --base <gravador-base.zip | pasta> [--version N]
#
# --base: de onde vêm o node.exe portátil (Windows x64) e o pcsclite.node compilado
#         para ele. Aceita o gravador-base.zip do two-step-code-checker (o .env dele
#         NÃO é copiado) ou uma pasta contendo node/node.exe e pcsclite.node.
set -euo pipefail

BRIDGE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_ROOT="$(cd "$BRIDGE/.." && pwd)"
DEST_DIR="$HOME/Downloads"
BASE=""
VERSION=""
ORIGINS='["https://flow-psy-tag.lovable.app"]'

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base)    BASE="$2"; shift 2 ;;
    --version) VERSION="$2"; shift 2 ;;
    *) echo "Argumento desconhecido: $1" >&2; exit 1 ;;
  esac
done
[[ -n "$BASE" && -e "$BASE" ]] || { echo "[!] informe --base (gravador-base.zip ou pasta com node/node.exe e pcsclite.node)" >&2; exit 1; }

if [[ -z "$VERSION" ]]; then
  LATEST=$(ls -1 "$DEST_DIR"/ponte-nfc-psytag-windows-v*.zip 2>/dev/null | sed -E 's/.*-v([0-9]+)\.zip/\1/' | sort -n | tail -1 || true)
  VERSION=$(( ${LATEST:-0} + 1 ))
fi
ZIP="$DEST_DIR/ponte-nfc-psytag-windows-v${VERSION}.zip"
[[ -e "$ZIP" ]] && { echo "[!] $ZIP já existe — use --version" >&2; exit 1; }

WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
OUT="$WORK/ponte-nfc-psytag"
mkdir -p "$OUT/node"

# 1. node.exe + pcsclite.node (somente esses dois arquivos)
if [[ -d "$BASE" ]]; then
  cp "$BASE/node/node.exe" "$OUT/node/node.exe"
  cp "$BASE/pcsclite.node" "$OUT/pcsclite.node"
else
  python3 - "$BASE" "$OUT" <<'PY'
import sys, zipfile, os
z = zipfile.ZipFile(sys.argv[1]); out = sys.argv[2]
want = {'node/node.exe': 'node/node.exe', 'pcsclite.node': 'pcsclite.node'}
found = set()
for n in z.namelist():
    for suffix, dest in want.items():
        if n.endswith('/' + suffix) and n.count('/') == suffix.count('/') + 1:
            with z.open(n) as src, open(os.path.join(out, dest), 'wb') as dst: dst.write(src.read())
            found.add(suffix)
missing = set(want) - found
assert not missing, f'faltando no base: {missing}'
PY
fi

# 2. Código: bundle de arquivo único direto do repo (versão vem do package.json)
( cd "$BRIDGE" && NODE_PATH="$APP_ROOT/node_modules" node scripts/bundle.mjs server.cjs "$OUT/ponte.cjs" )

# 3. Configuração
cat > "$OUT/config.json" <<EOF
{
  "_leia": "Enderecos do app que podem usar o leitor. Um por linha, entre aspas, separados por virgula. Depois de editar, reinicie o computador ou a ponte.",
  "allowedOrigins": $ORIGINS
}
EOF

# 4. Scripts Windows (CRLF obrigatório para o CMD)
crlf () { sed 's/$/\r/' > "$OUT/$1"; }

crlf "INICIAR-PONTE.bat" <<'EOF'
@echo off
chcp 65001 > nul
cd /d "%~dp0"
title Ponte NFC PsyTAG - NAO FECHE ESTA JANELA
:loop
.\node\node.exe ponte.cjs
echo.
echo [!] A ponte parou. Reiniciando em 5 segundos... (feche a janela para encerrar)
timeout /t 5 /nobreak > nul
goto loop
EOF

crlf "INSTALAR.bat" <<'EOF'
@echo off
chcp 65001 > nul
net session > nul 2>&1
if %errorlevel% neq 0 (
  echo.
  echo [!] Clique com o botao direito em INSTALAR.bat e escolha "Executar como administrador".
  echo.
  pause
  exit /b 1
)
set "DEST=%ProgramFiles%\PsyTAG Ponte NFC"
set "ATALHO=%ProgramData%\Microsoft\Windows\Start Menu\Programs\StartUp\Ponte NFC PsyTAG.lnk"
set "MENU=%ProgramData%\Microsoft\Windows\Start Menu\Programs\Ponte NFC PsyTAG.lnk"
echo.
echo Instalando em "%DEST%" ...
taskkill /f /t /fi "WINDOWTITLE eq Ponte NFC PsyTAG*" > nul 2>&1
taskkill /f /t /fi "WINDOWTITLE eq Administrador: Ponte NFC PsyTAG*" > nul 2>&1
taskkill /f /t /fi "WINDOWTITLE eq Administrator: Ponte NFC PsyTAG*" > nul 2>&1
powershell -NoProfile -Command "Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '%ProgramFiles%\PsyTAG Ponte NFC\*' } | Stop-Process -Force" > nul 2>&1
if not exist "%DEST%" mkdir "%DEST%"
xcopy /e /i /y /q "%~dp0node" "%DEST%\node" > nul
copy /y "%~dp0ponte.cjs" "%DEST%\" > nul
copy /y "%~dp0pcsclite.node" "%DEST%\" > nul
copy /y "%~dp0INICIAR-PONTE.bat" "%DEST%\" > nul
copy /y "%~dp0DESINSTALAR.bat" "%DEST%\" > nul
copy /y "%~dp0LEIA-ME.txt" "%DEST%\" > nul
if not exist "%DEST%\config.json" copy /y "%~dp0config.json" "%DEST%\" > nul
powershell -NoProfile -Command "foreach ($p in @('%ATALHO%','%MENU%')) { $s=(New-Object -ComObject WScript.Shell).CreateShortcut($p); $s.TargetPath=$env:SystemRoot+'\System32\conhost.exe'; $s.Arguments='cmd.exe /c INICIAR-PONTE.bat'; $s.WorkingDirectory='%DEST%'; $s.Description='Ponte NFC PsyTAG'; $s.WindowStyle=7; $s.Save() }"
if %errorlevel% neq 0 ( echo [!] Falha ao criar os atalhos. & pause & exit /b 1 )
echo.
echo Instalado. A ponte vai abrir sozinha toda vez que o Windows iniciar.
echo Para abrir manualmente: menu Iniciar, "Ponte NFC PsyTAG".
echo Iniciando agora (janela minimizada, sem modo administrador)...
rem explorer abre o atalho como o usuario comum (nao herda o administrador deste instalador).
rem O atalho chama conhost.exe direto: mesma janela (titulo, minimizada) na instalacao e no boot,
rem sem depender do terminal padrao do Windows 11 (Windows Terminal).
explorer.exe "%MENU%"
echo.
pause
EOF

crlf "DESINSTALAR.bat" <<'EOF'
@echo off
chcp 65001 > nul
net session > nul 2>&1
if %errorlevel% neq 0 (
  echo [!] Execute como administrador.
  pause
  exit /b 1
)
taskkill /f /t /fi "WINDOWTITLE eq Ponte NFC PsyTAG*" > nul 2>&1
taskkill /f /t /fi "WINDOWTITLE eq Administrador: Ponte NFC PsyTAG*" > nul 2>&1
taskkill /f /t /fi "WINDOWTITLE eq Administrator: Ponte NFC PsyTAG*" > nul 2>&1
powershell -NoProfile -Command "Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '%ProgramFiles%\PsyTAG Ponte NFC\*' } | Stop-Process -Force" > nul 2>&1
del "%ProgramData%\Microsoft\Windows\Start Menu\Programs\StartUp\Ponte NFC PsyTAG.lnk" > nul 2>&1
del "%ProgramData%\Microsoft\Windows\Start Menu\Programs\Ponte NFC PsyTAG.lnk" > nul 2>&1
cd /d "%TEMP%"
rmdir /s /q "%ProgramFiles%\PsyTAG Ponte NFC"
echo Ponte NFC removida.
pause
EOF

crlf "LEIA-ME.txt" <<'EOF'
PONTE NFC - PsyTAG
==================
Faz o leitor ACR122U funcionar com o app PsyTAG no navegador.
A ponte so LE o codigo da pulseira. Ela nao grava nada na pulseira.

INSTALACAO (uma vez por computador)
1. Conecte o leitor ACR122U na USB. Se o Windows nao reconhecer,
   instale o driver em https://www.acs.com.hk (ACR122U, "PC/SC Driver").
2. Extraia este zip numa pasta qualquer.
3. Botao direito em INSTALAR.bat -> "Executar como administrador".
4. Pronto: uma janela "Ponte NFC PsyTAG" fica minimizada na barra de tarefas.
   Ela abre sozinha sempre que o Windows iniciar. NAO feche essa janela.

USO
1. Abra o app no Chrome ou Edge: https://flow-psy-tag.lovable.app
2. O painel "NFC Bridge" conecta sozinho.
3. Na primeira vez, o navegador pergunta se o site pode "acessar outros
   aplicativos e servicos neste dispositivo". Clique em PERMITIR.
4. O painel deve mostrar "Conectado". Encoste a pulseira no leitor.

PROBLEMAS
- Painel "Desconectado" / "Ponte NFC nao esta respondendo": a janela da ponte
  foi fechada. Reinicie o computador ou abra pelo menu Iniciar:
  "Ponte NFC PsyTAG". O app reconecta sozinho em alguns segundos.
- Painel "leitor NFC nao encontrado": leitor desconectado ou sem driver.
  Reconecte na USB e confira o driver.
- Janela da ponte mostra "Conexao recusada (origem)": o endereco do app
  mudou. Adicione o novo endereco em config.json e reinicie a ponte.
- Janela da ponte mostra "porta 8888 ja esta em uso": ha outra ponte aberta
  ou outro programa usando a porta. Reinicie o computador; se continuar,
  contate o suporte.

FECHAR A PONTE: o X da janela ou Ctrl+C seguido de "S" encerra a ponte ate o
proximo reinicio (ou ate abrir de novo pelo menu Iniciar). Ctrl+C seguido de
"N" so reinicia a ponte.

DESINSTALAR: botao direito em "C:\Program Files\PsyTAG Ponte NFC\DESINSTALAR.bat"
-> "Executar como administrador".
EOF

# 5. Empacota
python3 -c "import shutil,sys; shutil.make_archive(sys.argv[1][:-4],'zip',sys.argv[2],'ponte-nfc-psytag')" "$ZIP" "$WORK"

# 6. Sanidade
python3 - "$ZIP" <<'PY'
import zipfile, sys, json
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
names = [n for n in z.namelist() if not n.endswith('/')]
for req in ('ponte.cjs','pcsclite.node','node/node.exe','config.json','INSTALAR.bat','INICIAR-PONTE.bat','DESINSTALAR.bat','LEIA-ME.txt'):
    assert any(n.endswith('/' + req) for n in names), f'faltando {req}'
assert not any(n.endswith('.env') for n in names), '.env não pode ir no pacote'
assert not any('node_modules' in n for n in names), 'sobrou node_modules'
cfg = json.loads(z.read('ponte-nfc-psytag/config.json'))
print('OK:', len(names), 'arquivos; origens:', cfg['allowedOrigins'])
PY
echo "Pronto: $ZIP ($(du -h "$ZIP" | cut -f1))"
