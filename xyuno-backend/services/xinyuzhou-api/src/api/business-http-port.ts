import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

/** Temporary transport bridge. This is not the new business-layer interface. */
export interface BusinessHttpPort {
  health(): Promise<boolean>;
  route(request: IncomingMessage, url: URL, body: unknown, response: ServerResponse): Promise<unknown>;
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): unknown;
  upgradeSocial(request: IncomingMessage, socket: Duplex, head: Buffer): unknown;
}
export interface HttpFailure {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}
export type IdentifyHttpFailure = (error: unknown) => HttpFailure | undefined;
