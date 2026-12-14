import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { getMemorySessionToken } from './api';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

export type YjsSyncStatus = 'connecting' | 'synced' | 'reconnecting' | 'error';

export interface YjsProviderUser {
  id: string;
  displayName: string;
  avatarColor: string;
}

export interface RyuYjsProviderOptions {
  projectId: string;
  branchId: string;
  fileId: string;
  doc: Y.Doc;
  user: YjsProviderUser;
  canEdit: boolean;
  onStatusChange?: (status: YjsSyncStatus) => void;
  onSynced?: () => void;
}

export class RyuYjsProvider {
  public readonly doc: Y.Doc;
  public readonly awareness: awarenessProtocol.Awareness;
  private readonly projectId: string;
  private readonly branchId: string;
  private readonly fileId: string;
  private readonly canEdit: boolean;
  private readonly onStatusChange?: (status: YjsSyncStatus) => void;
  private readonly onSynced?: () => void;

  private ws: WebSocket | null = null;
  private destroyed = false;
  private syncedOnce = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;

  constructor(options: RyuYjsProviderOptions) {
    this.doc = options.doc;
    this.projectId = options.projectId;
    this.branchId = options.branchId;
    this.fileId = options.fileId;
    this.canEdit = options.canEdit;
    this.onStatusChange = options.onStatusChange;
    this.onSynced = options.onSynced;

    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalStateField('user', {
      id: options.user.id,
      name: options.user.displayName,
      color: options.user.avatarColor,
      colorLight: `${options.user.avatarColor}33`,
      fileId: options.fileId,
    });

    this.doc.on('update', this.handleDocUpdate);
    this.awareness.on('update', this.handleAwarenessUpdate);
    this.connect();
  }

  private handleDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this || !this.canEdit) return;
    if (this.ws?.readyState !== WebSocket.OPEN) return;

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    this.ws.send(encoding.toUint8Array(encoder));
  };

  private handleAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ) => {
    if (origin === this) return;
    if (this.ws?.readyState !== WebSocket.OPEN) return;

    const changed = added.concat(updated, removed);
    if (changed.length === 0) return;

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed)
    );
    this.ws.send(encoding.toUint8Array(encoder));
  };

  private connect() {
    if (this.destroyed) return;
    this.onStatusChange?.(this.reconnectAttempt === 0 ? 'connecting' : 'reconnecting');

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const token = getMemorySessionToken();
    const params = new URLSearchParams({
      projectId: this.projectId,
      branchId: this.branchId,
      fileId: this.fileId,
    });
    if (token) params.set('token', token);

    const ws = new WebSocket(`${proto}//${window.location.host}/ws/yjs?${params.toString()}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      if (this.destroyed) return;
      this.reconnectAttempt = 0;

      // Initiate bidirectional Yjs sync
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeSyncStep1(encoder, this.doc);
      ws.send(encoding.toUint8Array(encoder));

      // Broadcast local awareness
      if (this.awareness.getLocalState() !== null) {
        const awEncoder = encoding.createEncoder();
        encoding.writeVarUint(awEncoder, MESSAGE_AWARENESS);
        encoding.writeVarUint8Array(
          awEncoder,
          awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID])
        );
        ws.send(encoding.toUint8Array(awEncoder));
      }
    };

    ws.onmessage = (event) => {
      if (this.destroyed) return;
      if (!(event.data instanceof ArrayBuffer)) return;

      const data = new Uint8Array(event.data);
      if (data.byteLength === 0) return;

      const decoder = decoding.createDecoder(data);
      const messageType = decoding.readVarUint(decoder);

      if (messageType === MESSAGE_SYNC) {
        const replyEncoder = encoding.createEncoder();
        encoding.writeVarUint(replyEncoder, MESSAGE_SYNC);
        const syncType = syncProtocol.readSyncMessage(decoder, replyEncoder, this.doc, this);

        if (encoding.length(replyEncoder) > 1 && ws.readyState === WebSocket.OPEN) {
          ws.send(encoding.toUint8Array(replyEncoder));
        }

        if (syncType === syncProtocol.messageYjsSyncStep2) {
          if (!this.syncedOnce) {
            this.syncedOnce = true;
            this.onSynced?.();
          }
          this.onStatusChange?.('synced');
        }
      } else if (messageType === MESSAGE_AWARENESS) {
        const awUpdate = decoding.readVarUint8Array(decoder);
        awarenessProtocol.applyAwarenessUpdate(this.awareness, awUpdate, this);
      }
    };

    ws.onerror = () => {
      if (!this.destroyed) {
        this.onStatusChange?.('error');
      }
    };

    ws.onclose = () => {
      if (this.destroyed) return;
      this.onStatusChange?.('reconnecting');
      const delay = Math.min(8000, 600 * Math.pow(2, this.reconnectAttempt));
      this.reconnectAttempt += 1;
      this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
    };
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.doc.off('update', this.handleDocUpdate);
    this.awareness.off('update', this.handleAwarenessUpdate);
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'client-destroy');
    this.awareness.destroy();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
