interface Env {
  INGEST_SECRET: string;
  GITHUB_DISPATCH_TOKEN: string;
}

interface SubtleCrypto {
  timingSafeEqual(
    a: ArrayBuffer | ArrayBufferView,
    b: ArrayBuffer | ArrayBufferView,
  ): boolean;
}
