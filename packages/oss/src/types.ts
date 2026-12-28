/** Metadata observed from S3; ETag is not a content digest. */
export type ObjectHead = { size: number; contentType: string; etag?: string };

/** Public failures are classified and never contain transport credentials. */
export class ObjectStoreError extends Error {
  constructor(readonly code: 'invalid' | 'missing' | 'denied' | 'unavailable', message: string) {
    super(message);
    this.name = 'ObjectStoreError';
  }
}

/** Storage configuration stays exclusively on the server. */
export type S3Config = {
  endpoint: URL; region: string; bucket: string;
  accessKey: string; secretKey: string; forcePathStyle: boolean;
};

/** Byte storage only; callers own authorization and business lifecycle. */
export interface ObjectStore {
  put(key: string, body: Uint8Array | ReadableStream<Uint8Array>, options: {
    size: number; contentType: string; signal?: AbortSignal;
  }): Promise<ObjectHead>;
  read(key: string, signal?: AbortSignal): Promise<{
    body: ReadableStream<Uint8Array>; metadata: ObjectHead;
    /** Stream errors can precede completion of asynchronous transport cancellation. */
    released?: Promise<void>;
  }>;
  head(key: string, signal?: AbortSignal): Promise<ObjectHead | null>;
  /** 按前缀逐页读取对象键。调用方提供授权范围，不能传入空前缀。 */
  list(prefix: string, signal?: AbortSignal): AsyncIterable<string>;
  delete(key: string, signal?: AbortSignal): Promise<void>;
  close(): void;
}
