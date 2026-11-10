/**
 * PsyTAG NFC Bridge — ponte local entre o leitor ACR122U (PC/SC) e o app no navegador.
 *
 * Só LEITURA do UID: a tag é a identificação do cliente; o saldo vive no banco.
 * A ponte não grava nada na tag.
 *
 * Transporte: WebSocket em ws://127.0.0.1:8888 (só loopback e origens permitidas).
 *
 * Mensagens enviadas ao app:
 *   { event: 'status', bridge, version, reader: string|null }      ao conectar e quando o leitor muda
 *   { event: 'card', uid }                                         tag encostada
 *   { event: 'card_removed' }                                      tag afastada
 *
 * Pedidos aceitos: { id?, action: 'status' } → { id, action, ok, ... }
 *
 * Config por variáveis de ambiente:
 *   NFC_ALLOWED_ORIGINS   origens do app em produção, separadas por vírgula
 *                         (ex.: https://psytag.lovable.app). Normalizadas com new URL().origin.
 *   NFC_ALLOW_LOCALHOST=1 libera http://localhost:* e http://127.0.0.1:* (só desenvolvimento)
 *   NFC_BRIDGE_PORT       (padrão 8888)
 */

const { NFC } = require('nfc-pcsc');
const { WebSocketServer, WebSocket } = require('ws');
const { version: VERSION } = require('./package.json');

const PORT = Number(process.env.NFC_BRIDGE_PORT || 8888);
const MAX_CLIENTS = 8;
const MAX_PAYLOAD = 1024; // bytes — o protocolo só tem mensagens minúsculas

const ALLOW_LOCALHOST = process.env.NFC_ALLOW_LOCALHOST === '1';
const LOCALHOST_ORIGINS = [/^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

const ALLOWED_ORIGINS = parseOrigins(process.env.NFC_ALLOWED_ORIGINS || '');

function parseOrigins(raw) {
  const out = new Set();
  for (const item of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    try {
      const { origin } = new URL(item);
      if (origin === 'null') throw new Error('origem opaca');
      if (origin !== item) console.warn(`[CFG] Origem "${item}" normalizada para "${origin}"`);
      out.add(origin);
    } catch {
      console.warn(`[CFG] Origem inválida ignorada: "${item}"`);
    }
  }
  return out;
}

// ── Estado do leitor ────────────────────────────────────────────
const nfc = new NFC();
let reader = null;
let cardUid = null;

function statusPayload() {
  return { event: 'status', bridge: 'psytag-nfc-bridge', version: VERSION, reader: reader ? reader.reader.name : null };
}

/** UID mascarado para log — o UID funciona como credencial do cliente. */
const maskUid = (uid) => (uid && uid.length > 4 ? `${uid.slice(0, 2)}…${uid.slice(-2)}` : '??');

// ── Controle de origem ──────────────────────────────────────────
function originAllowed(origin) {
  // Sem Origin = cliente fora do navegador (processo local); a porta só escuta em 127.0.0.1.
  // Navegadores sempre enviam Origin em WebSocket.
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  return ALLOW_LOCALHOST && LOCALHOST_ORIGINS.some((re) => re.test(origin));
}

// Log de recusas limitado: 1 linha por origem por minuto (evita flood de log).
const lastRejectLog = new Map();
function logRejected(origin, reason) {
  const key = `${reason}|${origin}`;
  const now = Date.now();
  if (now - (lastRejectLog.get(key) || 0) < 60_000) return;
  lastRejectLog.set(key, now);
  if (lastRejectLog.size > 200) lastRejectLog.clear();
  log(`[WS] Conexão recusada (${reason}): ${String(origin).slice(0, 100)}`);
}

// ── WebSocket ───────────────────────────────────────────────────
const wss = new WebSocketServer({
  host: '127.0.0.1',
  port: PORT,
  maxPayload: MAX_PAYLOAD,
  verifyClient: ({ origin, req }, done) => {
    if (!ALLOWED_HOSTS.has(req.headers.host)) {
      logRejected(req.headers.host, 'host');
      return done(false, 403, 'Host not allowed');
    }
    if (!originAllowed(origin)) {
      logRejected(origin, 'origem');
      return done(false, 403, 'Origin not allowed');
    }
    if (wss.clients.size >= MAX_CLIENTS) {
      logRejected(origin || 'local', 'limite de conexões');
      return done(false, 503, 'Too many connections');
    }
    done(true);
  },
});

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}

