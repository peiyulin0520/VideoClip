import 'fake-indexeddb/auto';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => cleanup());

// jsdom 的 Blob 沒有 arrayBuffer()／stream()：用 FileReader 補（只在測試環境）
if (!Blob.prototype.arrayBuffer)
  Blob.prototype.arrayBuffer = function (this: Blob) {
    return new Promise<ArrayBuffer>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result as ArrayBuffer);
      r.onerror = () => rej(r.error);
      r.readAsArrayBuffer(this);
    });
  };
if (!Blob.prototype.stream)
  Blob.prototype.stream = function (this: Blob) {
    let o = 0;
    return new ReadableStream({
      pull: async (c) => {
        if (o >= this.size) return c.close();
        c.enqueue(new Uint8Array(await this.slice(o, o + 65536).arrayBuffer()));
        o += 65536;
      },
    }) as ReadableStream<Uint8Array<ArrayBuffer>>;
  };
