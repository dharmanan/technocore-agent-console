"use client";

import {
  DEFAULT_FEE_LIMIT_RAW,
  MAX_APPROVABLE_FEE_LIMIT_RAW,
} from "../../lib/flop/inference/fee-multiplier-guard";

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { encodeAddress } from "@polkadot/util-crypto";
import "./flop.css";
import NetworkFees from "./NetworkFees";
import Wallet from "./Wallet";
import { loadWallet } from "../../lib/flop/wallet/storage";
import { evaluateOfferExpiry } from "../../lib/flop/offer-expiry";
import { runBrowserInferenceSession } from "../../lib/flop/inference/browser-session";
import { hashInferencePrompt } from "../../lib/flop/inference/request-guard";
import { sessionOfferMessage } from "../../lib/flop/inference/browser-sdk-crypto";
import { offerFromRow } from "../../node_modules/@flop-labs/sdk/dist/compute-channel/offer-row.js";
import { hexToU8a, u8aToHex } from "@polkadot/util";
import { withBrowserChain, quoteChannelRecovery, verifyChannelVoucher } from "../../lib/flop/inference/browser-chain";
import {
  inspectRecoveryHistory,
  readRecovery,
  saveRecovery,
  reconcileSavedRecovery
} from "../../lib/flop/inference/recovery-storage";

type Data = Record<string, unknown>;

type Offer = {
  nonce: string;
  listingCost?: {
    openingFeeRaw: string;
    openingFeeFlop: string;
    requiredSpendableRaw: string;
    requiredSpendableFlop: string;
    estimatedAt: string;
    finalizedBlock: string;
    status: string;
    paymentReady: false;
  } | null;
  maxDurationBlocks: string;
  offerSource?: string;
  signedOfferRow?: {
    minerSignature: string;
    offer: {
      miner: string;
      modelHash: string;
      precision: number;
      enclaveKey: string;
      minEscrow: string;
      maxTurns: number;
      maxDuration: string;
      reattestEvery: number;
      capacityHint: number;
      expiry: string;
      nonce: string;
      feeProfile: number;
      forward: boolean;
    };
  };
  model: string | null;
  minEscrowFlop: string;
  minEscrowRaw: string;
  modelHash: string;
  precision: number;
  expiryBlock: string;
  retainedOffer?: boolean;
  observedAt?: string;
  pricing: {
    flopPerGn: string;
    gnPerPromptToken: string;
    gnPerCompletionToken: string;
    expiresAt: string;
  } | null;
  reliability: {
    settled: number;
    timeout: number;
    voided: number;
    expired: number;
  } | null;
};

type LivePrice = NonNullable<Offer["pricing"]> & {
  account: string;
  modelHash: string;
  precision: number;
  model: string;
  effectiveAt: string;
};

type Miner = {
  account: string;
  endpoint: string;
  enclaveKey: string;
  identityHash: string;
  models: string[];
  issuedAt: number;
  verifiedOfferCount: number | null;
  offers: Offer[];
};

type InferenceQuote = {
  ok: boolean;
  status: string;
  model?: string;
  balanceRaw?: string;
  escrowRaw?: string;
  feeCapRaw?: string;
  maximumSpendRaw?: string;
  spendableRaw?: string;
  normalTotalRaw?: string;
  openingFeeRaw?: string;
  missingNormalBalanceRaw?: string;
  normalAffordable?: boolean;
  capacityStatus?: "available" | "unavailable" | "unverified";
  economicStatus?: string;
  pricing?: { flopPerGn: string; expiresAt: string } | null;
  operatorPricing?: { operatorMinimumRaw?: string | null };
  durationSeconds?: number;
  checkedAt?: string;
  plan?: Record<string, unknown>;
  fees?: {
    open: string;
  };
};

function quoteFlop(raw?: string, exact = false): string {
  if (!raw || !/^-?[0-9]+$/.test(raw)) return "—";

  const value = BigInt(raw);
  const negative = value < 0n;
  const amount = negative ? -value : value;
  const unit = 10n ** 18n;
  if (!exact) {
    const step = 10n ** 14n;
    const rounded = (amount + step / 2n) / step;

    if (amount > 0n && rounded === 0n) {
      return negative
        ? "> -0.0001 FLOP"
        : "< 0.0001 FLOP";
    }

    const whole = rounded / 10000n;
    const fraction = (rounded % 10000n)
      .toString().padStart(4, "0");

    return (negative ? "-" : "") +
      whole.toString() + "." + fraction + " FLOP";
  }

  const whole = amount / unit;
  const fraction = (amount % unit)
    .toString().padStart(18, "0").replace(/0+$/, "");

  return (negative ? "-" : "") + whole.toString() +
    (fraction ? "." + fraction : "") + " FLOP";
}

type SelectedMiner = {
  miner: Miner;
  offer: Offer;
};

const translations = {
  en: {
    subtitle: "FLOP Testnet Agent Console",
    back: "Technocore Console",
    refresh: "Refresh",
    refreshing: "Refreshing...",
    network: "Network Status",
    faucet: "Faucet",
    inventory: "Miner Marketplace",
    miners: "Signed miner accounts",
    matched: "Miners with offers",
    offers: "Verified offers",
    indexed: "Indexed offers",
    endpoint: "Miner / Endpoint",
    model: "Model",
    escrow: "Min. escrow",
    price: "FLOP / GN",
    settled: "Settled",
    timeout: "Timeout",
    verification: "Verification",
    signed: "Signed offer",
    ad: "Signed endpoint",
    search: "Search miner, endpoint or model",
    onlyOffers: "With signed offers",
    all: "All miners",
    partial: "Partial inventory. Prices and settlement counts are reported by external sources.",
    locked: "Payments disabled. On-chain verification pending.",
    fees: "Network Fees",
    wallet: "Wallet",
    inference: "Inference",
    activity: "Activity & Vouchers",
    pending: "Not enabled",
    empty: "No matching records",
    loading: "Loading...",
    unavailable: "Unavailable",
    expired: "Expired",
    source: "Offer source",
    catalog: "Model catalog",
    updated: "Last checked",
  },
  tr: {
    subtitle: "FLOP Testnet Agent Konsolu",
    back: "Technocore Konsolu",
    refresh: "Yenile",
    refreshing: "Yenileniyor...",
    network: "Ağ Durumu",
    faucet: "Faucet",
    inventory: "Miner Pazarı",
    miners: "İmzalı miner hesapları",
    matched: "Teklifi bulunan miner",
    offers: "Doğrulanmış teklif",
    indexed: "Indexerdeki teklifler",
    endpoint: "Miner / Endpoint",
    model: "Model",
    escrow: "Min. teminat",
    price: "FLOP / GN",
    settled: "Settlement",
    timeout: "Timeout",
    verification: "Doğrulama",
    signed: "İmzalı teklif",
    ad: "İmzalı endpoint",
    search: "Miner, endpoint veya model ara",
    onlyOffers: "İmzalı teklifi bulunanlar",
    all: "Tüm minerlar",
    partial: "Kısmi envanter. Fiyat ve settlement sayaçları harici kaynaklardan alınmaktadır.",
    locked: "Ödemeler kapalı. Zincir doğrulaması bekleniyor.",
    fees: "Ağ Ücretleri",
    wallet: "Cüzdan",
    inference: "Inference",
    activity: "İşlemler ve Voucher",
    pending: "Henüz etkin değil",
    empty: "Eşleşen kayıt bulunamadı",
    loading: "Yükleniyor...",
    unavailable: "Erişilemiyor",
    expired: "Süresi dolmuş",
    source: "Teklif kaynağı",
    catalog: "Model kataloğu",
    updated: "Son kontrol",
  },
};

function ss58Address(account: string): string {
  try {
    return encodeAddress(account, 42);
  } catch {
    return account;
  }
}

function display(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return "—";
  return String(value);
}

const factLabels: Record<string, [string, string]> = {
  status: ["Status", "Durum"],
  genesisVerified: ["Genesis verified", "Genesis doğrulandı"],
  genesisHash: ["Genesis hash", "Genesis hash"],
  verifiedAt: ["Last verified", "Son doğrulama"],
  retryInSeconds: ["Retry after", "Yeniden deneme"],
  nextCheckAt: ["Next check", "Sonraki kontrol"],
  consecutiveFailures: ["Consecutive failures", "Ardışık hatalar"],
  paymentReady: ["Payment ready", "Ödemeye hazır"],
  error: ["Error", "Hata"],
  starterFlop: ["Starter grant", "Başlangıç hibesi"],
  refillFlop: ["Refill grant", "Yenileme hibesi"],
  minimumSpendFlop: ["Minimum spend", "Minimum harcama"],
  rolling24HourCapFlop: ["24h grant cap", "24 saatlik hibe limiti"],
  network: ["Network", "Ağ"],
  rpc: ["RPC endpoint", "RPC adresi"],
  finalizedBlock: ["Finalized block", "Kesinleşmiş blok"],
  finalizedHash: ["Finalized hash", "Blok hash"],
  latencyMs: ["Latency", "Gecikme"],
  checkedAt: ["Last checked", "Son kontrol"],
  funded: ["Funded", "Fon durumu"],
  signingHeld: ["Signing paused", "İmzalama duraklatıldı"],
  indexerReady: ["Indexer ready", "Indexer hazır"],
  stale: ["Stale data", "Eski veri"],
  starter: ["Starter grant", "Başlangıç hibesi"],
  refill: ["Refill grant", "Yenileme hibesi"],
  minSpend: ["Minimum spend", "Minimum harcama"],
  cap: ["Wallet cap", "Cüzdan limiti"],
  cooldownSeconds: ["Cooldown", "Bekleme süresi"],
  pendingGrants: ["Pending grants", "Bekleyen hibeler"],
  asOf: ["Data timestamp", "Veri zamanı"],
};

function formatFact(
  key: string,
  value: unknown,
  lang: "en" | "tr"
): string {
  if (value === null || value === undefined) return "—";

  if (typeof value === "boolean") {
    return value
      ? (lang === "tr" ? "Evet" : "Yes")
      : (lang === "tr" ? "Hayır" : "No");
  }

  if (key === "retryInSeconds") {
    return String(value) + (lang === "tr" ? " saniye" : " sec");
  }

  if (["starterFlop", "refillFlop",
       "minimumSpendFlop", "rolling24HourCapFlop"].includes(key)) {
    return String(value) + " FLOP";
  }

  if (key === "latencyMs") return String(value) + " ms";

  if (/cooldown/i.test(key) &&
      Number.isFinite(Number(value))) {
    const seconds = Number(value);

    if (seconds >= 3600) {
      return (seconds / 3600).toFixed(1).replace(/\\.0$/, "") +
        (lang === "tr" ? " saat" : " hours");
    }

    return seconds + (lang === "tr" ? " saniye" : " sec");
  }

  if (["checkedAt", "asOf", "verifiedAt", "nextCheckAt"].includes(key)) {
    const date = new Date(String(value));

    if (!Number.isNaN(date.getTime())) {
      return date.toLocaleTimeString(
        lang === "tr" ? "tr-TR" : "en-GB"
      );
    }
  }

  const statuses: Record<string, [string, string]> = {
    online: ["Online", "Çevrimiçi"],
    available: ["Available", "Erişilebilir"],
    unavailable: ["Unavailable", "Erişilemiyor"],
    rate_limited: ["Rate limited", "İstek sınırı"],
  };

  const status = statuses[String(value)];

  if (status) return status[lang === "tr" ? 1 : 0];

  return display(value);
}

