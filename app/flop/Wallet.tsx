"use client";

import { useEffect, useState } from "react";
import WalletBalance from "./WalletBalance";
import WalletFaucet from "./WalletFaucet";

import {
  createWallet,
  exportPrivateKey,
  importJson,
  importPrivateKey,
  importRecoveryPhrase,
  type WalletRecord,
} from "../../lib/flop/wallet/keystore";

import {
  loadWallet,
  saveWallet,
  downloadWallet,
  forgetWallet,
} from "../../lib/flop/wallet/storage";

type Mode = "create" | "json" | "private" | "phrase";

export default function Wallet({
  lang,
  network,
  onSpendable,
}: {
  lang: "en" | "tr";

  network: Record<string, unknown> | null;
  onSpendable?: (
    value: { address: string; raw: string } | null
  ) => void;
}) {
  const tr = lang === "tr";

  const [wallet, setWallet] = useState<WalletRecord | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const [ready, setReady] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [secret, setSecret] = useState("");
  const [jsonText, setJsonText] = useState("");
  const [fileName, setFileName] = useState("");
  const [keyType, setKeyType] =
    useState<"sr25519" | "ed25519">("sr25519");

  const [phrase, setPhrase] = useState("");
  const [backedUp, setBackedUp] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [securityAction, setSecurityAction] =
    useState<"export" | "disconnect" | null>(null);
  const [securityPassword, setSecurityPassword] = useState("");
  const [revealedKey, setRevealedKey] = useState("");
  const [backupConfirmed, setBackupConfirmed] = useState(false);
  const [securityBusy, setSecurityBusy] = useState(false);
  const [securityError, setSecurityError] = useState("");

  useEffect(() => {
    try {
      setWallet(loadWallet());
    } catch {
      setBlocked(true);
      setError("INVALID_STORED_WALLET");
    } finally {
      setReady(true);
    }
  }, []);

  function resetForm() {
    setPassword("");
    setRepeat("");
    setSecret("");
    setJsonText("");
    setFileName("");
  }

  function selectMode(next: Mode | null) {
    resetForm();
    setError("");
    setMode(next);
  }

  async function submit() {
    if (busy || blocked || wallet || !mode) return;

    setError("");

    if (mode !== "json" && password !== repeat) {
      setError("PASSWORD_MISMATCH");
      return;
    }

    setBusy(true);

    try {
      let result: WalletRecord;
      let recovery = "";

      if (mode === "create") {
        const created = await createWallet(password);
        recovery = created.phrase;

        result = {
          address: created.address,
          type: created.type,
          keystore: created.keystore,
        };
      } else if (mode === "json") {
        result = await importJson(jsonText, password);
      } else if (mode === "private") {
        result = await importPrivateKey(
          secret, password, keyType
        );
      } else {
        result = await importRecoveryPhrase(
          secret, password, keyType
        );
      }

      saveWallet(result);

      setWallet(result);
      setPhrase(recovery);
      setMode(null);
      setBackedUp(false);

    } catch (e) {
      const message = e instanceof Error ? e.message : "";

      const known = [
        "PASSWORD_TOO_SHORT",
        "INVALID_PRIVATE_KEY",
        "INVALID_RECOVERY_PHRASE",
        "INVALID_KEYSTORE",
        "UNSUPPORTED_KEY_TYPE",
        "ADDRESS_MISMATCH",
        "WALLET_ALREADY_EXISTS",
        "CRYPTO_UNAVAILABLE",
      ];

      setError(
        known.includes(message) ? message : "WALLET_FAILED"
      );

      if (message === "WALLET_ALREADY_EXISTS") {
        setBlocked(true);
      }
    } finally {
      resetForm();
      setBusy(false);
    }
  }

  function closeSecurity() {
    setSecurityAction(null);
    setSecurityPassword("");
    setRevealedKey("");
    setBackupConfirmed(false);
    setSecurityError("");
  }

  useEffect(() => {
    if (!revealedKey) return;

    const timer = window.setTimeout(() => {
      setRevealedKey("");
      setSecurityAction(null);
    }, 60000);

    return () => window.clearTimeout(timer);
  }, [revealedKey]);

  useEffect(() => {
    function hideSensitive() {
      if (document.hidden) {
        setRevealedKey("");
        setSecurityPassword("");
        setPhrase("");
      }
    }

    document.addEventListener(
      "visibilitychange", hideSensitive
    );

    return () => document.removeEventListener(
      "visibilitychange", hideSensitive
    );
  }, []);

  async function performSecurityAction() {
    if (!wallet || !securityAction || securityBusy) return;

    setSecurityBusy(true);
    setSecurityError("");
    setRevealedKey("");

    try {
      if (securityAction === "export") {
        const result = await exportPrivateKey(
          wallet, securityPassword
        );

        if (!document.hidden) {
          setRevealedKey(result.privateKey);
        }
      } else {
        if (!backupConfirmed) return;

        const verified = await importJson(
          JSON.stringify(wallet.keystore),
          securityPassword
        );

        if (
          verified.address !== wallet.address ||
          verified.type !== wallet.type
        ) {
          throw new Error("ADDRESS_MISMATCH");
        }

        forgetWallet(wallet.address);
        setWallet(null);
        setPhrase("");
        setCopied(false);
        closeSecurity();
      }
    } catch {
      setSecurityError(tr
        ? "Şifre veya cüzdan doğrulaması başarısız."
        : "Password or wallet verification failed.");
    } finally {
      setSecurityPassword("");
      setSecurityBusy(false);
    }
  }

  const errors: Record<string, [string, string]> = {
    PASSWORD_TOO_SHORT: [
      "Use at least eight characters.",
      "En az sekiz karakter kullanın.",
    ],
    PASSWORD_MISMATCH: [
      "Passwords do not match.",
      "Şifreler eşleşmiyor.",
    ],
    INVALID_PRIVATE_KEY: [
      "Invalid private key format.",
      "Geçersiz özel anahtar formatı.",
    ],
    INVALID_RECOVERY_PHRASE: [
      "Invalid recovery phrase.",
      "Geçersiz kurtarma kelimeleri.",
    ],
    INVALID_KEYSTORE: [
      "Invalid or unsupported keystore.",
      "Geçersiz veya desteklenmeyen keystore.",
    ],
    UNSUPPORTED_KEY_TYPE: [
      "Unsupported key type.",
      "Desteklenmeyen anahtar türü.",
    ],
    ADDRESS_MISMATCH: [
      "Wallet address verification failed.",
      "Cüzdan adresi doğrulanamadı.",
    ],
    WALLET_ALREADY_EXISTS: [
      "An existing wallet was protected from replacement. Reload the page.",
      "Mevcut cüzdanın üzerine yazılmadı. Sayfayı yenileyin.",
    ],
    INVALID_STORED_WALLET: [
      "Stored wallet could not be read. Nothing was overwritten.",
      "Kayıtlı cüzdan okunamadı. Üzerine yazılmadı.",
    ],
    WALLET_FAILED: [
      "Wallet operation failed. Check the password or input.",
      "Cüzdan işlemi başarısız. Şifreyi veya girdiyi kontrol edin.",
    ],
    CRYPTO_UNAVAILABLE: [
      "Cryptographic tools are unavailable.",
      "Kriptografik araçlar kullanılamıyor.",
    ],
    FILE_TOO_LARGE: [
      "Keystore file is too large.",
      "Keystore dosyası çok büyük.",
    ],
  };

  const modes: [Mode, string, string][] = [
    ["create", "Create Wallet", "Cüzdan oluştur"],
    ["json", "Import JSON", "JSON içe aktar"],
    ["private", "Import Private Key", "Private key içe aktar"],
    ["phrase", "Recovery Phrase", "Kurtarma kelimeleri"],
  ];

  return (
    <div className="flopWallet">
      <div className="flopWalletHeader">
        <div>
          <h2>{tr ? "FLOP Cüzdan" : "FLOP Wallet"}</h2>
          <p>
            {tr
              ? "Anahtarlar yalnızca tarayıcıda işlenir."
              : "Keys are processed locally in your browser."}
          </p>
        </div>
        <span className="flopVerified">TESTNET</span>
      </div>

      {ready && wallet && (
        <div className="flopWalletAccount">
          <WalletBalance
            key={wallet.address}
            address={wallet.address}
            lang={lang}
            onSpendable={onSpendable}
          />

          <WalletFaucet network={network}
            key={"faucet-" + wallet.address}
            wallet={wallet}
            lang={lang}
          />

          <div className="flopWalletAddress">
            {wallet.address}
          </div>

          <small>{wallet.type} · Encrypted · Locked</small>

          <div className="flopWalletActions">
            <button type="button" onClick={async () => {
              try {
                await navigator.clipboard.writeText(wallet.address);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}>
              {copied
                ? (tr ? "Kopyalandı" : "Copied")
                : (tr ? "Adresi kopyala" : "Copy address")}
            </button>

            <button type="button" onClick={() => {
              try {
                downloadWallet(wallet);
              } catch {
                setError("WALLET_FAILED");
              }
            }}>
              {tr ? "JSON yedeğini indir" : "Download JSON backup"}
            </button>

            <button
              type="button"
              disabled={wallet.type !== "sr25519" || securityBusy || !!phrase}
              onClick={() => {
                closeSecurity();
                setSecurityAction("export");
              }}
            >
              {tr ? "Private key dışa aktar" : "Export Private Key"}
            </button>

            <button
              type="button"
              disabled={securityBusy || !!phrase}
              onClick={() => {
                closeSecurity();
                setSecurityAction("disconnect");
              }}
            >
              {tr ? "Cüzdan bağlantısını kes" : "Disconnect Wallet"}
            </button>
          </div>
        </div>
      )}

      {wallet && securityAction && (
        <div className="flopRecoveryNotice">
          <h3>
            {securityAction === "export"
              ? "Export Private Key"
              : (tr ? "Cüzdan bağlantısını kes" : "Disconnect Wallet")}
          </h3>

          {securityAction === "export" ? (
            <p>
              {tr
                ? "Özel anahtar cüzdan üzerinde tam yetki verir. Kimseyle paylaşmayın."
                : "Your private key grants full wallet control. Never share it."}
            </p>
          ) : (
            <>
              <p>
                {tr
                  ? "Şifreli cüzdan bu tarayıcıdan kaldırılacak. Yeniden erişmek için yedeğiniz gerekir."
                  : "The encrypted wallet will be removed from this browser. You will need your backup to restore access."}
              </p>

              <button type="button"
                disabled={securityBusy}
                onClick={() => downloadWallet(wallet)}
              >
                {tr ? "JSON yedeğini indir" : "Download JSON backup"}
              </button>

              <label className="flopBackupConfirm">
                <input
                  type="checkbox"
                  checked={backupConfirmed}
                  disabled={securityBusy}
                  onChange={e =>
                    setBackupConfirmed(e.target.checked)}
                />
                {tr
                  ? "Cüzdan yedeğimi güvenli şekilde sakladım."
                  : "I have securely saved my wallet backup."}
              </label>
            </>
          )}

          {revealedKey ? (
            <>
              <small>sr25519 · Expanded private key · 64 bytes</small>

              <div className="flopRevealedKey">
                {revealedKey}
              </div>

              <small>
                {tr
                  ? "Anahtar 60 saniye sonra otomatik gizlenir."
                  : "The key will be hidden automatically after 60 seconds."}
              </small>

              <button type="button" onClick={closeSecurity}>
                {tr ? "Anahtarı gizle" : "Hide private key"}
              </button>
            </>
          ) : (
            <form className="flopFeeForm"
              onSubmit={e => {
                e.preventDefault();
                void performSecurityAction();
              }}
            >
              <label>
                {tr ? "Cüzdan şifresi" : "Wallet password"}

                <input
                  type="password"
                  required
                  maxLength={256}
                  autoComplete="off"
                  value={securityPassword}
                  disabled={securityBusy}
                  onChange={e =>
                    setSecurityPassword(e.target.value)}
                />
              </label>

              <div className="flopWalletActions">
                <button
                  type="submit"
                  disabled={
                    securityBusy ||
                    !securityPassword ||
                    (securityAction === "disconnect" &&
                      !backupConfirmed)
                  }
                >
                  {securityBusy
                    ? (tr ? "Doğrulanıyor..." : "Verifying...")
                    : securityAction === "export"
                      ? (tr ? "Anahtarı göster" : "Reveal private key")
                      : (tr ? "Bağlantıyı kes" : "Disconnect")}
                </button>

                <button
                  type="button"
                  disabled={securityBusy}
                  onClick={closeSecurity}
                >
                  {tr ? "İptal" : "Cancel"}
                </button>
              </div>
            </form>
          )}

          {securityError && (
            <p role="alert" className="flopStatus-unavailable">
              {securityError}
            </p>
          )}
        </div>
      )}

      {phrase && (
        <div className="flopRecoveryNotice">
          <h3>{tr ? "Kurtarma kelimeleri" : "Recovery phrase"}</h3>
          <p>
            {tr
              ? "Kelimeleri çevrimdışı güvenli bir yere kaydedin. Kimseyle paylaşmayın."
              : "Save these words securely offline. Never share them."}
          </p>

          <div className="flopRecoveryWords">
            {phrase.split(" ").map((word, i) => (
              <span key={i}>{i + 1}. {word}</span>
            ))}
          </div>

          <label className="flopBackupConfirm">
            <input type="checkbox"
              checked={backedUp}
              onChange={e => setBackedUp(e.target.checked)}
            />
            {tr ? "Kelimeleri kaydettim." : "I saved my recovery words."}
          </label>

          <button type="button"
            disabled={!backedUp}
            onClick={() => setPhrase("")}
          >
            {tr ? "Kelimeleri gizle" : "Hide recovery words"}
          </button>
        </div>
      )}

      {ready && !wallet && !blocked && (
        <>
          <div className="flopWalletModes">
            {modes.map(([value, en, turkish]) => (
              <button
                type="button"
                key={value}
                disabled={busy}
                className={mode === value ? "active" : ""}
                onClick={() => selectMode(value)}
              >
                {tr ? turkish : en}
              </button>
            ))}
          </div>

          {mode && (
            <form className="flopFeeForm"
              onSubmit={e => {
                e.preventDefault();
                void submit();
              }}
            >
              {mode === "json" && (
                <label>
                  {tr ? "Şifreli JSON dosyası" : "Encrypted JSON file"}

                  <input type="file"
                    accept=".json,application/json"
                    disabled={busy}
                    onChange={async e => {
                      const file = e.target.files?.[0];

                      setJsonText("");
                      setFileName("");
                      setError("");

                      if (!file) return;

                      if (file.size > 65536) {
                        setError("FILE_TOO_LARGE");
                        return;
                      }

                      try {
                        setJsonText(await file.text());
                        setFileName(file.name);
                      } catch {
                        setError("INVALID_KEYSTORE");
                      }
                    }}
                  />

                  {fileName && <small>{fileName}</small>}
                </label>
              )}

              {(mode === "private" || mode === "phrase") && (
                <>
                  <label>
                    {tr ? "Anahtar türü" : "Key type"}
                    <select
                      value={keyType}
                      disabled={busy}
                      onChange={e => setKeyType(
                        e.target.value === "ed25519"
                          ? "ed25519" : "sr25519"
                      )}
                    >
                      <option value="sr25519">sr25519</option>
                      <option value="ed25519">ed25519</option>
                    </select>
                  </label>

                  <label>
                    {mode === "private"
                      ? "Private key (32-byte seed / 64-byte sr25519 expanded hex)"
                      : (tr ? "Kurtarma kelimeleri" : "Recovery phrase")}

                    <input
                      type="password"
                      value={secret}
                      required
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={512}
                      onChange={e => setSecret(e.target.value)}
                    />
                  </label>
                </>
              )}

              <label>
                {mode === "json"
                  ? (tr ? "Mevcut cüzdan şifresi" : "Existing wallet password")
                  : (tr ? "Yeni şifre" : "New password")}

                <input
                  type="password"
                  value={password}
                  required
                  disabled={busy}
                  autoComplete="new-password"
                  minLength={mode === "json" ? 1 : 8}
                  maxLength={256}
                  onChange={e => setPassword(e.target.value)}
                />
              </label>

              {mode !== "json" && (
                <label>
                  {tr ? "Şifreyi tekrarla" : "Repeat password"}
                  <input
                    type="password"
                    value={repeat}
                    required
                    minLength={8}
                    maxLength={256}
                    disabled={busy}
                    autoComplete="new-password"
                    onChange={e => setRepeat(e.target.value)}
                  />
                </label>
              )}

              <div className="flopWalletActions">
                <button className="flopCalculate"
                  type="submit"
                  disabled={busy || (mode === "json" && !jsonText)}
                >
                  {busy
                    ? (tr ? "İşleniyor..." : "Processing...")
                    : (tr ? "Devam et" : "Continue")}
                </button>

                <button type="button" disabled={busy}
                  onClick={() => selectMode(null)}>
                  {tr ? "İptal" : "Cancel"}
                </button>
              </div>
            </form>
          )}
        </>
      )}

      {error && (
        <p role="alert" className="flopStatus-unavailable">
          {(errors[error] ?? errors.WALLET_FAILED)[tr ? 1 : 0]}
        </p>
      )}

      <small>
        {tr
          ? "Yalnızca testnet cüzdanı kullanın. Mainnet anahtarlarınızı girmeyin."
          : "Testnet wallets only. Do not enter Mainnet keys."}
      </small>
    </div>
  );
}
