"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Balance = {
  address: string;
  freeFlop: string;
  spendableRaw: string;
  spendableFlop: string;
  reservedFlop: string;
  frozenFlop: string;
  totalFlop: string;
  finalizedBlock: number;
  checkedAt: string;
};

export default function WalletBalance({
  address,
  lang,
  onSpendable,
}: {
  address: string;
  lang: "en" | "tr";
  onSpendable?: (
    value: { address: string; raw: string } | null
  ) => void;
}) {
  const tr = lang === "tr";

  const [balance, setBalance] = useState<Balance | null>(null);
  const [status, setStatus] = useState("loading");
  const [busy, setBusy] = useState(false);
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(0);

  const running = useRef(false);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    if (running.current || document.hidden) return;

    running.current = true;
    const id = ++generation.current;

    setBusy(true);

    try {
      const response = await fetch(
        "/api/flop/wallet/balance?address=" +
          encodeURIComponent(address),
        {
          cache: "no-store",
          signal: AbortSignal.timeout(60000),
        }
      );

      const data = await response.json();

      if (id !== generation.current) return;

      if (
        response.ok &&
        data.status === "available" &&
        data.chainVerified === true &&
        data.stale === false &&
        data.address === address &&
        ["freeFlop", "reservedFlop", "frozenFlop", "totalFlop"]
          .every(key =>
            typeof data[key] === "string" &&
            /^\d+(\.\d{1,18})?$/.test(data[key])
          ) &&
        typeof data.spendableRaw === "string" &&
        /^\d+$/.test(data.spendableRaw) &&
        typeof data.spendableFlop === "string" &&
        /^\d+(\.\d{1,18})?$/.test(data.spendableFlop) &&
        Number.isSafeInteger(data.finalizedBlock) &&
        Number.isFinite(Date.parse(data.checkedAt))
      ) {
        setBalance(data);
        setStatus("available");
        setRetryAt(Date.now() + 30000);
      } else {
        setStatus("unavailable");

        const retry = Number(data.retryInSeconds);

        setRetryAt(
          Date.now() +
          (Number.isFinite(retry)
            ? Math.max(5, retry) * 1000
            : 60000)
        );
      }
    } catch {
      if (id === generation.current) {
        setStatus("unavailable");
        setRetryAt(Date.now() + 60000);
      }
    } finally {
      if (id === generation.current) {
        running.current = false;
        setNow(Date.now());
        setBusy(false);
      }
    }
  }, [address]);

  useEffect(() => {
    setNow(Date.now());
    void refresh();

    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => {
      generation.current++;
      running.current = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (
      retryAt > 0 &&
      now >= retryAt &&
      !busy &&
      !document.hidden
    ) {
      void refresh();
    }
  }, [now, retryAt, busy, refresh]);

  const current =
    balance &&
    balance.address === address &&
    status === "available" &&
    now >= Date.parse(balance.checkedAt) &&
    now - Date.parse(balance.checkedAt) <= 30000;

  useEffect(() => {
    onSpendable?.(
      current && balance
        ? { address, raw: balance.spendableRaw }
        : null
    );

    return () => onSpendable?.(null);
  }, [current, balance, address, onSpendable]);

  const retrySeconds = Math.max(
    0,
    Math.ceil((retryAt - now) / 1000)
  );

  return (
    <div className="flopWalletBalance">
      <small>{tr ? "Serbest bakiye" : "Free balance"}</small>

      <strong>
        {balance ? balance.freeFlop : "—"} FLOP
      </strong>

      <small className={current
        ? "flopVerified"
        : "flopStatus-rate_limited"}>
        {current
          ? (tr ? "Kesinleşmiş bakiye" : "Finalized balance")
          : balance
            ? (tr ? "Son bilinen bakiye" : "Last known balance")
            : busy
              ? (tr ? "Sorgulanıyor..." : "Checking balance...")
              : (tr ? "Bakiye doğrulanamadı" : "Balance unavailable")}
      </small>

      <div className="flopBalanceFacts">
        {[
          [tr ? "Harcanabilir bakiye" : "Spendable balance",
            current && balance
              ? balance.spendableFlop + " FLOP" : "—"],
          [tr ? "Toplam bakiye" : "Total balance",
            balance ? balance.totalFlop + " FLOP" : "—"],
          [tr ? "Rezerve bakiye" : "Reserved balance",
            balance ? balance.reservedFlop + " FLOP" : "—"],
          [tr ? "Dondurulmuş bakiye" : "Frozen balance",
            balance ? balance.frozenFlop + " FLOP" : "—"],
          [tr ? "Kesinleşmiş blok" : "Finalized block",
            balance?.finalizedBlock ?? "—"],
          [tr ? "Son sorgu" : "Last checked",
            balance
              ? new Date(balance.checkedAt).toLocaleTimeString()
              : "—"],
        ].map(([label, value]) => (
          <div key={label}>
            <small>{label}</small>
            <span>{value}</span>
          </div>
        ))}
      </div>

      <div className="flopWalletActions">
        <button
          type="button"
          disabled={busy || retrySeconds > 0}
          onClick={() => void refresh()}
        >
          {busy
            ? (tr ? "Sorgulanıyor..." : "Checking...")
            : (tr ? "Bakiyeyi yenile" : "Refresh balance")}
        </button>
      </div>

      <small className="flopWalletRetrySlot flopStatus-rate_limited">
        {status === "unavailable" && retrySeconds > 0
          ? (tr ? "Sonraki sorgu: " : "Next check in: ") +
              retrySeconds + "s"
          : "\u00a0"}
      </small>
    </div>
  );
}
