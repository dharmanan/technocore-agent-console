"use client";

import { useEffect, useState } from "react";

type Props = {
  lang: "en" | "tr";
  networkOnline: boolean;
};

type Quote = {
  status: string;
  feeRaw: string;
  feeFlop: string;
  amountRaw: string;
  estimatedAt: string;
  chainVerified: boolean;
  submitted: boolean;
};

type Policy = {
  minimumBalanceReserveFlop: string;
  minimumFollowupReserveFlop: string;
  settlementAllowanceFlop: string;
};

function formatAmount(raw: bigint) {
  const unit = 10n ** 18n;
  const whole = raw / unit;
  const fraction = (raw % unit)
    .toString()
    .padStart(18, "0")
    .replace(/0+$/, "");

  return fraction ? `${whole}.${fraction}` : String(whole);
}

export default function NetworkFees({
  lang,
  networkOnline,
}: Props) {
  const tr = lang === "tr";

  const [sender, setSender] = useState("");
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("1");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(0);

  useEffect(() => {
    let active = true;

    fetch("/api/flop/fees", {
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    })
      .then(r => {
        if (!r.ok) throw new Error("Policy unavailable");
        return r.json();
      })
      .then(data => {
        if (active) setPolicy(data.policy ?? null);
      })
      .catch(() => {
        if (active) setPolicy(null);
      });

    setNow(Date.now());

    const timer = window.setInterval(
      () => setNow(Date.now()), 1000
    );

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  function clearResult() {
    setQuote(null);
    setError("");
  }

  async function calculate() {
    if (busy || !networkOnline) return;

    setBusy(true);
    clearResult();

    try {
      const response = await fetch("/api/flop/fees/transfer", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          sender: sender.trim(),
          recipient: recipient.trim(),
          amountFlop: amount.trim(),
        }),
        signal: AbortSignal.timeout(60000),
      });

      const data = await response.json();

      if (
        response.ok &&
        data.status === "estimated" &&
        data.chainVerified === true &&
        data.submitted === false &&
        /^\d+$/.test(data.feeRaw) &&
        /^\d+$/.test(data.amountRaw) &&
        Number.isFinite(Date.parse(data.estimatedAt))
      ) {
        setQuote(data);
        setNow(Date.now());
      } else {
        const messages: Record<string, string> = {
          invalid_request: tr
            ? "Adresleri ve transfer miktarını kontrol edin."
            : "Check both addresses and the transfer amount.",
          rpc_unavailable: tr
            ? "RPC şu anda erişilemiyor."
            : "RPC is currently unavailable.",
          quote_cooldown: tr
            ? "Yeni sorgu için bekleme süresi aktif."
            : "Quote cooldown is active.",
          quote_unavailable: tr
            ? "Ağ ücreti hesaplanamadı."
            : "Network fee could not be estimated.",
        };

        setError(messages[data.status] ??
          (tr ? "Sorgu başarısız." : "Quote request failed."));
      }
    } catch {
      setError(tr
        ? "Ücret sorgusu tamamlanamadı."
        : "Fee request could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  const current = quote &&
    networkOnline &&
    now >= Date.parse(quote.estimatedAt) &&
    now - Date.parse(quote.estimatedAt) <= 30000;

  return (
    <article className="flopPanel flopFeePanel">
      <div className="flopFeeHeading">
        <div>
          <h2>{tr ? "Ağ Ücretleri" : "Network Fees"}</h2>
          <p>
            {tr
              ? "Zincir üzerinden salt okunur ücret hesaplaması."
              : "Read-only transaction fee estimation from the chain."}
          </p>
        </div>
        <span className={networkOnline
          ? "flopVerified"
          : "flopStatus-unavailable"}>
          {networkOnline ? "RPC ONLINE" : "RPC UNAVAILABLE"}
        </span>
      </div>

      <div className="flopFeeGrid">
        <form className="flopFeeForm"
          onSubmit={e => {
            e.preventDefault();
            void calculate();
          }}
        >
          <h3>{tr ? "Transfer ücreti" : "Transfer fee"}</h3>

          <label>
            {tr ? "Gönderen adresi" : "Sender address"}
            <input
              value={sender}
              disabled={busy}
              required
              maxLength={128}
              autoComplete="off"
              spellCheck={false}
              placeholder="SS58 address"
              onChange={e => {
                setSender(e.target.value);
                clearResult();
              }}
            />
          </label>

          <label>
            {tr ? "Alıcı adresi" : "Recipient address"}
            <input
              value={recipient}
              disabled={busy}
              required
              maxLength={128}
              autoComplete="off"
              spellCheck={false}
              placeholder="SS58 address"
              onChange={e => {
                setRecipient(e.target.value);
                clearResult();
              }}
            />
          </label>

          <label>
            {tr ? "Miktar (FLOP)" : "Amount (FLOP)"}
            <input
              value={amount}
              disabled={busy}
              required
              inputMode="decimal"
              maxLength={31}
              onChange={e => {
                setAmount(e.target.value);
                clearResult();
              }}
            />
          </label>

          <button
            className="flopCalculate"
            type="submit"
            disabled={busy || !networkOnline}
          >
            {busy
              ? (tr ? "Hesaplanıyor..." : "Calculating...")
              : (tr ? "Ücret hesapla" : "Calculate fee")}
          </button>

          {error && (
            <p role="alert" className="flopStatus-unavailable">
              {error}
            </p>
          )}

          <small>
            {tr
              ? "İşlem gönderilmez. İmza veya özel anahtar gerekmez."
              : "No transaction is submitted. No signature or private key required."}
          </small>
        </form>

        <div className="flopFeeResults">
          <h3>{tr ? "Ücret tahmini" : "Fee estimate"}</h3>

          <div className="flopFeeValue">
            {current ? quote.feeFlop + " FLOP" : "—"}
          </div>

          <div className="flopFeeLine">
            <span>{tr ? "Toplam maliyet" : "Total cost"}</span>
            <strong>
              {current
                ? formatAmount(
                    BigInt(quote.amountRaw) + BigInt(quote.feeRaw)
                  ) + " FLOP"
                : "—"}
            </strong>
          </div>

          {quote && (
            <small>
              {tr ? "Hesaplama zamanı: " : "Estimated at: "}
              {new Date(quote.estimatedAt).toLocaleTimeString()}
              {!current && (
                <span className="flopStatus-rate_limited">
                  {tr ? " · Güncel değil" : " · Stale quote"}
                </span>
              )}
            </small>
          )}

          <h3 className="flopReserveHeading">
            {tr ? "Güvenlik rezervleri" : "Safety reserves"}
          </h3>

          {[
            [tr ? "Minimum bakiye" : "Minimum balance",
              policy?.minimumBalanceReserveFlop],
            [tr ? "Takip işlemleri" : "Follow-up reserve",
              policy?.minimumFollowupReserveFlop],
            [tr ? "Settlement rezervi" : "Settlement allowance",
              policy?.settlementAllowanceFlop],
          ].map(([label, value]) => (
            <div className="flopFeeLine" key={label}>
              <span>{label}</span>
              <strong>{value ? value + " FLOP" : "—"}</strong>
            </div>
          ))}

          <small>
            {tr
              ? "Rezervler ağ ücreti değildir. Kanal ücretleri oturuma özel hesaplanır."
              : "Reserves are not network fees. Channel fees require a session-specific quote."}
          </small>
        </div>
      </div>
    </article>
  );
}
