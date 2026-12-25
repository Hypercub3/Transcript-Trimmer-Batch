import type { BatchElectronApi } from '../main/preload';

declare global {
  interface Window {
    batchApi: BatchElectronApi;
  }
}

export {};