async function read(path: string): Promise<Data> {
  const response = await fetch(path, {
    cache: "no-store",
    signal: AbortSignal.timeout(65000),
  });

  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.json();
}



let inventoryRequest: Promise<Data> | null = null;

function readInventoryShared(
  activeSearch = false
): Promise<Data> {
  if (!inventoryRequest) {
    inventoryRequest = read(
      activeSearch
        ? "/api/flop/inventory?search=active"
        : "/api/flop/inventory"
    )
      .finally(() => {
        inventoryRequest = null;
      });
  }

  return inventoryRequest;
}


let networkRequest: Promise<Data> | null = null;

function readNetworkShared(): Promise<Data> {
  if (!networkRequest) {
    networkRequest = read("/api/flop/status")
      .finally(() => {
        networkRequest = null;
      });
  }

  return networkRequest;
}

function preserveNetwork(previous: Data | null): Data {
  return {
    ...(previous ?? {}),
    status: "unavailable",
    stale: true,
    genesisVerified: false,
    paymentReady: false,
    error: "RPC status API unavailable",
  };
}

function preserveInventory(previous: Data | null): Data {
  const successfulAt = Date.parse(
    String(previous?.lastSuccessfulAt ?? "")
  );

  const age = Date.now() - successfulAt;

  const retained =
    Array.isArray(previous?.miners) &&
    Number.isFinite(successfulAt) &&
    age >= 0 &&
    age <= 600000;

  return {
    ...(retained ? previous : {}),
    status: "unavailable",
    inventoryStatus: retained ? "stale" : "degraded",
    retainedSnapshot: retained,
    stale: true,
    paymentReady: false,
    latestAttemptAt: new Date().toISOString(),
    latestOfferSourceStatus: "unavailable",
    degradationReason: "inventory_api_unavailable",
  };
}

