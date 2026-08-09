// Dependency-free reader for live on-chain collar state. Talks to any Solana RPC
// via JSON-RPC getAccountInfo and decodes the DailyCollar account with a hand
// layout that mirrors the Anchor struct — no wallet, no SDK, read-only.

const USDC = 1_000_000;

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]];
  return out;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface OnchainCollar {
  provider: string;
  buyer: string;
  hardwareClass: number;
  floor: number; // $/GPU-hr
  cap: number;
  band: number;
  dailyQty: number;
  startDay: number;
  endDay: number;
  nextDay: number;
  providerDeposit: number; // USDC
  buyerDeposit: number;
  providerReceived: number;
  buyerReceived: number;
  status: "OPEN" | "CLOSED" | "DEFAULTED";
}

const STATUS = ["OPEN", "CLOSED", "DEFAULTED"] as const;

export async function fetchDailyCollar(rpc: string, address: string): Promise<OnchainCollar> {
  const res = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getAccountInfo",
      params: [address, { encoding: "base64" }],
    }),
  });
  const j = (await res.json()) as any;
  if (j.error) throw new Error(j.error.message);
  const val = j.result?.value;
  if (!val) throw new Error("account not found on this cluster");
  const bytes = b64ToBytes(val.data[0]);
  if (bytes.length < 154) throw new Error("not a DailyCollar account");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 8; // skip 8-byte discriminator
  const pk = () => { const s = base58(bytes.slice(o, o + 32)); o += 32; return s; };
  const u64 = () => { const v = Number(dv.getBigUint64(o, true)); o += 8; return v; };
  const u32 = () => { const v = dv.getUint32(o, true); o += 4; return v; };
  const u16 = () => { const v = dv.getUint16(o, true); o += 2; return v; };
  const u8 = () => { const v = dv.getUint8(o); o += 1; return v; };

  const provider = pk();
  const buyer = pk();
  u64(); // id
  const hardwareClass = u16();
  const floor = u64() / USDC;
  const cap = u64() / USDC;
  const band = u64() / USDC;
  const dailyQty = u64();
  const startDay = u32();
  const endDay = u32();
  const nextDay = u32();
  const providerDeposit = u64() / USDC;
  const buyerDeposit = u64() / USDC;
  const providerReceived = u64() / USDC;
  const buyerReceived = u64() / USDC;
  const status = STATUS[u8()] ?? "OPEN";

  return {
    provider, buyer, hardwareClass, floor, cap, band, dailyQty,
    startDay, endDay, nextDay, providerDeposit, buyerDeposit,
    providerReceived, buyerReceived, status,
  };
}
