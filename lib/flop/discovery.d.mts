export interface MinerAdvertisement {
  account: string;
  endpoint: string;
  enclaveKey: string;
  identityHash: string;
  issuedAt: number;
  verification: "advertisement_verified";
  paymentReady: false;
}

export interface DiscoveryResult {
  status: "available" | "unavailable";
  sourcesComplete: boolean;
  successfulSources: number;
  failedSources: number;
  totalSources: number;
  scope: "advertisements_only";
  paymentReady: false;
  verifiedAdvertisements: number;
  uniqueMiners: number;
  miners: MinerAdvertisement[];
  sources: {
    url: string;
    success: boolean;
    status: "available" | "stale" | "unavailable";
    rows: number | null;
    retainedRows: number;
    checkedAt: string | null;
    failures: number | null;
    retryInSeconds: number | null;
    error: string | null;
  }[];
  outcomes: Record<string, number>;
  checkedAt: string;
}

export function discoverMiners(): Promise<DiscoveryResult>;
