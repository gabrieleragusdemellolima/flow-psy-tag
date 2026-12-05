/**
 * Teste da ponte contra o leitor real.
 * Uso: com a ponte rodando em modo dev (npm run dev), rode `npm test`, encoste a tag e depois afaste.
 */
const net = require('net');
const { WebSocket } = require('ws');
const PORT = Number(process.env.NFC_BRIDGE_PORT || 8888);
const URL = `ws://127.0.0.1:${PORT}`;

const results = [];
function check(name, cond, detail) {
  results.push(cond);
  console.log(`${cond ? 'OK    ' : 'FALHOU'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function finish() {
  const failed = results.filter((x) => !x).length;
  console.log(`\n${results.length - failed}/${results.length} passaram`);
  process.exit(failed ? 1 : 0);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Recusa só conta se o servidor respondeu com o status HTTP esperado (ponte desligada não passa). */
function expectRejected(name, opts, status = 403) {
  return new Promise((resolve) => {
    const ws = new WebSocket(URL, opts);
    ws.on('open', () => { check(name, false, 'conectou'); ws.close(); resolve(); });
    ws.on('unexpected-response', (_req, res) => { check(name, res.statusCode === status, `HTTP ${res.statusCode}`); resolve(); });
    ws.on('error', (e) => { if (!/Unexpected server response/.test(e.message)) { check(name, false, e.message); resolve(); } });
  });
}

function bridgeAlive() {
  return new Promise((resolve) => {
    const ws = new WebSocket(URL);
    ws.on('message', () => { ws.close(); resolve(true); });
    ws.on('error', () => resolve(false));
  });
}

/** Manda um frame WebSocket cru (sem máscara válida/UTF-8 inválido) para tentar derrubar a ponte. */
function sendRawBadFrame() {
  return new Promise((resolve) => {
    const ws = new WebSocket(URL);
    ws.on('open', () => {
      const sock = ws._socket;
      // FIN+texto, mascarado, len 2, máscara zero, payload 0xC3 0x28 (UTF-8 inválido)
      sock.write(Buffer.from([0x81, 0x82, 0, 0, 0, 0, 0xc3, 0x28]));
      setTimeout(resolve, 300);
    });
    ws.on('error', () => resolve());
  });
}

(async () => {
  // 1) Controle de acesso
  await expectRejected('recusa origem de outro site', { origin: 'https://site-malicioso.example.com' });
  await expectRejected('recusa outro projeto do Lovable', { origin: 'https://projeto-qualquer.lovable.app' });
  await expectRejected('recusa Origin null (iframe sandbox)', { origin: 'null' });
  await expectRejected('recusa Host diferente (DNS rebinding)', { headers: { Host: `evil.example.com:${PORT}` } });

  // 2) Robustez: nada disso pode derrubar a ponte
  for (const [name, payload] of [['null', 'null'], ['array', '[]'], ['número', '42'], ['texto', 'abc']]) {
    const ws = new WebSocket(URL);
    await new Promise((r) => ws.on('open', r));
    ws.send(payload);
    await sleep(150);
    ws.close();
  }
  check('sobrevive a mensagens JSON malformadas (null, array, número, texto)', await bridgeAlive());

  await sendRawBadFrame();
  check('sobrevive a frame com UTF-8 inválido', await bridgeAlive());

  {
    const ws = new WebSocket(URL);
    await new Promise((r) => ws.on('open', r));
    ws.on('error', () => {});
    ws.send('x'.repeat(10_000));
    await sleep(300);
    check('sobrevive a mensagem acima do limite (10 KB)', await bridgeAlive());
  }

  {
    const sockets = [];
    for (let i = 0; i < 8; i++) {
      const ws = new WebSocket(URL);
      ws.on('error', () => {});
      await new Promise((r) => { ws.on('open', r); ws.on('unexpected-response', r); });
      sockets.push(ws);
    }
    await expectRejected('limita conexões simultâneas', {}, 503);
    sockets.forEach((s) => s.close());
    await sleep(300);
  }

  start();
})();

function start() {
  const ws = new WebSocket(URL, { origin: 'http://localhost:8080' });
  let uid = null;
  let statusSeen = false;
  ws.on('error', (e) => { check('aceita origem do app (localhost em modo dev)', false, e.message); finish(); });
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.event === 'status' && !statusSeen) {
      statusSeen = true;
      check('aceita origem do app (localhost em modo dev)', true);
      check('status informa o leitor', !!msg.reader, msg.reader);
      check('status identifica a ponte', msg.bridge === 'psytag-nfc-bridge' && !!msg.version, `v${msg.version}`);
      ws.send(JSON.stringify({ id: 'x1', action: 'write_balance', value: 999 }));
      console.log('\nEncoste a tag no leitor...');
    } else if (msg.id === 'x1') {
      check('recusa comando de gravação', msg.ok === false, msg.error);
    } else if (msg.event === 'card') {
      uid = msg.uid;
      check('lê UID da tag', /^[0-9A-F]{8,20}$/.test(uid), uid);
      console.log('Agora afaste a tag...');
    } else if (msg.event === 'card_removed') {
      check('avisa tag removida sem UID', !('uid' in msg) && !!uid);
      finish();
    }
  });
}

setTimeout(() => { check('tag lida e removida dentro de 2 min', false, 'nenhuma tag detectada'); finish(); }, 120000);
