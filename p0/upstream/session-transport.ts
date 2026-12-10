import { WebSocketTransport, type RpcTransport } from "capnweb";

/** Revalidate every incoming call and outgoing result, including old exported capabilities. */
export class SessionTransport implements RpcTransport {
  #inner: WebSocketTransport;
  #writes: Promise<void> = Promise.resolve();
  constructor(socket: WebSocket, private readonly check: () => Promise<void>) {
    this.#inner = new WebSocketTransport(socket);
  }
  async receive(): Promise<string> {
    const message = await this.#inner.receive();
    await this.check();
    return message;
  }
  send(message: string): Promise<void> {
    // Preserve Cap'n Web message order despite asynchronous authorization checks.
    this.#writes = this.#writes.then(async () => {
      await this.check();
      this.#inner.send(message);
    });
    return this.#writes;
  }
  abort(reason: unknown): void { this.#inner.abort(reason); }
}