export default function FlopPage() {
  const [lang, setLang] = useState<"en" | "tr">("en");
  const [network, setNetwork] = useState<Data | null>(null);
  const [faucet, setFaucet] = useState<Data | null>(null);
  const [inventory, setInventory] = useState<Data | null>(null);
  const [busy, setBusy] = useState(true);
  const [search, setSearch] = useState("");
  const [selectedMiner, setSelectedMiner] =
    useState<SelectedMiner | null>(null);
  const [quote, setQuote] =
    useState<InferenceQuote | null>(null);
  const [operatorMinimums, setOperatorMinimums] = useState<{
    account: string;
    endpoint: string;
    modelHash: string;
    minimumRaw: string;
    ready: boolean;
    workerReady?: boolean | null;
    capacityFits?: boolean | null;
    offerAvailable?: boolean | null;
    freeSlots?: number | null;
    totalSlots?: number | null;
    checkedAt: string;
  }[]>([]);

  const [feeLimit, setFeeLimit] = useState<50 | 60>(50);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [sessionPassword, setSessionPassword] = useState("");
  const [sessionBusy, setSessionBusy] = useState(false);
  const [sessionReply, setSessionReply] = useState("");
  const [sessionError, setSessionError] = useState("");
  const [recoveryPassword, setRecoveryPassword] = useState("");
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryHistory, setRecoveryHistory] = useState<Awaited<ReturnType<typeof inspectRecoveryHistory>>>([]);
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const [voucherBlock, setVoucherBlock] = useState("");

  const [recoverySubmissions, setRecoverySubmissions] =
    useState<Record<string, Awaited<
      ReturnType<typeof reconcileSavedRecovery>
    >>>({});

  async function reconcileChannel(channelId: string) {
    if (!recoveryPassword || recoveryBusy) return;

    setRecoveryBusy(true);
    setRecoveryMessage("");

    try {
      const wallet = loadWallet();

      if (!wallet) throw Error("WALLET_REQUIRED");

      const results = await withBrowserChain(api =>
        reconcileSavedRecovery(
          api,
          wallet.address,
          channelId,
          recoveryPassword
        )
      );

      setRecoverySubmissions(previous => ({
        ...previous,
        [channelId]: results
      }));

      const verified = results.filter(
        item => item.chainVerified
      ).length;

      setRecoveryMessage(
        lang === "tr"
          ? `${verified}/${results.length} recovery işlemi zincirde doğrulandı.`
          : `${verified}/${results.length} recovery transactions verified on-chain.`
      );
    } catch {
      setRecoveryMessage(
        lang === "tr"
          ? "Recovery kayıtları doğrulanamadı."
          : "Recovery records could not be verified."
      );
    } finally {
      setRecoveryPassword("");
      setRecoveryBusy(false);
    }
  }

  async function refreshRecoveryHistory() {
    setRecoveryBusy(true);
    setRecoveryMessage("");
    try {
      const wallet = loadWallet();
      if (!wallet) throw Error("WALLET_REQUIRED");
      const records = await withBrowserChain(api => inspectRecoveryHistory(api, wallet.address, recoveryPassword));
      setRecoveryHistory(records);
      if (!records.length) setRecoveryMessage(lang === "tr" ? "Kayıtlı kanal yok." : "No saved channels.");
    } catch {
      setRecoveryHistory([]);
      setRecoveryMessage(lang === "tr" ? "Kayıtlar veya kesinleşmiş zincir durumu doğrulanamadı." : "Saved records or finalized chain state could not be verified.");
    } finally {
      setRecoveryPassword("");
      setRecoveryBusy(false);
    }
  }

  async function showRecoveryQuote(channelId: string, action: "timeout" | "finalize") {
    setRecoveryBusy(true);
    try {
      const wallet = loadWallet();
      if (!wallet) throw Error("WALLET_REQUIRED");
      const result = await withBrowserChain(api => quoteChannelRecovery(api, wallet.address, channelId, action));
      setRecoveryMessage(`${action}: ${quoteFlop(result.feeRaw, true)}`);
    } catch {
      setRecoveryMessage(lang === "tr" ? "İşlem henüz uygun değil veya ücret doğrulanamadı." : "The operation is not yet eligible or its fee could not be verified.");
    } finally { setRecoveryBusy(false); }
  }

  async function checkVoucher(channelId: string, txHash: string) {
    setRecoveryBusy(true);
    try {
      const wallet = loadWallet();
      if (!wallet || !/^[1-9][0-9]{0,14}$/.test(voucherBlock)) throw Error("INVALID_VOUCHER_QUERY");
      const proof = await withBrowserChain(api => verifyChannelVoucher(api, wallet.address, channelId, txHash, Number(voucherBlock)));
      if (!proof.verified) throw Error("VOUCHER_UNVERIFIED");
      const previous = await readRecovery(wallet.address, channelId, "voucher", recoveryPassword);
      if (previous === null) await saveRecovery(wallet.address, channelId, "voucher", recoveryPassword, proof);
      else if (JSON.stringify(previous) !== JSON.stringify(proof)) throw Error("VOUCHER_PROOF_MISMATCH");
      setRecoveryHistory(items => items.map(item => item.channelId === channelId ? { ...item, voucherVerified: true } : item));
      setRecoveryMessage(lang === "tr" ? "Voucher kesinleşmiş olaylarla doğrulandı." : "Voucher verified against finalized events.");
    } catch {
      setRecoveryMessage(lang === "tr" ? "Voucher doğrulanamadı." : "Voucher could not be verified.");
    } finally { setRecoveryPassword(""); setRecoveryBusy(false); }
  }

  const inferenceAcceptanceEnabled = process.env.NODE_ENV === "test" ||
    process.env.NEXT_PUBLIC_FLOP_TESTNET_ACCEPTANCE === "1";

  function quoteIssue(): string | null {
    if (!quote?.ok || !quote.plan) return "quote_missing";
    const now = Date.now();
    if (!(Date.parse(quote.checkedAt ?? "") + 60000 > now)) return "quote_expired";
    if (quote.capacityStatus !== "available") return "capacity_unavailable";
    if (quote.economicStatus !== "operator-checked") return "operator_unverified";
    if (!quote.pricing || !(Date.parse(quote.pricing.expiresAt) > now)) return "pricing_expired";
    const values = [quote.escrowRaw, quote.feeCapRaw, quote.spendableRaw, quote.operatorPricing?.operatorMinimumRaw];
    if (!values.every(v => typeof v === "string" && /^[0-9]{1,39}$/.test(v))) return "quote_incomplete";
    if (BigInt(values[0]!) < BigInt(values[3]!)) return "operator_minimum";
    if (quote.normalAffordable !== true || BigInt(values[0]!) + BigInt(values[1]!) > BigInt(values[2]!)) return "insufficient_balance";
    return null;
  }

  function quoteMessage() {
    const messages: Record<string, [string,string]> = {
      quote_missing: ["Teklif bekleniyor.", "Waiting for quote."],
      quote_expired: ["Teklifin süresi doldu. Yeniden hesaplayın.", "Quote expired. Recalculate."],
      capacity_unavailable: ["Miner kapasitesi uygun değil.", "Miner capacity unavailable."],
      operator_unverified: ["Operatör ödeme koşulları doğrulanamadı.", "Operator payment conditions unverified."],
      pricing_expired: ["Model fiyatı güncellenmeli. Yeniden hesaplayın.", "Model price expired. Recalculate."],
      quote_incomplete: ["Teklif verileri eksik.", "Quote incomplete."],
      operator_minimum: ["Teminat operatör minimumunun altında.", "Escrow below operator minimum."],
      insufficient_balance: ["Azami açılış maliyeti için bakiye yetersiz.", "Insufficient balance for maximum opening cost."]
    };
    const issue = quoteIssue();
    return issue ? messages[issue][lang === "tr" ? 0 : 1] :
      (lang === "tr" ? "Teklif onaya uygun." : "Quote eligible for approval.");
  }

  async function runSelectedInference(_offer: Offer) {
    if (!inferenceAcceptanceEnabled || sessionBusy || quoteIssue() || !selectedMiner || !quote?.ok || !quote.plan || !quote.pricing) return;
    setSessionBusy(true);
    setSessionError("");
    setSessionReply("");
    try {
      const wallet = loadWallet();
      if (!wallet) throw Error("WALLET_REQUIRED");
      const plan = quote.plan;
      const identity = plan.modelIdentity as Record<string, string>;
      const signed = offerFromRow(plan.signedOffer as Parameters<typeof offerFromRow>[0]);
      if (signed.offer.forward === null) signed.offer.forward = undefined;
      const now = Date.now();
      const priceExpiry = Date.parse(quote.pricing.expiresAt);
      const quoteExpiry = Date.parse(quote.checkedAt ?? "") + 60000;
      const expiresAt = Math.min(priceExpiry, quoteExpiry, now + 60000);
      const price = quote.pricing.flopPerGn;
      if (!/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(price) || !Number.isSafeInteger(expiresAt) || expiresAt <= now) throw Error("QUOTE_EXPIRED");
      const [whole, fraction = ""] = price.split(".");
      const priceRaw = (BigInt(whole) * 10n ** 18n + BigInt(fraction.padEnd(18, "0"))).toString();
      const genesisHash = "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";
      const message = sessionOfferMessage(hexToU8a(genesisHash), signed.offer);
      const offerHash = u8aToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(message))));
      const approval = {
        approvalId: u8aToHex(crypto.getRandomValues(new Uint8Array(32))), genesisHash,
        wallet: wallet.address, miner: String(plan.miner), modelHash: String(plan.modelHash),
        precision: Number(plan.precision), measuredRoot: identity.measuredRoot,
        decodePolicyHash: identity.decodePolicyHash, enclaveKey: String(plan.enclaveKey),
        identityHash: String(plan.identityHash), escrowRaw: String(plan.escrowRaw),
        approvedMaxRaw: String(BigInt(String(plan.escrowRaw)) + BigInt(String(plan.feeCapRaw))),
        approvedMultiplierRaw: String(BigInt(feeLimit) * 10n ** 18n),
        endpoint: new URL(String(plan.endpoint)).href, model: String(plan.model),
        registryModel: identity.registryModel, registryVersion: identity.registryVersion,
        promptHash: await hashInferencePrompt(prompt), maxTokens: 64,
        maxDurationSeconds: Number(quote.durationSeconds), maxDurationBlocksRaw: String(plan.durationBlocks),
        pricePerGnRaw: priceRaw, offerNonceRaw: String(plan.nonce), offerMessageHash: offerHash,
        offerExpiryBlockRaw: String(plan.expiry), pricingExpiresAtMs: expiresAt,
        approvedAtMs: now, expiresAtMs: expiresAt,
      };
      const result = await runBrowserInferenceSession({ approval, plan, signedOffer: signed, prompt, password: sessionPassword, wallet });
      setSessionReply(result.reply);
    } catch {
      setSessionError(lang === "tr" ? "Oturum tamamlanamadı." : "The session could not be completed.");
    } finally {
      setSessionPassword("");
      setSessionBusy(false);
    }
  }

  const [quoteElapsed, setQuoteElapsed] = useState(0);

  const [quoteAttempt, setQuoteAttempt] = useState(0);

  useEffect(() => {
    if (!quoteBusy) return;

    const started = Date.now();
    setQuoteElapsed(0);

    const timer = setInterval(() => {
      setQuoteElapsed(
        Math.floor((Date.now() - started) / 1000)
      );
    }, 1000);

    return () => clearInterval(timer);
  }, [quoteBusy, selectedMiner, quoteAttempt]);


  const [modelFilter, setModelFilter] = useState("all");
  const [sortBy, setSortBy] = useState("escrow");
  const [budgetFilter, setBudgetFilter] = useState("all");

  const [liveFees, setLiveFees] = useState<Data | null>(null);

  useEffect(() => {
    let stopped = false;
    let pending = false;
    let timer: number | undefined;
    const controller = new AbortController();

    async function updateFees() {
      if (stopped || pending || document.hidden) return;

      pending = true;

      try {
        const response = await fetch("/api/flop/fees", {
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(20000)
          ])
        });

        if (!response.ok) throw Error("Fee API unavailable");

        const data = await response.json();

        if (!stopped) {
          setLiveFees(data.chainVerified === true ? data : null);
        }
      } catch {
        if (!stopped) setLiveFees(null);
      } finally {
        pending = false;
        if (!stopped && !document.hidden) {
          timer = window.setTimeout(updateFees, 30000);
        }
      }
    }

    function onVisibility() {
      window.clearTimeout(timer);

      if (!document.hidden) {
        void updateFees();
      }
    }

    void updateFees();

    document.addEventListener(
      "visibilitychange", onVisibility
    );

    return () => {
      stopped = true;
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener(
        "visibilitychange", onVisibility
      );
    };
  }, []);

  const [budgetSearching, setBudgetSearching] = useState(false);
  const [budgetSearchError, setBudgetSearchError] = useState(false);

  const [walletSpendable, setWalletSpendable] = useState<{
    address: string;
    raw: string;
  } | null>(null);
  const [customBudget, setCustomBudget] = useState("");
  const [copiedAccount, setCopiedAccount] = useState("");
  const [onlyOffers, setOnlyOffers] = useState(true);
  const [now, setNow] = useState(0);
  const [livePrices, setLivePrices] = useState<LivePrice[]>([]);
  const [priceStatus, setPriceStatus] = useState("loading");

  const t = translations[lang];

  useEffect(() => {
    setReviewOpen(false);
    setSessionPassword("");
    setSessionReply("");
    setSessionError("");

    if (!selectedMiner) return;

    const controller = new AbortController();

    async function calculate() {
      setQuoteBusy(true);

      try {
        const wallet = loadWallet();

        if (!wallet) {
          setQuote({
            ok: false,
            status: "wallet_required"
          });
          return;
        }

        const selection = selectedMiner;
        if (!selection) return;

        const response = await fetch(
          "/api/flop/inference/quote",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json"
            },
            cache: "no-store",
            signal: controller.signal,
            body: JSON.stringify({
              wallet: wallet.address,
              miner: selection.miner.account,
              endpoint: selection.miner.endpoint,
              enclaveKey: selection.miner.enclaveKey,
              identityHash: selection.miner.identityHash,
              model: selection.offer.model,
              modelHash: selection.offer.modelHash,
              precision: selection.offer.precision,
              escrowRaw: selection.offer.minEscrowRaw,
              offerSource: selection.offer.offerSource,
              signedOfferRow: selection.offer.signedOfferRow
            })
          }
        );

        const result = await response.json();

        if (!controller.signal.aborted) {
          setQuote(result);
        }
      } catch {
        if (!controller.signal.aborted) {
          setQuote({
            ok: false,
            status: "quote_unavailable"
          });
        }
      } finally {
        if (!controller.signal.aborted) {
          setQuoteBusy(false);
        }
      }
    }

    void calculate();

    return () => controller.abort();
  }, [selectedMiner, quoteAttempt]);


  useEffect(() => {
    if (network?.status !== "online") return;
    if (network.stale === true || now === 0) return;

    const verifiedAt = Date.parse(
      String(network.verifiedAt ?? "")
    );

    const age = now - verifiedAt;

    if (
      !Number.isFinite(verifiedAt) ||
      age >= 30000
    ) {
      setNetwork(previous =>
        previous === network
          ? {
              ...previous,
              stale: true,
              paymentReady: false,
            }
          : previous
      );
    }
  }, [network, now]);



  useEffect(() => {
    const saved = localStorage.getItem(
      "technocore-agent-console.lang"
    );
    if (saved === "tr" || saved === "en") setLang(saved);
  }, []);

  useEffect(() => {
    const clock = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => window.clearInterval(clock);
  }, []);

  useEffect(() => {
    let stopped = false;
    let pending = false;

    async function updatePrices() {
      if (pending || stopped || document.hidden) return;
      pending = true;

      try {
        const data = await read("/api/flop/prices");

        if (!stopped) {
          setLivePrices(
            Array.isArray(data.prices)
              ? data.prices as LivePrice[]
              : []
          );
          setOperatorMinimums(
            Array.isArray(data.operatorMinimums)
              ? data.operatorMinimums
              : []
          );
          setPriceStatus(String(data.status));
        }
      } catch {
        if (!stopped) {
          setOperatorMinimums([]);
          setPriceStatus("unavailable");
        }
      } finally {
        pending = false;
      }
    }

    void updatePrices();

    const timer = window.setInterval(
      updatePrices, 30000
    );

    document.addEventListener(
      "visibilitychange", updatePrices
    );

    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener(
        "visibilitychange", updatePrices
      );
    };
  }, []);

  useEffect(() => {
    let stopped = false;
    let pending = false;
    let timer: number | undefined;

    async function pollRpcStatus() {
      if (stopped || pending || document.hidden) return;

      pending = true;
      let delay = 30000;

      try {
        const data = await readNetworkShared();

        if (stopped) return;

        setNetwork(data);

        const retry = Number(data.retryInSeconds);

        if (Number.isFinite(retry)) {
          delay = Math.max(5000, retry * 1000 + 1000);
        }
      } catch {
        delay = 60000;

        if (!stopped) {
          setNetwork(preserveNetwork);
        }
      } finally {
        pending = false;

        if (!stopped && !document.hidden) {
          timer = window.setTimeout(pollRpcStatus, delay);
        }
      }
    }

    function onVisibility() {
      window.clearTimeout(timer);

      if (!document.hidden) {
        void pollRpcStatus();
      }
    }

    timer = window.setTimeout(pollRpcStatus, 30000);

    document.addEventListener(
      "visibilitychange", onVisibility
    );

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener(
        "visibilitychange", onVisibility
      );
    };
  }, []);


  useEffect(() => {
    let stopped = false;
    let pending = false;
    let timer: number | undefined;
    let nextAllowedAt = 0;

    function schedule(delay: number) {
      window.clearTimeout(timer);

      if (!stopped && !document.hidden) {
        timer = window.setTimeout(pollInventory, delay);
      }
    }

    async function pollInventory() {
      if (stopped || pending || document.hidden) return;

      const remaining = nextAllowedAt - Date.now();

      if (remaining > 0) {
        schedule(remaining);
        return;
      }

      pending = true;
      let delay = 30000;

      try {
        const data = await readInventoryShared();

        if (stopped) return;

        setInventory(data);

        const retry = Number(data.retryInSeconds);

        if (Number.isFinite(retry) && retry > 0) {
          delay = Math.max(
            30000,
            Math.min(300000, retry * 1000)
          );
        }
      } catch {
        delay = 60000;

        if (!stopped) {
          setInventory(preserveInventory);
        }
      } finally {
        pending = false;
        nextAllowedAt = Date.now() + delay;
        schedule(delay);
      }
    }

    function onVisibility() {
      window.clearTimeout(timer);

      if (!document.hidden) {
        schedule(Math.max(0, nextAllowedAt - Date.now()));
      }
    }

    nextAllowedAt = Date.now() + 30000;
    schedule(30000);

    document.addEventListener(
      "visibilitychange", onVisibility
    );

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener(
        "visibilitychange", onVisibility
      );
    };
  }, []);


  useEffect(() => {
    if (inventory?.retainedSnapshot !== true) return;

    const successfulAt = Date.parse(
      String(inventory.lastSuccessfulAt ?? "")
    );

    const expiresAt = Number.isFinite(successfulAt)
      ? successfulAt + 600000
      : 0;

    function expireInventorySnapshot() {
      setInventory(previous => {
        if (previous?.retainedSnapshot !== true) {
          return previous;
        }

        const at = Date.parse(
          String(previous.lastSuccessfulAt ?? "")
        );

        if (Number.isFinite(at) &&
            Date.now() < at + 600000) {
          return previous;
        }

        return {
          status: "unavailable",
          inventoryStatus: "degraded",
          stale: true,
          retainedSnapshot: false,
          degradationReason: "snapshot_expired",
          lastSuccessfulAt: previous.lastSuccessfulAt,
          latestAttemptAt: previous.latestAttemptAt,
          latestOfferSourceStatus:
            previous.latestOfferSourceStatus ?? "unknown",
          latestCatalogStatus:
            previous.latestCatalogStatus ?? "unknown",
          miners: [],
          uniqueMiners: null,
          minersWithOffers: null,
          verifiedOffers: null,
          totalIndexedOffers: null,
          paymentReady: false,
        };
      });
    }

    function onVisibility() {
      if (!document.hidden && Date.now() >= expiresAt) {
        expireInventorySnapshot();
      }
    }

    const timer = window.setTimeout(
      expireInventorySnapshot,
      Math.max(0, expiresAt - Date.now())
    );

    document.addEventListener(
      "visibilitychange", onVisibility
    );

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener(
        "visibilitychange", onVisibility
      );
    };
  }, [inventory]);

  const activeBudgetRaw = budgetLimit()?.toString() ?? null;

  useEffect(() => {
    if (activeBudgetRaw === null ||
        BigInt(activeBudgetRaw) <= 0n) {
      setBudgetSearching(false);
      setBudgetSearchError(false);
      return;
    }

    let stopped = false;
    let pending = false;
    let timer: number | undefined;

    async function searchBudget() {
      if (stopped || pending || document.hidden) return;

      pending = true;
      setBudgetSearching(true);
      setBudgetSearchError(false);

      let delay = 30000;

      try {
        const data = await readInventoryShared(true);

        if (stopped) return;

        setInventory(data);

        const retry = Number(data.retryInSeconds);

        if (Number.isFinite(retry) && retry > 0) {
          delay = Math.max(10000, retry * 1000);
        }
      } catch {
        delay = 60000;
        if (!stopped) setBudgetSearchError(true);
      } finally {
        pending = false;

        if (!stopped) {
          setBudgetSearching(false);
          timer = window.setTimeout(searchBudget, delay);
        }
      }
    }

    function onVisibility() {
      window.clearTimeout(timer);
      if (!document.hidden && !pending) {
        timer = window.setTimeout(searchBudget, 1000);
      }
    }

    timer = window.setTimeout(searchBudget, 500);

    document.addEventListener(
      "visibilitychange", onVisibility
    );

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener(
        "visibilitychange", onVisibility
      );
    };
  }, [activeBudgetRaw]);

  function changeLang(value: "en" | "tr") {
    setLang(value);
    localStorage.setItem(
      "technocore-agent-console.lang", value
    );
  }

  const refresh = useCallback(async () => {
    setBusy(true);

    await Promise.all([
      readNetworkShared()
        .then(setNetwork)
        .catch(() => setNetwork(preserveNetwork)),
      read("/api/flop/faucet")
        .then(setFaucet)
        .catch(() => setFaucet({ status: "unavailable" })),
      readInventoryShared()
        .then(setInventory)
        .catch(() => setInventory(preserveInventory)),
    ]);

    setNow(Date.now());
    setBusy(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const inventoryMiners = Array.isArray(inventory?.miners)
    ? inventory.miners as Miner[]
    : [];

  const miners = inventoryMiners.filter(miner =>
    now > 0 &&
    Number.isSafeInteger(miner.issuedAt) &&
    miner.issuedAt > 0 &&
    miner.issuedAt <= now + 5000 &&
    now - miner.issuedAt < 600000
  );

  const priceMap = new Map<string, LivePrice | null>();

  for (const price of livePrices) {
    if (
      !(Date.parse(price.effectiveAt) <= now) ||
      !(Date.parse(price.expiresAt) > now)
    ) continue;

    const key = [
      price.account,
      price.modelHash,
      price.precision,
      price.model
    ].join(":");

    if (priceMap.has(key)) {
      priceMap.set(key, null);
    } else {
      priceMap.set(key, price);
    }
  }

  const query = search.toLowerCase().trim();

  const modelOptions = [...new Set(
    miners.flatMap(m => m.models ?? [])
  )].sort();


  const expiryStatus = (offer: Offer) =>
    evaluateOfferExpiry(offer.expiryBlock, network, now);

  function expiryLabel(offer: Offer): string {
    const status = expiryStatus(offer);

    if (status === "valid_at_finalized_block") {
      if (offer.retainedOffer) {
        return lang === "tr"
          ? "Önceki teklif · Blokta geçerli"
          : "Retained offer · Valid at finalized block";
      }

      return lang === "tr"
        ? "Kesinleşmiş blokta geçerli"
        : "Valid at finalized block";
    }

    if (status === "expired") {
      return lang === "tr"
        ? "Süresi dolmuş" : "Expired";
    }

    if (status === "invalid") {
      return lang === "tr"
        ? "Geçersiz teklif" : "Invalid offer";
    }

    if (offer.retainedOffer) {
      return lang === "tr"
        ? "Önceki teklif · Süre doğrulanamadı"
        : "Retained offer · Expiry unverified";
    }

    return lang === "tr"
      ? "Süre doğrulanamadı"
      : "Expiry unverified";
  }

  function liveOperatorStatus(miner: Miner, offer: Offer) {
    const matches = operatorMinimums.filter(row =>
      row.account.toLowerCase() === miner.account.toLowerCase() &&
      row.endpoint === miner.endpoint &&
      row.modelHash.toLowerCase() === offer.modelHash.toLowerCase() &&
      Date.parse(row.checkedAt) <= Date.now() + 5000 &&
      Date.now() - Date.parse(row.checkedAt) <= 60000
    );

    if (matches.length !== 1) return null;

    const row = matches[0];

    if (!/^[0-9]{1,39}$/.test(row.minimumRaw) ||
        BigInt(row.minimumRaw) <= 0n) return null;

    const capacity =
      row.ready === false ||
      row.capacityFits === false ||
      row.freeSlots === 0
        ? "unavailable"
        : row.ready === true &&
          row.workerReady === true &&
          row.capacityFits === true &&
          row.offerAvailable === true &&
          typeof row.freeSlots === "number" &&
          row.freeSlots > 0
            ? "available"
            : "unverified";

    return {
      capacity,
      minimumRaw: row.minimumRaw,
      checkedAt: row.checkedAt,
      paymentReady: false as const
    };
  }

  function economicallyCompatible(miner: Miner, offer: Offer) {
    const matches = operatorMinimums.filter(row =>
      row.account.toLowerCase() === miner.account.toLowerCase() &&
      row.endpoint === miner.endpoint &&
      row.modelHash.toLowerCase() === offer.modelHash.toLowerCase() &&
      Date.parse(row.checkedAt) <= Date.now() + 5000 &&
      Date.now() - Date.parse(row.checkedAt) <= 60000
    );

    if (!matches.length) return true;

    if (matches.length !== 1) return false;

    const row = matches[0];

    try {
      return row.ready === true &&
        BigInt(offer.minEscrowRaw) >= BigInt(row.minimumRaw);
    } catch {
      return false;
    }
  }

  function lastKnownListingTotal(offer: Offer): bigint | null {
    try {
      const cost = offer.listingCost;

      if (!cost || cost.status !== "estimated") return null;

      const age = Date.now() - Date.parse(cost.estimatedAt);

      if (
        !Number.isFinite(age) ||
        age < 0 || age >= 600000 ||
        expiryStatus(offer) === "expired" ||
        expiryStatus(offer) === "invalid" ||
        !/^[1-9][0-9]*$/.test(cost.requiredSpendableRaw)
      ) return null;

      const total = BigInt(cost.requiredSpendableRaw);
      const escrow = BigInt(offer.minEscrowRaw);
      const opening = BigInt(cost.openingFeeRaw);

      if (opening <= 0n || total !== escrow + opening) {
        return null;
      }

      return total;
    } catch {
      return null;
    }
  }

  function listingTotal(offer: Offer): bigint | null {
    const total = lastKnownListingTotal(offer);
    if (total === null) return null;

    const age = Date.now() -
      Date.parse(offer.listingCost!.estimatedAt);

    if (
      age >= 60000 ||
      inventory?.retainedSnapshot === true ||
      network?.genesisVerified !== true ||
      network?.stale !== false ||
      expiryStatus(offer) !== "valid_at_finalized_block"
    ) return null;

    return total;
  }

  function missingBalance(offer: Offer): bigint | null {
    const total = listingTotal(offer);
    if (total === null || !walletSpendable) return null;

    const available = BigInt(walletSpendable.raw);
    return total > available ? total - available : 0n;
  }

  function rawBalanceDisplay(raw: string): string {
    const value = BigInt(raw);
    const unit = 10n ** 18n;
    const whole = value / unit;
    const fraction = String(value % unit)
      .padStart(18, "0").replace(/0+$/, "");
    return String(whole) +
      (fraction ? "." + fraction : "") + " FLOP";
  }

  function listingAmount(raw: bigint): string {
    const unit = 10n ** 18n;
    const rounded = (raw + 10n ** 14n - 1n) / 10n ** 14n;
    const whole = rounded / 10000n;
    const fraction = String(rounded % 10000n)
      .padStart(4, "0");
    return `${whole}.${fraction}`;
  }

  function budgetLimit(): bigint | null {
    if (budgetFilter === "all") return null;

    if (budgetFilter === "balance") {
      return walletSpendable
        ? BigInt(walletSpendable.raw)
        : 0n;
    }

    const value = budgetFilter === "custom"
      ? customBudget.trim().replace(",", ".")
      : budgetFilter;

    if (!/^[0-9]+(?:\.[0-9]{1,18})?$/.test(value)) {
      return 0n;
    }

    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole) * 10n ** 18n +
      BigInt(fraction.padEnd(18, "0"));
  }

  function withinBudget(offer: Offer): boolean {
    const limit = budgetLimit();
    if (limit === null) return true;
    const total = listingTotal(offer);
    return total !== null && total <= limit;
  }

  const selectedOffers = (miner: Miner) =>
    (miner.offers ?? []).filter(offer =>
      (modelFilter === "all" || offer.model === modelFilter) &&
      expiryStatus(offer) !== "expired" &&
      expiryStatus(offer) !== "invalid" &&
      economicallyCompatible(miner, offer) &&
      withinBudget(offer)
    );

  function minimumEscrow(miner: Miner): bigint | null {
    const offers = selectedOffers(miner);

    const current = offers
      .map(o => listingTotal(o))
      .filter((value): value is bigint => value !== null);

    const values = current.length
      ? current
      : offers
          .map(o => lastKnownListingTotal(o))
          .filter((value): value is bigint => value !== null);

    return values.length
      ? values.reduce((a, b) => a < b ? a : b)
      : null;
  }

  function settlementCount(miner: Miner): number | null {
    const values = selectedOffers(miner)
      .flatMap(o => o.reliability
        ? [o.reliability.settled] : []);

    return values.length ? Math.max(...values) : null;
  }

  const listingFeeState = liveFees?.feeSnapshot as {
    feeGuardStatus?: string;
    multiplierRaw?: string;
    maxMultiplierRaw?: string;
    estimatedAt?: string;
  } | undefined;

  const feeStateAge = Date.now() -
    Date.parse(listingFeeState?.estimatedAt ?? "");

  const feeStateCurrent =
    liveFees?.chainVerified === true &&
    Number.isFinite(feeStateAge) &&
    feeStateAge >= 0 &&
    feeStateAge < 60000 &&
    (listingFeeState?.feeGuardStatus === "blocked" ||
     listingFeeState?.feeGuardStatus === "within_limit");

  const selectedFeeMaximumRaw =
    feeLimit === 60
      ? MAX_APPROVABLE_FEE_LIMIT_RAW
      : DEFAULT_FEE_LIMIT_RAW;

  const currentFeeMultiplierRaw =
    typeof listingFeeState?.multiplierRaw === "string" &&
    /^[0-9]{1,39}$/.test(listingFeeState.multiplierRaw)
      ? BigInt(listingFeeState.multiplierRaw)
      : null;

  const feeGuardBlocked =
    feeStateCurrent &&
    (currentFeeMultiplierRaw === null ||
     currentFeeMultiplierRaw <= 0n ||
     currentFeeMultiplierRaw > selectedFeeMaximumRaw);

  function multiplierDisplay(raw?: string): string {
    if (!raw || !/^[0-9]+$/.test(raw)) return "—";
    const scaled = BigInt(raw) / 10n ** 14n;
    return String(scaled / 10000n) + "." +
      String(scaled % 10000n).padStart(4, "0") + "x";
  }

  const knownCosts = miners.flatMap(miner =>
    (miner.offers ?? [])
      .filter(offer => economicallyCompatible(miner, offer))
      .map(offer => listingTotal(offer))
      .filter((value): value is bigint => value !== null)
  );

  const lowestKnownCost = knownCosts.length
    ? knownCosts.reduce((a, b) => a < b ? a : b)
    : null;

  const lowestMissingBalance =
    lowestKnownCost !== null && walletSpendable
      ? lowestKnownCost > BigInt(walletSpendable.raw)
        ? lowestKnownCost - BigInt(walletSpendable.raw)
        : 0n
      : null;

  const filtered = miners.filter(miner => {
    const offers = selectedOffers(miner);

    if (budgetFilter !== "all" && !offers.length) return false;
    if (onlyOffers && !offers.length) return false;
    if (modelFilter !== "all" && !offers.length) return false;

    return [
      miner.account,
      ss58Address(miner.account),
      miner.endpoint,
      ...(miner.models ?? []),
    ].join(" ").toLowerCase().includes(query);

  }).sort((a, b) => {
    if (sortBy === "escrow") {
      const x = minimumEscrow(a);
      const y = minimumEscrow(b);

      if (x === null) {
        return y === null
          ? a.endpoint.localeCompare(b.endpoint)
          : 1;
      }
      if (y === null) return -1;

      return x < y ? -1 : x > y ? 1 :
        a.endpoint.localeCompare(b.endpoint);
    }

    if (sortBy === "settlements") {
      return (settlementCount(b) ?? -1) -
        (settlementCount(a) ?? -1);
    }

    return Number(selectedOffers(b).length > 0) -
      Number(selectedOffers(a).length > 0);
  });

  return (
    <main className="flopShell">
      <header className="flopHeader">
        <div>
          <Link href="/" className="flopBack">
            ← {t.back}
          </Link>
          <h1>FLOP <span>Agent Console</span></h1>
          <p>{t.subtitle}</p>
        </div>

        <div className="flopHeaderActions">
          <span className="flopTestnet">TESTNET</span>
          <button onClick={() => changeLang("en")}
            aria-pressed={lang === "en"}>EN</button>
          <button onClick={() => changeLang("tr")}
            aria-pressed={lang === "tr"}>TR</button>
          <button disabled={busy} onClick={refresh}>
            {busy ? t.refreshing : t.refresh}
          </button>
        </div>
      </header>

      <div className="flopNotice">{t.locked}</div>

      <section className="flopNetworkGrid">
        {[
          { title: t.network, data: network },
          { title: t.faucet, data: faucet },
        ].map(section => (
          <article className="flopPanel" key={section.title}>
            <h2>{section.title}</h2>

            {!section.data ? <p>{t.loading}</p> : (
              <div className="flopFacts">
                {Object.entries(section.data)
                  .filter(([, value]) =>
                    value === null || typeof value !== "object"
                  )
                  .map(([key, value]) => (
                    <div key={key}>
                      <span>
                        {factLabels[key]?.[lang === "tr" ? 1 : 0]
                          ?? key.replace(/([a-z])([A-Z])/g, "$1 $2")}
                      </span>
                      <strong
                        title={display(value)}
                        className={key === "status"
                          ? "flopStatus-" + String(value)
                          : undefined}
                      >
                        {formatFact(key, value, lang)}
                      </strong>
                    </div>
                  ))}
              </div>
            )}
          </article>
        ))}
      </section>

      <section className="flopStats">
        {[
          [t.miners, inventory?.uniqueMiners],
          [t.matched, inventory?.minersWithOffers],
          [t.offers, inventory?.verifiedOffers],
          [t.indexed, inventory?.totalIndexedOffers],
        ].map(([label, value]) => (
          <article className="flopPanel" key={String(label)}>
            <p>{String(label)}</p>
            <div className="flopMetric">{display(value)}</div>
          </article>
        ))}
      </section>

      <section className="flopPanel flopMarket">
        <h2>{t.inventory}</h2>
        <p>{t.partial}</p>

        {inventory?.stale === true && (
          <div className="flopInventoryNotice" role="status">
            <strong>
              {inventory.retainedSnapshot === true
                ? (lang === "tr"
                  ? "Son doğrulanan envanter gösteriliyor"
                  : "Showing last verified inventory")
                : (lang === "tr"
                  ? "Envanter verileri eksik"
                  : "Inventory data incomplete")}
            </strong>

            <span>
              {lang === "tr"
                ? "Veri kaynaklarından en az biri güncellenemedi. Gösterilen teklifler güncel olmayabilir."
                : "At least one data source could not be refreshed. Displayed offers may be outdated."}
            </span>

            {typeof inventory.lastSuccessfulAt === "string" && (
              <small>
                {lang === "tr"
                  ? "Son başarılı güncelleme"
                  : "Last successful update"}:
                {" "}
                {new Date(
                  inventory.lastSuccessfulAt
                ).toLocaleString(lang === "tr" ? "tr-TR" : "en-US")}
              </small>
            )}

            <small>
              {lang === "tr"
                ? "Bu veriler ödeme için kullanılamaz."
                : "This data cannot be used for payments."}
            </small>
          </div>
        )}

        <div className="flopSourceInfo">
          <span>
            {lang === "tr" ? "Canlı fiyatlar" : "Live prices"}:
            {" "}{priceStatus}
          </span>
          <span>{t.source}: {display(
            inventory?.latestOfferSourceStatus ??
            inventory?.offerSourceStatus
          )}</span>
          <span>{t.catalog}: {display(
            inventory?.latestCatalogStatus ??
            inventory?.catalogStatus
          )}</span>
          <span>{t.updated}: {display(inventory?.checkedAt)}</span>
          {typeof inventory?.pageError === "string" &&
            <span className="flopWarning">{inventory.pageError}</span>}
        </div>

        <div className="flopMarketTelemetry">
          <div className="flopTelemetryGrid">

            <div className="flopTelemetryItem">
              <small>
                {lang === "tr"
                  ? "Harcanabilir bakiye"
                  : "Spendable balance"}
              </small>
              <strong>
                {walletSpendable
                  ? rawBalanceDisplay(walletSpendable.raw)
                  : "—"}
              </strong>
            </div>

            <div className="flopTelemetryItem">
              <small>
                {lang === "tr"
                  ? "En düşük normal maliyet"
                  : "Lowest normal cost"}
              </small>
              <strong>
                {lowestKnownCost !== null
                  ? listingAmount(lowestKnownCost) + " FLOP"
                  : "—"}
              </strong>
            </div>

            <div className="flopTelemetryItem">
              <small>
                {lang === "tr"
                  ? "Gereken ek bakiye"
                  : "Additional balance needed"}
              </small>
              <strong className={
                lowestMissingBalance === null
                  ? ""
                  : lowestMissingBalance > 0n
                    ? "flopWarning" : "flopVerified"
              }>
                {lowestMissingBalance !== null
                  ? listingAmount(lowestMissingBalance) + " FLOP"
                  : "—"}
              </strong>
            </div>

            <div className="flopTelemetryItem">
              <small>
                {lang === "tr"
                  ? "Ağ ücret çarpanı"
                  : "Network fee multiplier"}
              </small>
              <strong className={
                feeGuardBlocked ? "flopWarning" : ""
              }>
                {feeStateCurrent
                  ? multiplierDisplay(listingFeeState?.multiplierRaw)
                  : "—"}
              </strong>
            </div>

            <div className="flopTelemetryItem">
              <small>
                {lang === "tr"
                  ? "SDK güvenlik sınırı"
                  : "SDK safety threshold"}
              </small>
              <select
                aria-label={lang === "tr"
                  ? "Ücret güvenlik sınırı"
                  : "Fee safety threshold"}
                value={feeLimit}
                onChange={event => {
                  setFeeLimit(event.target.value === "60" ? 60 : 50);
                  setReviewOpen(false);
                }}
              >
                <option value="50">50x</option>
                <option value="60">60x</option>
              </select>
            </div>

            <div className="flopTelemetryItem">
              <small>
                {lang === "tr"
                  ? "Ağ ücret sorgusu"
                  : "Network fee polling"}
              </small>
              <strong>30s</strong>
            </div>
          </div>

          <div className="flopTelemetryMessages">
            <div className={
              feeGuardBlocked ? "flopWarning" : ""
            }>
              {!feeStateCurrent
                ? (lang === "tr"
                  ? "Güncel ağ ücretleri doğrulanamadı."
                  : "Current network fees unavailable.")
                : feeGuardBlocked
                  ? (lang === "tr"
                    ? "SDK güvenlik sınırı aşıldı. Yeni inference işlemleri geçici olarak engelli."
                    : "SDK threshold exceeded. New inference sessions are temporarily blocked.")
                  : (lang === "tr"
                    ? "Ağ ücretleri SDK sınırı içinde."
                    : "Network fees within SDK threshold.")}
            </div>

            <div>
              {lowestKnownCost === null
                ? (lang === "tr"
                  ? "Güncel maliyet doğrulaması bekleniyor."
                  : "Awaiting current cost verification.")
                : (lang === "tr"
                  ? "Normal maliyet tahmini mevcut."
                  : "Normal cost estimate available.")}
            </div>
          </div>
        </div>

        <div className="flopFilters">
          <input value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={t.search}
            aria-label={t.search}
          />
          <select value={onlyOffers ? "offers" : "all"}
            onChange={e => setOnlyOffers(e.target.value === "offers")}>
            <option value="all">{t.all}</option>
            <option value="offers">{t.onlyOffers}</option>
          </select>
          <select
            value={modelFilter}
            aria-label={lang === "tr" ? "Model filtresi" : "Model filter"}
            onChange={e => setModelFilter(e.target.value)}
          >
            <option value="all">
              {lang === "tr" ? "Tüm modeller" : "All models"}
            </option>
            {modelOptions.map(model => (
              <option key={model} value={model}>{model}</option>
            ))}
          </select>

          <select
            value={sortBy}
            aria-label={lang === "tr" ? "Sıralama" : "Sort"}
            onChange={e => setSortBy(e.target.value)}
          >
            <option value="default">
              {lang === "tr" ? "Varsayılan" : "Default order"}
            </option>
            <option value="escrow">
              {lang === "tr" ? "En düşük toplam maliyet" : "Lowest total cost"}
            </option>
            <option value="settlements">
              {lang === "tr" ? "En çok settlement" : "Most settlements"}
            </option>
          </select>

          <select
            value={budgetFilter}
            aria-label={lang === "tr" ? "Bütçe" : "Budget"}
            onChange={e => setBudgetFilter(e.target.value)}
          >
            <option value="all">
              {lang === "tr" ? "Tüm bütçeler" : "All budgets"}
            </option>
            <option value="balance" disabled={!walletSpendable}>
              {lang === "tr" ? "Bakiyeme uygun" : "Within my balance"}
            </option>
            <option value="1">1 FLOP</option>
            <option value="3.5">3.5 FLOP</option>
            <option value="10">10 FLOP</option>
            <option value="custom">
              {lang === "tr" ? "Özel bütçe" : "Custom budget"}
            </option>
          </select>

          {budgetFilter === "custom" && (
            <input
              inputMode="decimal"
              value={customBudget}
              onChange={e => setCustomBudget(e.target.value)}
              placeholder="FLOP"
              aria-label={lang === "tr" ? "Özel bütçe" : "Custom budget"}
            />
          )}

          <span>{filtered.length} / {miners.length}</span>

          {budgetFilter !== "all" && budgetSearching && (
            <small>
              {lang === "tr"
                ? "Kaynaklar taranıyor..."
                : "Searching offer sources..."}
            </small>
          )}

          {budgetFilter !== "all" && budgetSearchError && (
            <small className="flopWarning">
              {lang === "tr"
                ? "Kaynak taraması tamamlanamadı."
                : "Source search could not be completed."}
            </small>
          )}
        </div>

        {budgetFilter !== "all" &&
          filtered.length === 0 && (
          <div className="flopSourceInfo">
            <small>
              {lang === "tr"
                ? "Şu ana kadar taranan ve maliyeti hesaplanan teklifler arasında bu bütçeye uygun sonuç bulunamadı. Diğer kaynaklarda uygun teklifler bulunabilir."
                : "No matching offer has been found among the scanned and priced offers so far. Other sources may contain suitable offers."}
            </small>
          </div>
        )}

{selectedMiner && (
                      <div className="flopInlineInferenceRow">
                          <div className="flopInlineInference">
                            <div className="flopInlineHeader">
                              <h3>Inference</h3>
                              <button
                                type="button"
                                className="flopSelectMiner"
                                onClick={() => {
                                  setSelectedMiner(null);
                                  setReviewOpen(false);
                                  setQuote(null);
                                  setQuoteBusy(false);
                                }}
                              >
                                {lang === "tr" ? "Kapat" : "Close"}
                              </button>
                            </div>

                            <strong>{(quote?.ok ? quote.model : null) ?? selectedMiner.offer.model ??
                              (lang === "tr"
                                ? "Model doğrulaması bekliyor"
                                : "Model verification pending")}
                            </strong>

                            <small style={{display:"block"}}>{selectedMiner.miner.endpoint}</small>
                            <small style={{display:"block",overflowWrap:"anywhere"}}>{ss58Address(selectedMiner.miner.account)}</small>

                            <small className="flopQuoteEstimateNotice">
                              {quote?.ok
                                ? (lang === "tr"
                                  ? "Doğrulanmış maliyet anlık görüntüsü. Ödeme yetkisi değildir."
                                  : "Verified cost snapshot. Not payment authorization.")
                                : (lang === "tr"
                                  ? "~ işaretli tutarlar listelenen son maliyet tahminleridir."
                                  : "Amounts marked ~ are the latest listed cost estimates.")}
                            </small>

                            <div className="flopQuoteEligibility">
                              {(() => {
                                const live = quote?.ok ? { capacity: quote.capacityStatus, minimumRaw: quote.operatorPricing?.operatorMinimumRaw ?? "" } : liveOperatorStatus(selectedMiner.miner, selectedMiner.offer);

                                const minimum = quote?.ok
                                  ? quote.escrowRaw
                                  : selectedMiner.offer.minEscrowRaw;

                                const priceCompatible = live &&
                                  /^[0-9]+$/.test(live.minimumRaw) && typeof minimum === "string" &&
                                  /^[0-9]+$/.test(minimum) &&
                                  BigInt(minimum) >= BigInt(live.minimumRaw);

                                return (
                                  <>
                                    <span className={
                                      live?.capacity === "available"
                                        ? "flopVerified" : "flopWarning"
                                    }>
                                      {lang === "tr"
                                        ? "Operatör kapasitesi: "
                                        : "Operator capacity: "}
                                      {live?.capacity === "available"
                                        ? (lang === "tr"
                                          ? "Uygun" : "Available")
                                        : live?.capacity === "unavailable"
                                          ? (lang === "tr"
                                            ? "Uygun değil" : "Unavailable")
                                          : (lang === "tr"
                                            ? "Doğrulanmadı" : "Unverified")}
                                    </span>

                                    <span className={
                                      priceCompatible
                                        ? "flopVerified" : "flopWarning"
                                    }>
                                      {lang === "tr"
                                        ? "Ekonomik uygunluk: "
                                        : "Economic eligibility: "}
                                      {!live
                                        ? (lang === "tr"
                                          ? "Doğrulanmadı" : "Unverified")
                                        : priceCompatible
                                          ? (lang === "tr"
                                            ? "Operatör fiyatı uyumlu"
                                            : "Operator price compatible")
                                          : (lang === "tr"
                                            ? "Operatör minimumu: "
                                            : "Operator minimum: ") +
                                            quoteFlop(live.minimumRaw)}
                                    </span>
                                  </>
                                );
                              })()}

                              <span className={
                                feeStateCurrent && !feeGuardBlocked
                                  ? "flopVerified"
                                  : "flopWarning"
                              }>
                                {lang === "tr"
                                  ? "SDK ücret kontrolü: "
                                  : "SDK fee guard: "}
                                {!feeStateCurrent
                                  ? (lang === "tr"
                                    ? "Doğrulanmadı"
                                    : "Unverified")
                                  : feeGuardBlocked
                                    ? (lang === "tr"
                                      ? "Ödeme engelli"
                                      : "Payment blocked")
                                    : (lang === "tr"
                                      ? "Sınır içinde"
                                      : "Within threshold")}
                              </span>
                            </div>

                            <div className="flopSimpleCost">
                              <small>
                                {lang === "tr"
                                  ? "Inference maliyeti"
                                  : "Inference cost"}
                              </small>

                              <div className="flopSimpleCostTotal">
                                {quote?.ok
                                  ? quoteFlop(quote.normalTotalRaw)
                                  : lastKnownListingTotal(selectedMiner.offer) !== null
                                    ? "~ " + quoteFlop(String(
                                        lastKnownListingTotal(selectedMiner.offer)
                                      ))
                                    : "—"}
                              </div>

                              <div className="flopSimpleCostFacts">
                                {[
                                  [
                                    lang === "tr"
                                      ? "Minimum teminat"
                                      : "Minimum escrow",
                                    quoteFlop(quote?.ok
                                      ? quote.escrowRaw
                                      : selectedMiner.offer.minEscrowRaw)
                                  ],
                                  [
                                    lang === "tr"
                                      ? "Ağ işlem ücreti"
                                      : "Network transaction fee",
                                    quote?.ok
                                      ? quoteFlop(quote.openingFeeRaw)
                                      : lastKnownListingTotal(selectedMiner.offer) !== null
                                        ? "~ " + quoteFlop(
                                            selectedMiner.offer.listingCost?.openingFeeRaw
                                          )
                                        : "—"
                                  ],
                                  [
                                    lang === "tr"
                                      ? "Harcanabilir bakiyeniz"
                                      : "Your spendable balance",
                                    quoteFlop(
                                      quote?.ok ? quote.spendableRaw : walletSpendable?.raw
                                    )
                                  ],
                                  [
                                    lang === "tr"
                                      ? "Gereken ek bakiye"
                                      : "Additional balance needed",
                                    quote?.ok ? quoteFlop(quote.missingNormalBalanceRaw) : walletSpendable
                                      ? (() => {
                                          const total = quote?.ok &&
                                            quote.normalTotalRaw
                                            ? BigInt(quote.normalTotalRaw)
                                            : lastKnownListingTotal(selectedMiner.offer);

                                          if (total === null) return "—";

                                          const balance = BigInt(
                                            walletSpendable.raw
                                          );

                                          return (quote?.ok ? "" : "~ ") +
                                            quoteFlop(String(
                                              total > balance
                                                ? total - balance : 0n
                                            ));
                                        })()
                                      : "—"
                                  ]
                                ].map(([label, value]) => (
                                  <div key={label}>
                                    <span>{label}</span>
                                    <strong>{value}</strong>
                                  </div>
                                ))}
                              </div>

                              <div className="flopSimpleCostWarning">{quoteMessage()}</div>

                              <small className="flopSimpleCostNote">
                                {lang === "tr"
                                  ? "Olası kurtarma işlemleri ve ek ücretler, ödeme onayından önce ayrı olarak açıklanır."
                                  : "Potential recovery operations and additional fees are explained separately before payment approval."}
                              </small>


                            </div>

                            <div
                              className="flopQuoteFeedback"
                              role="status"
                              aria-live="polite"
                            >
                              {quoteBusy ? (
                                <>
                                  <span
                                    className="flopQuoteSpinner"
                                    aria-hidden="true"
                                  />
                                  <div>
                                    <strong>
                                      {lang === "tr"
                                        ? "Güncel maliyet hesaplanıyor"
                                        : "Calculating current quote"}
                                      {" · "}{quoteElapsed}s
                                    </strong>
                                    <small>
                                      {lang === "tr"
                                        ? "İmzalı teklif ve ağ ücretleri sorgulanıyor."
                                        : "Checking signed offers and network fees."}
                                    </small>
                                  </div>
                                </>
                              ) : (
                                <strong>
                                  {quote?.ok
                                    ? (lang === "tr"
                                      ? "Maliyet hesaplandı."
                                      : "Quote calculated.")
                                    : quote?.status === "quote_busy"
                                      ? (lang === "tr"
                                        ? "Başka bir maliyet sorgusu devam ediyor. Tekrar deneyin."
                                        : "Another quote is running. Please retry.")
                                    : quote?.status === "wallet_required"
                                      ? (lang === "tr"
                                        ? "Önce cüzdan oluşturun veya yükleyin."
                                        : "Create or import a wallet first.")
                                    : quote?.status === "selected_offer_changed"
                                      ? (lang === "tr"
                                        ? "Seçilen teklif değişti. Yeniden hesaplayın."
                                        : "Selected offer changed. Recalculate.")
                                    : quote?.status === "miner_capacity_unavailable"
                                      ? (lang === "tr"
                                        ? "Miner kapasitesi şu anda dolu veya uygun değil. Listelenen maliyet tahminini inceleyebilirsiniz."
                                        : "Miner capacity is currently full or incompatible. Listed cost estimates remain available.")
                                    : quote?.status === "miner_capacity_unverified"
                                      ? (lang === "tr"
                                        ? "Miner kapasitesi doğrulanamadı. Ödeme kapalı."
                                        : "Miner capacity could not be verified. Payment disabled.")
                                    : quote?.status === "model_unmatched"
                                      ? (lang === "tr"
                                        ? "Model eşleşmesi doğrulanamadı."
                                        : "Model matching could not be verified.")
                                    : (lang === "tr"
                                      ? "Güncel teklif veya ağ ücretleri doğrulanamadı."
                                      : "Current offer or network fees could not be verified.")}
                                </strong>
                              )}
                            </div>
                            <small>
                              {lang === "tr"
                                ? "Ödeme için güncel teklif ve açık onay gerekir."
                                : "Payment requires a current quote and explicit approval."}
                            </small>

                            <button
                              type="button"
                              className="flopSelectMiner"
                              disabled={quoteBusy}
                              onClick={() => {
                                setQuote(null);
                                setQuoteBusy(true);
                                const current = miners.find(m => m.account === selectedMiner.miner.account && m.endpoint === selectedMiner.miner.endpoint && m.enclaveKey === selectedMiner.miner.enclaveKey && m.identityHash === selectedMiner.miner.identityHash);
                                const latest = current?.offers.find(o => o.modelHash === selectedMiner.offer.modelHash && o.precision === selectedMiner.offer.precision && o.nonce === selectedMiner.offer.nonce);
                                setSelectedMiner({miner: current ?? selectedMiner.miner, offer: latest ?? selectedMiner.offer});
                                setQuoteAttempt(n => n + 1);
                              }}
                            >
                              {lang === "tr"
                                ? "Yeniden hesapla"
                                : "Recalculate"}
                            </button>

                            <div className="flopPromptPanel">
                              <label htmlFor="flopInferencePrompt">
                                {lang === "tr"
                                  ? "Modele gönderilecek mesaj"
                                  : "Prompt"}
                              </label>

                              <textarea
                                id="flopInferencePrompt"
                                value={prompt}
                                rows={4}
                                placeholder={lang === "tr"
                                  ? "Mesajınızı yazın..."
                                  : "Enter your prompt..."}
                                onChange={event => {
                                  setPrompt(event.target.value);
                                  setReviewOpen(false);
                                }}
                              />

                              <div className="flopPromptMeta">
                                <small>
                                  {lang === "tr"
                                    ? "Maksimum çıktı: 64 token"
                                    : "Maximum output: 64 tokens"}
                                </small>
                                <small>
                                  {lang === "tr"
                                    ? "Kanal süresi: "
                                    : "Channel duration: "}
                                  {quote?.ok &&
                                    Number.isSafeInteger(quote.durationSeconds) &&
                                    Number(quote.durationSeconds) > 0
                                    ? `${quote.durationSeconds} ${
                                        lang === "tr" ? "saniye" : "seconds"
                                      }`
                                    : (lang === "tr"
                                      ? "Doğrulama bekleniyor"
                                      : "Verification pending")}
                                </small>
                              </div>

                              <button
                                type="button"
                                className="flopReviewButton"
                                disabled={
                                  quoteBusy ||
                                  quote?.ok !== true ||
                                  !prompt.trim() ||
                                  selectedMiner.offer.minEscrowRaw !==
                                    selectedMiner.offer.minEscrowRaw
                                }
                                onClick={() => setReviewOpen(true)}
                              >
                                {lang === "tr"
                                  ? "Ödeme detaylarını incele"
                                  : "Review payment details"}
                              </button>

                              {reviewOpen &&
                               quote?.ok &&
                               !quoteBusy &&
                               selectedMiner.offer.minEscrowRaw ===
                                 selectedMiner.offer.minEscrowRaw && (
                                <div className="flopPaymentReview">
                                  <h3>
                                    {lang === "tr"
                                      ? "Ödeme incelemesi"
                                      : "Payment review"}
                                  </h3>

                                  <small>{selectedMiner.miner.endpoint}</small>
                                  <strong>{quote.model}</strong>

                                  <small>
                                    {lang === "tr"
                                      ? "Teminat"
                                      : "Escrow"}
                                  </small>
                                  <strong>
                                    {quoteFlop(quote.escrowRaw, true)}
                                  </strong>

                                  <small>
                                    {lang === "tr"
                                      ? "Kanal açılışı için onaylanacak ücret sınırı"
                                      : "Approved opening fee limit"}
                                  </small>
                                  <strong>
                                    {quoteFlop(quote.feeCapRaw, true)}
                                  </strong>

                                  <small>
                                    {lang === "tr"
                                      ? "Onaylanacak azami açılış maliyeti"
                                      : "Maximum approved opening cost"}
                                  </small>
                                  <strong>
                                    {quoteFlop(quote.maximumSpendRaw, true)}
                                  </strong>

                                  <small>Prompt</small>
                                  <pre className="flopPromptPreview">
                                    {prompt}
                                  </pre>

                                  {inferenceAcceptanceEnabled && (
                                    <label>
                                      {lang === "tr" ? "Cüzdan şifresi" : "Wallet password"}
                                      <input type="password" autoComplete="current-password" value={sessionPassword}
                                        onChange={event => setSessionPassword(event.target.value)} />
                                    </label>
                                  )}

                                  <button
                                    type="button"
                                    className="flopReviewButton"
                                    disabled={!inferenceAcceptanceEnabled || sessionBusy || !sessionPassword || !!quoteIssue()}
                                    onClick={() => void runSelectedInference(selectedMiner.offer)}
                                  >
                                    {lang === "tr"
                                      ? "Onayla ve çalıştır"
                                      : "Approve and run"}
                                  </button>

                                  {sessionReply && <pre className="flopPromptPreview">{sessionReply}</pre>}
                                  {sessionError && <small role="alert">{sessionError}</small>}

                                  <small>
                                    {lang === "tr"
                                      ? (inferenceAcceptanceEnabled ? "İzole testnet kabul modu; gerçek testnet FLOP kullanılabilir." : "Gerçek ödeme kapalı.")
                                      : (inferenceAcceptanceEnabled ? "Isolated testnet acceptance mode; real testnet FLOP may be spent." : "Real payments are disabled.")}
                                  </small>

                                  <button
                                    type="button"
                                    className="flopSelectMiner"
                                    onClick={() => setReviewOpen(false)}
                                  >
                                    {lang === "tr"
                                      ? "Geri dön"
                                      : "Go back"}
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                    )}

        <div className="flopTableWrap">
          <table className="flopTable">
            <thead>
              <tr>
                {[t.endpoint, t.model, t.escrow, t.price,
                  t.settled, t.timeout, t.verification]
                  .map(label => <th key={label}>{label}</th>)}
                <th>{lang === "tr" ? "İşlem" : "Action"}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.flatMap(miner => {
                const offers = selectedOffers(miner);
                const groups = new Map<string, Offer[]>();

                for (const offer of offers) {
                  const model = [
                    offer.modelHash.toLowerCase(),
                    offer.precision
                  ].join(":");
                  if (!groups.has(model)) groups.set(model, []);
                  groups.get(model)!.push(offer);
                }

                const rows = groups.size
                  ? [...groups.entries()]
                  : [["unknown", [] as Offer[]]] as [string, Offer[]][];

                return rows.map(([modelKey, items]) => {
                  const model = items[0]?.model ??
                    items[0]?.modelHash ?? modelKey;
                  const sorted = [...items].sort((a, b) => {
                    const currentA = listingTotal(a);
                    const currentB = listingTotal(b);

                    const knownA = lastKnownListingTotal(a);
                    const knownB = lastKnownListingTotal(b);

                    const rankA = currentA !== null
                      ? 0 : knownA !== null ? 1 : 2;

                    const rankB = currentB !== null
                      ? 0 : knownB !== null ? 1 : 2;

                    if (rankA !== rankB) return rankA - rankB;

                    const x = currentA ?? knownA ??
                      BigInt(a.minEscrowRaw);

                    const y = currentB ?? knownB ??
                      BigInt(b.minEscrowRaw);

                    if (x !== y) return x < y ? -1 : 1;

                    const ex = BigInt(a.expiryBlock);
                    const ey = BigInt(b.expiryBlock);

                    if (ex !== ey) return ex > ey ? -1 : 1;

                    return String(a.nonce).localeCompare(
                      String(b.nonce)
                    );
                  });

                  const offer = sorted[0];

                  const grouped = new Map<
                    string, { offer: Offer; count: number }
                  >();

                  for (const item of sorted) {
                    const groupKey = [
                      item.modelHash,
                      item.precision,
                      item.minEscrowRaw,
                      item.expiryBlock
                    ].join(":");

                    const existing = grouped.get(groupKey);

                    if (existing) {
                      existing.count++;
                    } else {
                      grouped.set(groupKey, {
                        offer: item,
                        count: 1
                      });
                    }
                  }

                  const isSelected =
                    selectedMiner?.miner.account === miner.account &&
                    selectedMiner?.miner.endpoint === miner.endpoint &&
                    selectedMiner?.miner.enclaveKey === miner.enclaveKey &&
                    selectedMiner?.miner.identityHash === miner.identityHash &&
                    selectedMiner?.offer.modelHash === offer?.modelHash &&
                    selectedMiner?.offer.precision === offer?.precision;
                  const priceKey = offer ? [
                    miner.account,
                    offer.modelHash,
                    offer.precision,
                    offer.model
                  ].join(":") : "";

                  const price = priceMap.get(priceKey);
                  const priceCurrent = price &&
                    Date.parse(price.expiresAt) > now;

                  const key = [
                    miner.account, miner.endpoint,
                    miner.enclaveKey, miner.identityHash, modelKey
                  ].join(":");

                  return (
                    <Fragment key={key}>
                    <tr>
                      <td>
                        <button
                          className="flopAddress"
                          title={ss58Address(miner.account)}
                          aria-label={lang === "tr"
                            ? "Miner adresini kopyala"
                            : "Copy miner address"}
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(
                                ss58Address(miner.account)
                              );
                              setCopiedAccount(miner.account);
                            } catch {
                              setCopiedAccount("");
                            }
                          }}
                        >
                          {copiedAccount === miner.account
                            ? (lang === "tr" ? "Kopyalandı" : "Copied")
                            : ss58Address(miner.account).slice(0, 12) +
                              "..." +
                              ss58Address(miner.account).slice(-6)}
                        </button>
                        <small>{miner.endpoint}</small>
                      </td>
                      <td>{offer?.model ?? "—"}</td>
                      <td>
                        {offer ? offer.minEscrowFlop + " FLOP" : "—"}
                        {offer && (
                          <small>
                            {listingTotal(offer) !== null
                              ? (lang === "tr"
                                ? "Toplam normal maliyet: "
                                : "Normal total cost: ") +
                                listingAmount(listingTotal(offer)!) +
                                " FLOP"
                              : lastKnownListingTotal(offer) !== null
                                ? (lang === "tr"
                                  ? "Son bilinen maliyet: "
                                  : "Last known cost: ") +
                                  listingAmount(
                                    lastKnownListingTotal(offer)!
                                  ) + " FLOP"
                                : (lang === "tr"
                                  ? "Toplam maliyet doğrulanamadı"
                                  : "Total cost unavailable")}
                          </small>
                        )}
                        {offer && listingTotal(offer) !== null && (
                          <small>
                            {lang === "tr"
                              ? "Açılış ücreti: "
                              : "Opening fee: "}
                            {listingAmount(BigInt(
                              offer.listingCost!.openingFeeRaw
                            ))} FLOP
                          </small>
                        )}
                        {offer && missingBalance(offer) !== null && (
                          <small className={
                            missingBalance(offer)! > 0n
                              ? "flopWarning"
                              : "flopVerified"
                          }>
                            {missingBalance(offer)! > 0n
                              ? (lang === "tr"
                                ? "Eksik bakiye: "
                                : "Additional balance needed: ") +
                                listingAmount(missingBalance(offer)!) +
                                " FLOP"
                              : (lang === "tr"
                                ? "Normal maliyet için bakiye yeterli"
                                : "Balance covers normal cost")}
                          </small>
                        )}
                        {items.length > 1 && (
                          <details className="flopOfferDetails">
                            <summary>
                              {items.length} {lang === "tr" ? "teklif" : "offers"}
                            </summary>
                            {[...grouped.entries()].map(
                              ([groupKey, group]) => {
                              const item = group.offer;
                              return (
                              <small key={groupKey}>
                                {group.count > 1
                                  ? group.count + " × "
                                  : ""}
                                {item.minEscrowFlop} FLOP ·
                                {lang === "tr" ? " Bitiş bloğu: " : " Expiry block: "}
                                {item.expiryBlock}
                                {" · "}{expiryLabel(item)}
                              </small>
                              );
                            })}
                          </details>
                        )}
                      </td>
                      <td>{priceCurrent ? price.flopPerGn :
                        price ? t.expired : "—"}</td>
                      <td>{display(offer?.reliability?.settled)}</td>
                      <td>{display(offer?.reliability?.timeout)}</td>
                      <td className="flopVerified">
                        {inventory?.stale === true
                          ? (lang === "tr"
                            ? "Son bilinen imzalı veri"
                            : "Previously verified data")
                          : offer ? t.signed : t.ad}

                        {offer && (
                          <small
                            className={
                              expiryStatus(offer) ===
                              "valid_at_finalized_block" &&
                              inventory?.stale !== true
                                ? "flopExpiryValid"
                                : "flopExpiryWarning"
                            }
                          >
                            {expiryLabel(offer)}
                          </small>
                        )}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="flopSelectMiner"
                          disabled={!offer}
                          aria-pressed={
                            selectedMiner?.miner.account === miner.account &&
                            selectedMiner?.miner.endpoint === miner.endpoint &&
                            selectedMiner?.offer.modelHash === offer?.modelHash &&
                            selectedMiner?.offer.precision === offer?.precision
                          }
                          onClick={() => {
                            if (!offer) return;
                            setQuote(null);
                            setQuoteBusy(true);
                            setReviewOpen(false);
                            setSelectedMiner({ miner, offer });
                          }}
                        >
                          {selectedMiner?.miner.account === miner.account &&
                           selectedMiner?.miner.endpoint === miner.endpoint &&
                           selectedMiner?.offer.modelHash === offer?.modelHash &&
                           selectedMiner?.offer.precision === offer?.precision
                            ? (lang === "tr" ? "Seçildi" : "Selected")
                            : (lang === "tr" ? "Seç" : "Select")}
                        </button>
                      </td>
                    </tr>





                    </Fragment>
                  );
                });
              })}
            </tbody>
          </table>


          {!filtered.length && (
            <p className="flopEmpty">
              {busy ? t.loading : inventory?.status === "unavailable"
                ? t.unavailable : t.empty}
            </p>
          )}
        </div>
      </section>

      <section className="flopPanel flopWalletPanel">
        <Wallet
          lang={lang}
          network={network}
          onSpendable={setWalletSpendable}
        />

        <details className="flopWalletTools">
          <summary>
            {lang === "tr"
              ? "Transfer ücreti hesaplayıcı"
              : "Transfer fee calculator"}
          </summary>

          <NetworkFees
            lang={lang}
            networkOnline={
              network?.status === "online" &&
              network?.genesisVerified === true &&
              network?.stale === false
            }
          />
        </details>
      </section>

      <section className="flopModules flopSessionModules">
        <article className="flopPanel">
          <h2>{t.activity}</h2>
          <p>{lang === "tr" ? "Şifreli kanal kayıtları ve kesinleşmiş durumları" : "Encrypted channel records and finalized status"}</p>
          <label>{lang === "tr" ? "Cüzdan şifresi" : "Wallet password"}
            <input type="password" autoComplete="current-password" value={recoveryPassword} onChange={event => setRecoveryPassword(event.target.value)} />
          </label>
          <button type="button" className="flopSelectMiner" disabled={recoveryBusy || !recoveryPassword} onClick={() => void refreshRecoveryHistory()}>
            {lang === "tr" ? "Kayıtları kontrol et" : "Check records"}
          </button>
          <label>{lang === "tr" ? "Settlement blok numarası" : "Settlement block number"}
            <input inputMode="numeric" value={voucherBlock} onChange={event => setVoucherBlock(event.target.value)} />
          </label>
          {recoveryMessage && <p role="status">{recoveryMessage}</p>}
          {recoveryHistory.map(item => <div key={item.channelId}>
            <button
              type="button"
              disabled={recoveryBusy || !recoveryPassword}
              onClick={() => void reconcileChannel(item.channelId)}
            >
              {lang === "tr"
                ? "Recovery işlemlerini doğrula"
                : "Verify recovery transactions"}
            </button>

            {recoverySubmissions[item.channelId]?.map(submission => (
              <div key={`${submission.approvalId}:${submission.callHex}`}>
                <span>{submission.action ?? "Recovery"}</span>
                {" · "}
                <span>
                  {quoteFlop(submission.feeRaw, true)}
                </span>
                {" · "}
                <span>
                  {submission.chainVerified
                    ? (lang === "tr"
                        ? "Zincirde doğrulandı"
                        : "Verified on-chain")
                    : submission.reason === "finalized_failed"
                      ? (lang === "tr"
                          ? "Kesinleşmiş başarısız işlem"
                          : "Finalized failed transaction")
                      : (lang === "tr"
                          ? "Doğrulama bekliyor"
                          : "Verification pending")}
                </span>
                {submission.txHash && (
                  <div>
                    <code style={{
                      overflowWrap: "anywhere"
                    }}>{submission.txHash}</code>
                  </div>
                )}
              </div>
            ))}
            <code>{item.channelId}</code> · {item.state} · {item.receiptSaved ? (lang === "tr" ? "Receipt kaydedildi" : "Receipt saved") : (lang === "tr" ? "Receipt yok" : "No receipt")}
            {item.settlementReported && <span> · {item.voucherVerified ? (lang === "tr" ? "Voucher doğrulandı" : "Voucher verified") : (lang === "tr" ? "Voucher doğrulanmadı" : "Voucher unverified")}</span>}
            {item.state === "Closed" && item.settleTx && !item.voucherVerified && <button type="button" disabled={recoveryBusy || !recoveryPassword || !voucherBlock} onClick={() => void checkVoucher(item.channelId, item.settleTx!)}>{lang === "tr" ? "Voucher doğrula" : "Verify voucher"}</button>}
            {item.state === "Open" && <button type="button" disabled={recoveryBusy} onClick={() => void showRecoveryQuote(item.channelId, "timeout")}>Timeout</button>}
            {item.state === "Settling" && <button type="button" disabled={recoveryBusy} onClick={() => void showRecoveryQuote(item.channelId, "finalize")}>Finalize</button>}
          </div>)}
        </article>
      </section>
    </main>
  );
}
