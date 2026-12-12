"use client";

export default function FaucetRpcStatus({
  lang,
  network,
}: {
  lang: "en" | "tr";
  network: Record<string, unknown> | null;
}) {
  const tr = lang === "tr";

  let label = tr ? "Kontrol ediliyor" : "Checking";
  let tone = "warning";

  if (network) {
    const status = String(network.status ?? "");
    const error = String(network.error ?? "");

    if (
      status === "rate_limited" ||
      error.includes("429")
    ) {
      label = tr ? "İstek sınırı" : "Rate limited";
    } else if (
      status === "unavailable" ||
      status === "offline"
    ) {
      label = tr ? "Erişilemiyor" : "Unavailable";
      tone = "danger";
    } else if (network.stale === true) {
      label = tr ? "Eski veri" : "Stale data";
    } else if (
      status === "online" &&
      network.genesisVerified === true
    ) {
      label = tr ? "Çevrimiçi" : "Online";
      tone = "success";
    } else {
      label = tr
        ? "Doğrulama bekleniyor"
        : "Verification pending";
    }
  }

  return (
    <span
      className={"flopRpcIndicator " + tone}
      role="status"
    >
      <span className="flopRpcDot" />
      RPC: {label}
    </span>
  );
}
