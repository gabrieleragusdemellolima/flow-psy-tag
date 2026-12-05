import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toast } from 'sonner';
import { useNfcBridge } from './useNfcBridge';

/** WebSocket falso: o teste decide quando abre, fecha e o que a ponte envia. */
class FakeWS {
  static instances: FakeWS[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeWS.instances.push(this);
  }
  close() {
    this.closed = true;
  }
  // helpers do teste
  open() {
    this.onopen?.();
  }
  send(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop() {
    this.onerror?.();
    this.onclose?.();
  }
}

const last = () => FakeWS.instances[FakeWS.instances.length - 1];
const READER = { event: 'status', bridge: 'psytag-nfc-bridge', version: '0.1.0', reader: 'ACS ACR122 0' };

beforeEach(() => {
  FakeWS.instances = [];
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeWS);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useNfcBridge', () => {
  it('conecta sozinho ao abrir e fica conectado (sem loop de reconexão)', () => {
    const { result } = renderHook(() => useNfcBridge());
    expect(FakeWS.instances).toHaveLength(1);
    expect(last().url).toBe('ws://127.0.0.1:8888');
    act(() => {
      last().open();
      last().send(READER);
    });
    act(() => vi.advanceTimersByTime(60_000));
    expect(FakeWS.instances).toHaveLength(1);
    expect(result.current.connected).toBe(true);
    expect(result.current.readerName).toBe('ACS ACR122 0');
  });

  it('autoConnect=false não conecta até chamar connect()', () => {
    renderHook(() => useNfcBridge(undefined, false));
    expect(FakeWS.instances).toHaveLength(0);
  });

  it('lê o UID e limpa quando a tag é afastada', () => {
    const onTag = vi.fn();
    const { result } = renderHook(() => useNfcBridge(onTag));
    act(() => {
      last().open();
      last().send(READER);
      last().send({ event: 'card', uid: 'e30bf5eb' });
    });
    expect(onTag).toHaveBeenCalledWith('E30BF5EB');
    expect(result.current.lastUid).toBe('E30BF5EB');
    act(() => last().send({ event: 'card_removed' }));
    expect(result.current.lastUid).toBeNull();
  });

  it('ignora UID fora do formato ISO 14443-A', () => {
    const onTag = vi.fn();
    renderHook(() => useNfcBridge(onTag));
    act(() => {
      last().open();
      last().send({ event: 'card', uid: '<script>' });
      last().send({ event: 'card', uid: 'ABC' });
    });
    expect(onTag).not.toHaveBeenCalled();
  });

  it('limpa UID e leitor quando o leitor é desplugado', () => {
    const { result } = renderHook(() => useNfcBridge());
    act(() => {
      last().open();
      last().send(READER);
      last().send({ event: 'card', uid: 'E30BF5EB' });
      last().send({ ...READER, reader: null });
    });
    expect(result.current.connected).toBe(true);
    expect(result.current.readerName).toBeNull();
    expect(result.current.lastUid).toBeNull();
  });

  it('ponte fora do ar: limpa UID, erro fixo entre tentativas e não reemite a tag antiga', () => {
    const onTag = vi.fn();
    const { result } = renderHook(() => useNfcBridge(onTag));
    act(() => {
      last().open();
      last().send(READER);
      last().send({ event: 'card', uid: 'E30BF5EB' });
    });
    expect(onTag).toHaveBeenCalledTimes(1);

    act(() => last().drop());
    expect(result.current.connected).toBe(false);
    expect(result.current.lastUid).toBeNull();
    const err = result.current.error;
    expect(err).toMatch(/Ponte NFC/);

    // Várias tentativas falhando: erro nunca some, UID nunca volta, callback não dispara.
    for (let i = 0; i < 6; i++) {
      act(() => vi.advanceTimersByTime(10_000));
      expect(result.current.error).toBe(err);
      expect(result.current.lastUid).toBeNull();
      act(() => last().drop());
    }
    expect(onTag).toHaveBeenCalledTimes(1);
  });

  it('reconecta com espera crescente: 2 s, 4 s, 8 s, depois 10 s', () => {
    renderHook(() => useNfcBridge());
    const expectNewAfter = (ms: number) => {
      const n = FakeWS.instances.length;
      act(() => vi.advanceTimersByTime(ms - 1));
      expect(FakeWS.instances).toHaveLength(n);
      act(() => vi.advanceTimersByTime(1));
      expect(FakeWS.instances).toHaveLength(n + 1);
    };
    act(() => last().drop());
    expectNewAfter(2000);
    act(() => last().drop());
    expectNewAfter(4000);
    act(() => last().drop());
    expectNewAfter(8000);
    act(() => last().drop());
    expectNewAfter(10000);
    act(() => last().drop());
    expectNewAfter(10000);
  });

  it('volta a 2 s depois de uma conexão bem-sucedida e limpa o erro', () => {
    const { result } = renderHook(() => useNfcBridge());
    act(() => last().drop());
    act(() => vi.advanceTimersByTime(2000));
    act(() => last().drop());
    act(() => vi.advanceTimersByTime(4000));
    act(() => last().open());
    expect(result.current.error).toBeNull();
    act(() => last().drop());
    const n = FakeWS.instances.length;
    act(() => vi.advanceTimersByTime(2000));
    expect(FakeWS.instances).toHaveLength(n + 1);
  });

  it('Desconectar para as tentativas', () => {
    const { result } = renderHook(() => useNfcBridge());
    act(() => last().drop());
    act(() => result.current.disconnect());
    const n = FakeWS.instances.length;
    act(() => vi.advanceTimersByTime(60_000));
    expect(FakeWS.instances).toHaveLength(n);
    expect(result.current.error).toBeNull();
  });

  it('avisa quando a leitura falha', () => {
    const warn = vi.spyOn(toast, 'warning');
    renderHook(() => useNfcBridge());
    act(() => {
      last().open();
      last().send({ event: 'read_error' });
    });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/Aproxime de novo/), { id: 'nfc-read-error' });
  });

  it('fecha o socket ao sair da página', () => {
    const { unmount } = renderHook(() => useNfcBridge());
    const ws = last();
    unmount();
    expect(ws.closed).toBe(true);
    act(() => vi.advanceTimersByTime(60_000));
    expect(FakeWS.instances).toHaveLength(1);
  });
});
