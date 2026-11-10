import { useEffect, useRef, useState, useCallback } from 'react';

const BRIDGE_URL = 'ws://127.0.0.1:8888';

export interface NfcBridgeState {
  /** WebSocket com a ponte local está aberto */
  connected: boolean;
  /** Nome do leitor plugado na máquina, ou null se nenhum leitor */
  readerName: string | null;
  lastUid: string | null;
  error: string | null;
}

/** Mensagens que a ponte envia (ver bridge/server.cjs) */
type BridgeMessage =
  | { event: 'status'; reader?: unknown }
  | { event: 'card'; uid?: unknown }
  | { event: 'card_removed' };

/** UID ISO 14443-A: 4, 7 ou 10 bytes em hex. Qualquer outra coisa é descartada. */
const UID_RE = /^(?:[0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$/;

export interface NfcBridgeActions {
  connect: () => void;
  disconnect: () => void;
}

/**
 * Conecta à ponte NFC local (bridge/server.cjs) e avisa quando uma tag é lida.
 * A ponte só lê o UID; o saldo fica no banco.
 */
export function useNfcBridge(
  onTagRead?: (uid: string) => void,
  autoConnect = false,
): NfcBridgeState & NfcBridgeActions {
  const [state, setState] = useState<NfcBridgeState>({
    connected: false,
    readerName: null,
    lastUid: null,
    error: null,
  });

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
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
    setState((s) => ({ ...s, error: null }));

    let ws: WebSocket;
    try {
      ws = new WebSocket(BRIDGE_URL);
    } catch {
      setState((s) => ({ ...s, connected: false, error: 'WebSocket não suportado ou bloqueado pelo navegador' }));
      return;
    }

    ws.onopen = () => {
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

      if (data.event === 'status') {
        const readerName = typeof data.reader === 'string' ? data.reader.slice(0, 100) : null;
        setState((s) => ({ ...s, readerName }));
        return;
      }

      if (data.event === 'card' && typeof data.uid === 'string') {
        const uid = data.uid.toUpperCase();
        if (!UID_RE.test(uid)) return;
        setState((s) => ({ ...s, lastUid: uid }));
        onTagReadRef.current?.(uid);
      }
    };

    ws.onclose = () => {
      setState((s) => ({ ...s, connected: false, readerName: null }));
      reconnectTimer.current = setTimeout(() => {
        if (wsRef.current === ws) connect();
      }, 3000);
    };

    ws.onerror = () => {
      setState((s) => ({
        ...s,
        connected: false,
        error: 'Não foi possível conectar à ponte NFC (127.0.0.1:8888). Ela está rodando nesta máquina?',
      }));
    };

    wsRef.current = ws;
  }, [cleanup]);

  const disconnect = useCallback(() => {
    cleanup();
    setState({ connected: false, readerName: null, lastUid: null, error: null });
  }, [cleanup]);

  useEffect(() => {
    if (autoConnect) connect();
    return cleanup;
  }, [autoConnect, connect, cleanup]);

  return { ...state, connect, disconnect };
}
