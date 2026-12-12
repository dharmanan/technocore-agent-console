export type Session = {
  wallet: string;
  status: string;
  signatureReleased: boolean;
  result?: { channel: string; reply: string; settlement: unknown; settleTx: string | null; voucherVerified: false };
  error?: string;
  evidenceRequest: { requestId: string; evidence: unknown } | null;
  bridge: {
    getRequest(): unknown;
    submitSignature(requestId: string, signature: string): Promise<void>;
  };
};
export function createSession(address: string): {
  session: Session;
  credentials: Readonly<{ id: string; token: string }>;
};
export function createWalletChallenge(address: string): { id: string; wallet: string; message: string; expiresAt: number };
export function createSessionWithProof(id: string, signature: string): Promise<{ session: Session; credentials: Readonly<{ id: string; token: string }> }>;
export function requireSession(id: string, token: string): Session;
export function discardUnsignedSession(id: string, token: string): void;
export function startSession(session: Session, input: { plan: Record<string, unknown>; prompt: string; duration: number; multiplier: string }): void;
export function acknowledgeEvidence(session: Session, requestId: string): void;
export function rejectEvidence(session: Session, requestId: string): void;
