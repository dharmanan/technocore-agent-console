import { NextResponse } from "next/server";

import {
  cryptoWaitReady,
  decodeAddress,
  encodeAddress,
  signatureVerify,
} from "@polkadot/util-crypto";

import {
  submitSignedClaim,
} from "../../../../../lib/flop/faucet/transport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const GENESIS =
  "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";

let busy = false;
let nextAttemptAt = 0;

function reply(
  data: Record<string, unknown>,
  status = 200
) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");

  const allowedOrigins = new Set<string>([
    new URL(request.url).origin,
  ]);

  if (
    process.env.NODE_ENV === "development" &&
    process.env.CODESPACES === "true"
  ) {
    const name = process.env.CODESPACE_NAME;
    const domain =
      process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN;

    if (
      name &&
      domain &&
      /^[a-z0-9-]+$/.test(name) &&
      domain === "app.github.dev"
    ) {
      const expectedHost = `${name}-3000.${domain}`;

      allowedOrigins.add(
        `https://${expectedHost}`
      );

      if (
        request.headers.get("x-forwarded-host") === expectedHost &&
        request.headers.get("x-forwarded-proto") === "https" &&
        request.headers.get("sec-fetch-site") === "same-origin" &&
        new URL(request.url).origin === "https://localhost:3000"
      ) {
        allowedOrigins.add("http://localhost:3000");
      }
    }
  }

  console.info("[FLOP Origin Debug]", {
    browserOrigin: origin,
    serverOrigin: new URL(request.url).origin,
    allowedOrigins: [...allowedOrigins],
    fetchSite: request.headers.get("sec-fetch-site"),
    forwardedHost: request.headers.get("x-forwarded-host"),
    forwardedProto: request.headers.get("x-forwarded-proto"),
    nodeEnv: process.env.NODE_ENV,
    codespaces: process.env.CODESPACES,
    codespaceName: process.env.CODESPACE_NAME,
    forwardingDomain:
      process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN,
  });

  if (!origin || !allowedOrigins.has(origin)) {
    return reply({
      status: "invalid_origin",
      outcome: "refused",
    }, 403);
  }

  if (
    request.headers.get("sec-fetch-site") &&
    request.headers.get("sec-fetch-site") !== "same-origin"
  ) {
    return reply({
      status: "invalid_origin",
      outcome: "refused",
    }, 403);
  }

  if (
    !request.headers.get("content-type")
      ?.toLowerCase()
      .startsWith("application/json")
  ) {
    return reply({
      status: "invalid_content_type",
      outcome: "refused",
    }, 415);
  }

  let address: string;
  let nonce: string;
  let signature: string;

  try {
    const reader = request.body?.getReader();

    if (!reader) throw new Error("EMPTY_BODY");

    const chunks: Uint8Array[] = [];
    let size = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();

        if (done) break;

        size += value.byteLength;

        if (size > 2048) {
          await reader.cancel();
          throw new Error("BODY_TOO_LARGE");
        }

        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const raw = Buffer.concat(chunks).toString("utf8");
    const body = JSON.parse(raw);

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).sort().join(",") !==
        "address,nonce,signature"
    ) {
      throw new Error("INVALID_PAYLOAD");
    }

    if (
      typeof body.address !== "string" ||
      body.address.length > 128 ||
      typeof body.nonce !== "string" ||
      !/^(0|[1-9][0-9]{0,18})$/.test(body.nonce) ||
      typeof body.signature !== "string" ||
      !/^0x[0-9a-fA-F]{128}$/.test(body.signature)
    ) {
      throw new Error("INVALID_PAYLOAD");
    }

    const key = decodeAddress(body.address);

    if (key.length !== 32) {
      throw new Error("INVALID_ADDRESS");
    }

    address = encodeAddress(key, 42);

    if (address !== body.address) {
      throw new Error("NON_CANONICAL_ADDRESS");
    }

    nonce = body.nonce;
    signature = body.signature;

    await cryptoWaitReady();

    const message = new TextEncoder().encode(
      ["flop-faucet-agent/v1", GENESIS, address, nonce]
        .join("|")
    );

    const verified = signatureVerify(
      message,
      signature,
      address
    );

    if (
      !verified.isValid ||
      verified.crypto !== "sr25519"
    ) {
      throw new Error("INVALID_SIGNATURE");
    }
  } catch {
    return reply({
      status: "invalid_claim",
      outcome: "refused",
      submitted: false,
    }, 400);
  }

  if (busy || Date.now() < nextAttemptAt) {
    return reply({
      status: "local_cooldown",
      outcome: "refused",
      submitted: false,
      nonce,
      retryInSeconds: Math.max(
        5,
        Math.ceil((nextAttemptAt - Date.now()) / 1000)
      ),
    }, 429);
  }

  busy = true;

  try {
    const result = await submitSignedClaim({
      address,
      nonce,
      signature,
    });

    const retry = result.retryInSeconds;

    nextAttemptAt = Date.now() + Math.min(
      retry,
      Math.floor((Number.MAX_SAFE_INTEGER - Date.now()) / 1000)
    ) * 1000;

    return reply({
      ...result,
      status: "claim_result",
      address,
      nonce,
      finalizedVerified: false,
    });
  } catch {
    nextAttemptAt = Date.now() + 60000;

    return reply({
      status: "claim_unconfirmed",
      address,
      nonce,
      outcome: "unknown",
      retryInSeconds: 60,
      finalizedVerified: false,
    }, 503);
  } finally {
    busy = false;
  }
}
