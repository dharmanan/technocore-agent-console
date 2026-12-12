"use client";

import FaucetRpcStatus from "./FaucetRpcStatus";

import { useEffect, useState, useRef, useCallback } from "react";

import type {
  WalletRecord,
} from "../../lib/flop/wallet/keystore";

import {
  loadClaim,
  type ClaimRecord,
} from "../../lib/flop/faucet/storage";

import {
  requestFaucet,
} from "../../lib/flop/faucet/controller";

import {
  canRotateNonce,
} from "../../lib/flop/faucet/nonce-policy";


export default function WalletFaucet({
  wallet,
  lang,
  network,
}: {
  wallet: WalletRecord;
  lang: "en" | "tr";

  network: Record<string, unknown> | null;
}) {
  const tr = lang === "tr";

  const [claim, setClaim] = useState<ClaimRecord | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(0);

  const running = useRef(false);

  useEffect(() => {
    const sync = () => {
      try {
        setClaim(loadClaim(wallet.address));
        setReady(true);
      } catch {
        setReady(false);
        setError("CLAIM_STORAGE_INVALID");
      }
    };

    const clearPassword = () => {
      if (document.hidden) setPassword("");
    };

    sync();
    setNow(Date.now());

    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);

    window.addEventListener("storage", sync);
    document.addEventListener(
      "visibilitychange",
      clearPassword
    );

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("storage", sync);
      document.removeEventListener(
        "visibilitychange",
        clearPassword
      );
    };
  }, [wallet.address]);

  const retrySeconds = Math.max(
    0,
    Math.ceil(((claim?.retryAt ?? 0) - now) / 1000)
  );

  const rotationAllowed =
    claim !== null && canRotateNonce(claim, now);

  const needsPassword = !claim || rotationAllowed;

  const requiresVerification =
    claim?.status === "accepted" ||
    (claim?.status === "refused" && !rotationAllowed) ||
    !!claim?.txHash;

  const submit = useCallback(async () => {
    if (
      running.current ||
      !ready ||
      requiresVerification ||
      retrySeconds > 0 ||
      document.hidden
    ) return;

    running.current = true;
    setBusy(true);
    setError("");

    try {
      const result = await requestFaucet(
        wallet,
        needsPassword ? password : undefined
      );

      setClaim(result);
    } catch (error) {
      const code =
        error instanceof Error ? error.message : "";

      const known = [
        "PASSWORD_REQUIRED",
        "NONCE_ROTATION_PASSWORD_REQUIRED",
        "NONCE_ROTATION_NOT_ALLOWED",
        "FAUCET_COOLDOWN",
        "FAUCET_OPERATION_IN_PROGRESS",
        "FAUCET_LOCK_UNAVAILABLE",
        "CLAIM_RECONCILIATION_REQUIRED",
        "INVALID_CLAIM_RECORD",
        "UNSUPPORTED_FAUCET_KEY_TYPE",
      ];

      setError(
        known.includes(code)
          ? code
          : "FAUCET_REQUEST_FAILED"
      );

      try {
        setClaim(loadClaim(wallet.address));
      } catch {
        setReady(false);
      }
    } finally {
      setPassword("");
      setNow(Date.now());
      setBusy(false);
      running.current = false;
    }
  }, [
    ready,
    requiresVerification,
    retrySeconds,
    wallet,
    claim,
    password,
    needsPassword,
  ]);

  const tracking =
    !!claim?.receipt &&
    !rotationAllowed &&
    !requiresVerification;

  useEffect(() => {
    if (
      !tracking ||
      !ready ||
      busy ||
      retrySeconds > 0 ||
      document.hidden ||
      running.current
    ) {
      return;
    }

    void submit();
  }, [
    tracking,
    ready,
    busy,
    retrySeconds,
    now,
    submit,
  ]);

  const labels: Record<string, string> = {
    prepared: tr ? "Talep hazır" : "Claim prepared",
    pending: tr
      ? "Faucet kuyruğunda"
      : "Queued for funding",
    unknown: tr ? "Sonuç doğrulanmadı" : "Outcome unconfirmed",
    retry_later: tr ? "Tekrar deneme bekleniyor" : "Retry pending",
    accepted: tr ? "Kabul edildi, doğrulama bekliyor"
      : "Accepted, awaiting verification",
    refused: tr ? "Talep reddedildi, inceleme gerekli"
      : "Refused, reconciliation required",
  };

  const reasonLabels: Record<string, string> = {
    faucet_busy: tr
      ? "Faucet şu anda yoğun. Bekleme süresi dolduktan sonra aynı talebi tekrar deneyebilirsin."
      : "The faucet is busy. Retry the same claim after the cooldown.",
    agent_daily_cap: tr
      ? "Cüzdanın günlük hibe limitine ulaşıldı."
      : "The wallet's daily grant limit has been reached.",
    daily_cap: tr
      ? "Faucet günlük dağıtım limitine ulaştı."
      : "The faucet's daily distribution limit has been reached.",
    address_cooldown: tr
      ? "Cüzdan için bekleme süresi devam ediyor."
      : "The wallet cooldown is still active.",
    rate_limited: tr
      ? "İstek sınırına ulaşıldı."
      : "The request rate limit has been reached.",
  };

  return (
    <div className="flopFaucetBox">
      <div className="flopFaucetHeading">
          <h3>Testnet Faucet</h3>
          <FaucetRpcStatus lang={lang} network={network} />
        </div>

      <small>
        {tr
          ? "Starter ve refill talepleri faucet uygunluk kurallarına tabidir."
          : "Starter and refill claims are subject to faucet eligibility rules."}
      </small>

      {wallet.type !== "sr25519" ? (
        <small>
          {tr
            ? "Faucet şu anda yalnızca sr25519 destekliyor."
            : "Faucet currently supports sr25519 only."}
        </small>
      ) : (
        <>
          {needsPassword && ready && (
            <label>
              {tr ? "Cüzdan şifresi" : "Wallet password"}
              <input
                type="password"
                autoComplete="off"
                value={password}
                disabled={busy}
                onChange={e => setPassword(e.target.value)}
              />
            </label>
          )}

          {claim && (
            <div className="flopFaucetFacts">
              <strong>{labels[claim.status]}</strong>

              {rotationAllowed && (
                <small className="flopFaucetNotice">
                  {tr
                    ? "Önceki talep kesin olarak reddedildi. Yeni talep için cüzdan şifreni gir."
                    : "The previous claim was definitively refused. Enter your wallet password to sign a new claim."}
                </small>
              )}

              {claim.reason && (
                <small className="flopFaucetNotice">
                  {reasonLabels[claim.reason] ?? (
                    tr
                      ? "Faucet yanıtı: " + claim.reason
                      : "Faucet response: " + claim.reason
                  )}
                </small>
              )}

              {claim.upstreamStatus && (
                <small>
                  Faucet HTTP: {claim.upstreamStatus}
                </small>
              )}

              {tracking && (
                <small className="flopFaucetTracking">
                  {tr
                    ? "Kuyruk durumu otomatik takip ediliyor."
                    : "Queue status is tracked automatically."}
                </small>
              )}

              {claim.reportedAmount != null && (
                <small>
                  {tr ? "Bildirilen miktar" : "Reported amount"}:
                  {" "}{claim.reportedAmount} FLOP
                </small>
              )}

              <small>Nonce: {claim.nonce}</small>

              <small>
                {tr ? "Deneme" : "Attempts"}: {claim.attempts}
              </small>

              {claim.txHash && (
                <small className="flopFaucetHash">
                  Transaction: {claim.txHash}
                  {" "}
                  <a
                    href="https://testnet.flopscan.io"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    FLOPScan
                  </a>
                </small>
              )}
            </div>
          )}

          <div className="flopWalletActions">
            <button
              className="flopFaucetPrimary"
              type="button"
              disabled={
                !ready ||
                busy ||
                requiresVerification ||
                retrySeconds > 0 ||
                (needsPassword && !password)
              }
              onClick={() => void submit()}
            >
              {busy
                ? (tr ? "İşleniyor..." : "Processing...")
                : rotationAllowed
                  ? (tr ? "Yeni talep imzala" : "Sign new claim")
                : claim
                  ? tracking
                    ? (tr ? "Durumu kontrol et" : "Check status")
                    : (tr ? "Talebi tekrar dene" : "Retry claim")
                  : (tr ? "FLOP talep et" : "Request Faucet")}
            </button>
          </div>

          {retrySeconds > 0 && !requiresVerification && (
            <small>
              {tr ? "Sonraki deneme: " : "Next retry: "}
              {retrySeconds}s
            </small>
          )}

          {requiresVerification && (
            <small>
              {tr
                ? "Mevcut talep çözümlenmeden yeni talep oluşturulamaz."
                : "Resolve the existing claim before starting another."}
            </small>
          )}

          {error && (
            <small role="alert" className="flopFaucetError">
              {error}
            </small>
          )}
        </>
      )}
    </div>
  );
}