function broadcast(data) {
  for (const ws of wss.clients) send(ws, data);
}

function handleMessage(ws, raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return send(ws, { ok: false, error: 'JSON inválido' });
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return send(ws, { ok: false, error: 'Mensagem inválida' });
  }
  const id = typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : null;
  const action = typeof msg.action === 'string' ? msg.action.slice(0, 50) : null;
  if (action === 'status') {
    return send(ws, { id, action, ok: true, ...statusPayload(), event: undefined });
  }
  send(ws, { id, action, ok: false, error: 'Ação não suportada' });
}

wss.on('connection', (ws, req) => {
  log(`[WS] App conectado (${req.headers.origin || 'processo local'}) — total ${wss.clients.size}`);
  send(ws, statusPayload());

  ws.on('message', (raw) => {
    try {
      handleMessage(ws, raw);
    } catch (err) {
      log(`[WS] Erro ao tratar mensagem: ${err.message}`);
    }
  });

  // Frames inválidos (UTF-8 ruim, payload grande) emitem 'error' no socket; sem handler o processo cai.
  ws.on('error', (err) => log(`[WS] Conexão encerrada por erro: ${err.message}`));

  ws.on('close', () => log(`[WS] App desconectado — total ${wss.clients.size}`));
});

wss.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`
  ERRO: a porta ${PORT} já está em uso.
  Ou a ponte já está rodando, ou outro programa ocupou a porta.
  Se a ponte não estiver aberta em outra janela, avise o suporte — o app NÃO deve ser usado assim.
`);
    process.exit(1);
  }
  console.error('[WS] Erro:', err.message);
});

// ── Leitor ──────────────────────────────────────────────────────
nfc.on('reader', (r) => {
  log(`[NFC] Leitor conectado: ${r.reader.name}`);
  reader = r;
  broadcast(statusPayload());

  r.on('card', (c) => {
    const uid = (c.uid || '').toUpperCase();
    if (!uid) return log('[NFC] Tag sem UID legível — aproxime de novo');
    cardUid = uid;
    log(`[NFC] Tag ${maskUid(uid)}`);
    broadcast({ event: 'card', uid });
  });

  r.on('card.off', () => {
    log(`[NFC] Tag removida ${maskUid(cardUid)}`);
    cardUid = null;
    broadcast({ event: 'card_removed' });
  });

  r.on('error', (err) => log(`[NFC] Erro no leitor: ${err.message}`));

  r.on('end', () => {
    log(`[NFC] Leitor desconectado: ${r.reader.name}`);
    if (reader === r) {
      reader = null;
      cardUid = null;
      broadcast(statusPayload());
    }
  });
});

nfc.on('error', (err) => log(`[NFC] Erro: ${err.message}`));

function log(msg) {
  console.log(`${new Date().toLocaleTimeString('pt-BR')} ${msg}`);
}

const originsInfo = [
  ...ALLOWED_ORIGINS,
  ...(ALLOW_LOCALHOST ? ['http://localhost:* (modo desenvolvimento)'] : []),
];
console.log(`
  PsyTAG NFC Bridge v${VERSION} (somente leitura de UID)
  ws://127.0.0.1:${PORT}
  Origens liberadas: ${originsInfo.length ? originsInfo.join(', ') : 'NENHUMA — defina NFC_ALLOWED_ORIGINS com o endereço do app'}
  Aguardando leitor ACR122U... (Ctrl+C para sair)
`);

process.on('SIGINT', () => process.exit(0));
