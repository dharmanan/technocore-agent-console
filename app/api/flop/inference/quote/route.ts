import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { decodeAddress, encodeAddress } from "@polkadot/util-crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 150;

const execute = promisify(execFile);

let pending = false;

function reply(data: Record<string, unknown>, status = 200) {
  return NextResponse.json({
    ...data,
    no_payment: true,
    paymentReady: false,
  }, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function account(value: unknown): string {
  if (typeof value !== "string" || value.length > 128) {
    throw Error("Invalid account");
  }

  const key = decodeAddress(value);

  if (key.length !== 32) {
    throw Error("Invalid account length");
  }

  return encodeAddress(key, 42);
}

export async function POST(request: Request) {
  let input: Record<string, unknown>;

  try {
    const raw = await request.text();

    if (Buffer.byteLength(raw, 'utf8') > 4096) {
      throw Error("Invalid request size");
    }

    const body = JSON.parse(raw);

    if (
      typeof body.endpoint !== "string" ||
      body.endpoint.length > 253 ||
      typeof body.enclaveKey !== "string" ||
      !/^0x[a-f0-9]{64}$/i.test(body.enclaveKey) ||
      typeof body.identityHash !== "string" ||
      !/^0x[a-f0-9]{64}$/i.test(body.identityHash) ||
      typeof body.modelHash !== "string" ||
      !/^0x[a-f0-9]{64}$/i.test(body.modelHash) ||
      !Number.isSafeInteger(body.precision) ||
      body.precision < 0 ||
      typeof body.escrowRaw !== "string" ||
      !/^[1-9][0-9]{0,38}$/.test(body.escrowRaw) ||
      (body.model != null &&
        (typeof body.model !== "string" ||
         body.model.length > 256))
    ) {
      throw Error("Invalid selected offer");
    }

    const endpoint = new URL(body.endpoint);

    if (
      endpoint.protocol !== "https:" ||
      endpoint.origin !== body.endpoint ||
      endpoint.username ||
      endpoint.password
    ) {
      throw Error("Invalid endpoint");
    }

    const signed = body.signedOfferRow;
    const offer = signed?.offer;

    if (
      typeof body.offerSource !== "string" ||
      body.offerSource.length > 256 ||
      !offer ||
      typeof signed.minerSignature !== "string" ||
      !/^0x[a-f0-9]{128}$/i.test(signed.minerSignature) ||
      account(offer.miner) !== account(body.miner) ||
      typeof offer.modelHash !== "string" ||
      offer.modelHash.toLowerCase() !==
        body.modelHash.toLowerCase() ||
      offer.precision !== body.precision ||
      offer.minEscrow !== body.escrowRaw ||
      typeof offer.enclaveKey !== "string" ||
      !/^0x[a-f0-9]{64}$/i.test(offer.enclaveKey) ||
      offer.enclaveKey.toLowerCase() !==
        body.enclaveKey.toLowerCase() ||
      ![offer.maxDuration, offer.expiry, offer.nonce]
        .every(v => typeof v === "string" &&
          /^[0-9]{1,39}$/.test(v)) ||
      ![offer.maxTurns, offer.reattestEvery,
        offer.capacityHint, offer.feeProfile]
        .every(v => Number.isSafeInteger(v) && v >= 0) ||
      offer.feeProfile !== 1 ||
      (offer.forward !== false &&
        offer.forward !== undefined)
    ) {
      throw Error("Invalid signed offer");
    }

    input = {
      wallet: account(body.wallet),
      miner: account(body.miner),
      endpoint: endpoint.origin,
      enclaveKey: body.enclaveKey.toLowerCase(),
      identityHash: body.identityHash.toLowerCase(),
      model: body.model ?? null,
      modelHash: body.modelHash,
      precision: body.precision,
      escrowRaw: body.escrowRaw,
      offerSource: body.offerSource,
      signedOfferRow: {
        minerSignature: signed.minerSignature,
        offer: {
          miner: offer.miner,
          modelHash: offer.modelHash,
          precision: offer.precision,
          enclaveKey: offer.enclaveKey,
          minEscrow: offer.minEscrow,
          maxTurns: offer.maxTurns,
          maxDuration: offer.maxDuration,
          reattestEvery: offer.reattestEvery,
          capacityHint: offer.capacityHint,
          expiry: offer.expiry,
          nonce: offer.nonce,
          feeProfile: offer.feeProfile,
          forward: offer.forward,
        },
      },
    };

  } catch {
    return reply({
      ok: false,
      status: "invalid_request",
    }, 400);
  }

  if (pending) {
    return reply({
      ok: false,
      status: "quote_busy",
    }, 429);
  }

  pending = true;

  try {
    const { stdout } = await execute(
      process.execPath,
      [
        "--experimental-import-meta-resolve",
        join(process.cwd(), "lib/flop/v2/quote-worker.mjs"),
        JSON.stringify(input),
      ],
      {
        cwd: process.cwd(),
        timeout: 140000,
        maxBuffer: 1024 * 1024,
        killSignal: "SIGKILL",
        env: {
          NODE_ENV: process.env.NODE_ENV,
          PATH: process.env.PATH,
          HOME: process.env.HOME,
        },
      }
    );

    const result = JSON.parse(stdout.trim());

    if (result.ok !== true) {
      console.warn("[FLOP QUOTE]", {
        status: result.status,
        counts: result.coverage?.counts ?? {},
        offerCounts: result.offerOutcomes?.counts ?? {},
        diagnostics: result.diagnostics ?? [],
      });
    }

    if (
      result.ok !== true ||
      result.status !== "quote_verified" ||
      result.no_payment !== true ||
      result.paymentReady !== false
    ) {
      return reply({
        ok: false,
        status: result.status === "selected_offer_changed"
          ? "selected_offer_changed"
          : Number(result.coverage?.counts?.["no-matching-model"]) > 0
            ? "model_unmatched"
            : Number(result.coverage?.counts?.["capacity-incompatible"]) > 0
              ? "miner_capacity_unavailable"
              : Number(result.coverage?.counts?.["capacity-query-failed"]) > 0 ||
                Number(result.coverage?.counts?.["capacity-unavailable"]) > 0
                ? "miner_capacity_unverified"
                : "quote_unavailable",
      }, 503);
    }

    return reply(result);

  } catch (error) {
    const e = error as {
      name?: string;
      code?: string | number;
      killed?: boolean;
      signal?: string;
    };

    console.warn("[FLOP QUOTE PROCESS]", {
      name: e?.name,
      code: e?.code,
      killed: e?.killed,
      signal: e?.signal,
    });

    return reply({
      ok: false,
      status: "quote_unavailable",
    }, 503);

  } finally {
    pending = false;
  }
}
