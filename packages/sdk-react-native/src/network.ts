import EventEmitter from 'eventemitter3';
import TcpSocket from 'react-native-tcp-socket';
import { Buffer } from 'buffer';
import type { SocketFactory, TransportTarget } from '@beignet/sdk/portable';

type WriteCallback = (error?: Error) => void;
type NativeSocket = ReturnType<typeof TcpSocket.createConnection>;

export function assertEndpoint({ host, port, tls }: TransportTarget, direct: boolean) {
  if (typeof host !== 'string' || !/^[a-zA-Z0-9.:-]+$/.test(host) ||
      !Number.isInteger(port) || port < 1 || port > 65535 || typeof tls !== 'boolean') {
    throw new Error('Invalid wallet connection endpoint.');
  }
  if (direct && /(?:^|\.)onion\.*$/i.test(host)) {
    throw new Error('An onion endpoint needs a Tor-capable socketFactory.');
  }
}

class NativeWalletSocket extends EventEmitter {
  private readonly socket: NativeSocket;
  private queuedBytes = 0;
  private connected = false;
  readonly remoteAddress: string;
  readonly remotePort: number;
  destroyed = false;

  constructor(target: TransportTarget) {
    super();
    assertEndpoint(target, true);
    const { host, port, tls } = target;
    this.remoteAddress = host;
    this.remotePort = port;
    const options = { host, port, connectTimeout: 20000, tlsCheckValidity: true };
    this.socket = tls
      ? TcpSocket.connectTLS(options)
      : TcpSocket.createConnection(options, () => {});
    this.socket.on(tls ? 'secureConnect' : 'connect', () => {
      if (this.connected || this.destroyed) return;
      this.connected = true;
      this.emit('connect');
      if (tls) this.emit('secureConnect');
    });
    this.socket.on('data', data =>
      this.emit('data', typeof data === 'string' ? data : Buffer.from(data)));
    this.socket.on('error', error =>
      this.emit('error', error instanceof Error ? error : new Error(String(error))));
    this.socket.once('close', hadError => {
      this.destroyed = true;
      this.queuedBytes = 0;
      this.emit('close', hadError);
    });
    this.socket.on('timeout', () => this.emit('timeout'));
    this.socket.on('end', () => this.emit('end'));
    this.socket.on('drain', () => this.emit('drain'));
  }

  get writableLength() { return this.queuedBytes; }
  get connecting() { return !this.connected && !this.destroyed; }
  get readyState() {
    return this.destroyed ? 'closed' : this.connected ? 'open' : 'opening';
  }

  write(value: Uint8Array | string, encodingOrCallback?: 'utf8' | 'ascii' | 'binary' | 'hex' | 'base64' | WriteCallback, callback?: WriteCallback) {
    if (this.destroyed) throw new Error('Wallet connection is closed.');
    const cb = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
    const encoding = typeof encodingOrCallback === 'string' ? encodingOrCallback : 'utf8';
    const bytes = typeof value === 'string' ? Buffer.from(value, encoding) : Buffer.from(value);
    this.queuedBytes += bytes.length;
    try {
      return this.socket.write(bytes, undefined, error => {
        this.queuedBytes = Math.max(0, this.queuedBytes - bytes.length);
        cb?.(error);
      });
    } catch (error) {
      this.queuedBytes = Math.max(0, this.queuedBytes - bytes.length);
      throw error;
    }
  }

  setTimeout(ms: number, callback?: () => void) {
    if (callback) this.once('timeout', callback);
    this.socket.setTimeout(ms);
    return this;
  }
  setKeepAlive(enable = true, initialDelay = 0) {
    this.socket.setKeepAlive(enable, initialDelay);
    return this;
  }
  setNoDelay(enable = true) {
    this.socket.setNoDelay(enable);
    return this;
  }
  setEncoding(encoding: string) {
    this.socket.setEncoding(encoding as Parameters<NativeSocket['setEncoding']>[0]);
    return this;
  }
  pause() { this.socket.pause(); return this; }
  resume() { this.socket.resume(); return this; }
  end(data?: Uint8Array | string) {
    if (data) this.write(data);
    this.socket.end();
    return this;
  }
  destroy(error?: Error) {
    if (!this.destroyed) {
      this.destroyed = true;
      this.socket.destroy();
      if (error) this.emit('error', error);
    }
    return this;
  }
  ref() { return this; }
  unref() { return this; }
}

export const nativeSocketFactory: SocketFactory = target => new NativeWalletSocket(target);
