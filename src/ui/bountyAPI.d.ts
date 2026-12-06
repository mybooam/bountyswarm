import type { BountyAPI } from '../../electron/preload';

declare global {
  interface Window {
    bountyAPI: BountyAPI;
  }
}

export {};
