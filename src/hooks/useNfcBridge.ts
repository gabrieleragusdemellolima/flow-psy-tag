import { useEffect, useRef, useState, useCallback } from 'react';
import { toast } from 'sonner';

const BRIDGE_URL = 'ws://127.0.0.1:8888';

/** Espera entre tentativas de reconexão: 2 s, 4 s, 8 s e depois a cada 10 s. */
const RETRY_DELAYS_MS = [2000, 4000, 8000, 10000];

const ERROR_OFFLINE = 'A Ponte NFC não está respondendo neste computador. Tentando reconectar…';

export interface NfcBridgeState {
  /** WebSocket com a ponte local está aberto */
  connected: boolean;
  /** Nome do leitor plugado na máquina, ou null se nenhum leitor */
  readerName: string | null;
  /** UID da tag que está encostada agora (null quando afastada ou sem ponte/leitor) */
  lastUid: string | null;
  error: string | null;
}

/** Mensagens que a ponte envia (ver bridge/server.cjs) */
type BridgeMessage =
  | { event: 'status'; reader?: unknown }
  | { event: 'card'; uid?: unknown }
  | { event: 'card_removed' }
  | { event: 'read_error' };

/** UID ISO 14443-A: 4, 7 ou 10 bytes em hex. Qualquer outra coisa é descartada. */
const UID_RE = /^(?:[0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$/;

export interface NfcBridgeActions {
  connect: () => void;
  disconnect: () => void;
}

/**
 * Conecta à ponte NFC local (bridge/server.cjs) e avisa quando uma tag é lida.
 * A ponte só lê o UID; o saldo fica no banco.
 *
 * Com autoConnect (padrão), conecta ao abrir a página e reconecta sozinho se a ponte cair.
 * "Desconectar" interrompe isso até o usuário clicar em "Conectar" de novo.
 */
export function useNfcBridge(
  onTagRead?: (uid: string) => void,
  autoConnect = true,
): NfcBridgeState & NfcBridgeActions {
  const [state, setState] = useState<NfcBridgeState>({
    connected: false,
    readerName: null,
    lastUid: null,
    error: null,
  });

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attempts = useRef(0);
  const onTagReadRef = useRef(onTagRead);
  onTagReadRef.current = onTagRead;

  const cleanup = useCallback(() => {
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
    if (wsRef.current) {
      wsRef.current.onopen = null;
      wsRef.current.onmessage = null;
      wsRef.current.onclose = null;
      wsRef.current.onerror = null;
      wsRef.current.close();
      wsRef.current = null;
    }
  }, []);

  const connect = useCallback(() => {
    cleanup();
    // O erro anterior continua visível até a conexão abrir (não pisca a cada tentativa).

    let ws: WebSocket;
    try {
      ws = new WebSocket(BRIDGE_URL);
    } catch {
      setState((s) => ({ ...s, connected: false, lastUid: null, error: 'WebSocket não suportado ou bloqueado pelo navegador' }));
      return;
    }

    ws.onopen = () => {
      attempts.current = 0;
      setState((s) => ({ ...s, connected: true, error: null }));
    };

    ws.onmessage = (event) => {
      let data: BridgeMessage | null;
      try {
        data = JSON.parse(event.data) as BridgeMessage | null;
      } catch {
        return;
      }
      if (!data || typeof data !== 'object') return;

      switch (data.event) {
        case 'status': {
          const readerName = typeof data.reader === 'string' ? data.reader.slice(0, 100) : null;
          setState((s) => ({ ...s, readerName, lastUid: readerName ? s.lastUid : null }));
          return;
        }
        case 'card': {
          if (typeof data.uid !== 'string') return;
          const uid = data.uid.toUpperCase();
          if (!UID_RE.test(uid)) return;
          setState((s) => ({ ...s, lastUid: uid }));
          onTagReadRef.current?.(uid);
          return;
        }
        case 'card_removed':
          setState((s) => ({ ...s, lastUid: null }));
          return;
        case 'read_error':
          toast.warning('Não foi possível ler a pulseira. Aproxime de novo e segure um instante.', {
            id: 'nfc-read-error',
          });
          return;
      }
    };

    // Falha ao conectar também passa por aqui (onerror vem antes e não traz detalhe).
    ws.onclose = () => {
      setState((s) => ({ ...s, connected: false, readerName: null, lastUid: null, error: ERROR_OFFLINE }));
      const delay = RETRY_DELAYS_MS[Math.min(attempts.current, RETRY_DELAYS_MS.length - 1)];
      attempts.current += 1;
      reconnectTimer.current = setTimeout(() => {
        if (wsRef.current === ws) connect();
      }, delay);
    };

    wsRef.current = ws;
  }, [cleanup]);

  const disconnect = useCallback(() => {
    cleanup();
    attempts.current = 0;
    setState({ connected: false, readerName: null, lastUid: null, error: null });
  }, [cleanup]);

  useEffect(() => {
    if (autoConnect) connect();
    return cleanup;
  }, [autoConnect, connect, cleanup]);

  return { ...state, connect, disconnect };
}
