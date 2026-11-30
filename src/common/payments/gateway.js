import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import env from "../config/env.config.js";

/* Online payment gateway. Amounts are in minor units (paise).

   Keys are never read from the environment: each call takes the credentials of the
   account being charged, { keyId, keySecret, webhookSecret } (bring your own keys).

   gateway.createOrder(credentials, { amountMinor, currency, receipt, notes }) -> { orderId, amountMinor, currency, keyId }
   gateway.verifyPayment(credentials, { orderId, paymentId, signature })      -> boolean (checkout callback)
   gateway.verifyWebhook(credentials, rawBody, signatureHeader)               -> boolean
   gateway.parseWebhook(body)                     -> { event, orderId, paymentId, amountMinor, captured } |
                                                     { event, refund: { refundId, paymentId, amountMinor, status, reference } } | null
   gateway.refund(credentials, { paymentId, amountMinor, notes, idempotencyKey })
                                                  -> { refundId, amountMinor, status: "PENDING" | "PROCESSED" | "FAILED" }
                                                     (the same idempotencyKey again returns the same refund, never a
                                                     second one; it comes back as the refund's `reference` in webhooks).
                                                     Throws; error.refused = true when the gateway answered that it did
                                                     not refund (4xx); otherwise (timeout, 5xx) the outcome is unknown.
   gateway.fetchPayment(credentials, { paymentId, orderId })
                                                  -> { paymentId, orderId, amountMinor, currency, status, captured }
                                                     (what the gateway holds for a payment: confirmation checks it)
   gateway.orderPayments(credentials, orderId)    -> [{ paymentId, orderId, amountMinor, currency, status, captured }]
                                                     (attempts to pay an order: reconciliation of pending orders)
   gateway.settlements(credentials, { from, to }) -> [{ settlementId, amountMinor, feesMinor, taxMinor, utr, status, settledAt }]
                                                     (payouts to the school's bank between two Dates; amount is
                                                     what reached the bank, fees include tax)
   gateway.testConnection(credentials)            -> { ok, status? }  (are the keys accepted?)
   gateway.modeOf(keyId)                          -> "test" | "live" */

/* Every call to the gateway gives up after this long; the caller decides what an unanswered
   call means (a refund stays SUBMITTING until the gateway is asked again) */
export const GATEWAY_TIMEOUT_MS = 10_000;

const hmacHex = (secret, data) => createHmac("sha256", secret).update(data).digest("hex");

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a ?? ""));
  const y = Buffer.from(String(b ?? ""));
  return x.length === y.length && timingSafeEqual(x, y);
};

const requireKeys = credentials => {
  if (!credentials?.keyId || !credentials?.keySecret)
    throw new Error("Gateway credentials (keyId, keySecret) are required");
  return credentials;
};

const verifyCheckout = (credentials, { orderId, paymentId, signature }) =>
  Boolean(credentials?.keySecret) && safeEqual(hmacHex(credentials.keySecret, `${orderId}|${paymentId}`), signature);

const verifyBody = (credentials, rawBody, signature) =>
  Boolean(credentials?.webhookSecret && rawBody) && safeEqual(hmacHex(credentials.webhookSecret, rawBody), signature);

const modeOf = keyId => (String(keyId ?? "").startsWith("rzp_live_") ? "live" : "test");

/* Razorpay refund statuses -> ours */
const REFUND_STATUSES = { created: "PENDING", pending: "PENDING", processed: "PROCESSED", failed: "FAILED" };

/* A Razorpay payment entity -> ours. A refunded payment was captured before. */
const paymentOf = item => ({
  paymentId: item.id,
  orderId: item.order_id ?? null,
  amountMinor: item.amount,
  currency: item.currency ?? null,
  status: item.status,
  captured: item.status === "captured" || item.status === "refunded"
});

/* Razorpay settlement statuses -> ours */
const SETTLEMENT_STATUSES = { created: "PENDING", processed: "PROCESSED", failed: "FAILED" };

const settlementOf = item => ({
  settlementId: item.id,
  amountMinor: item.amount,
  feesMinor: item.fees ?? 0,
  taxMinor: item.tax ?? 0,
  utr: item.utr ?? null,
  status: SETTLEMENT_STATUSES[item.status] ?? "PENDING",
  settledAt: new Date(item.created_at * 1000)
});

/* Razorpay's payment.captured / payment.authorized and refund.* webhook payloads */
const parseRazorpayWebhook = body => {
  const refund = body?.payload?.refund?.entity;
  if (String(body?.event ?? "").startsWith("refund.") && refund) {
    return {
      event: body.event,
      refund: {
        refundId: refund.id,
        paymentId: refund.payment_id,
        amountMinor: refund.amount,
        currency: refund.currency,
        status: REFUND_STATUSES[refund.status] ?? (body.event === "refund.failed" ? "FAILED" : "PENDING"),
        /* Ours, for a refund made here: the idempotency key it was submitted with */
        reference: refund.receipt ?? refund.notes?.refundId ?? null
      }
    };
  }
  const payment = body?.payload?.payment?.entity;
  if (!payment) return null;
  return {
    event: body.event,
    orderId: payment.order_id,
    paymentId: payment.id,
    amountMinor: payment.amount,
    currency: payment.currency,
    captured: body.event === "payment.captured" || payment.status === "captured"
  };
};

const RAZORPAY_API = "https://api.razorpay.com/v1";

const basicAuth = ({ keyId, keySecret }) => `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;

/* fetch with the gateway timeout */
const call = (url, init = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS) });

export const razorpayGateway = {
  name: "razorpay",
  modeOf,

  createOrder: async (credentials, { amountMinor, currency, receipt, notes }) => {
    requireKeys(credentials);
    const response = await call(`${RAZORPAY_API}/orders`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: basicAuth(credentials) },
      body: JSON.stringify({ amount: amountMinor, currency, receipt, notes })
    });
    if (!response.ok) throw new Error(`Razorpay order creation failed (${response.status})`);
    const order = await response.json();
    return { orderId: order.id, amountMinor: order.amount, currency: order.currency, keyId: credentials.keyId };
  },

  verifyPayment: verifyCheckout,
  verifyWebhook: verifyBody,
  parseWebhook: parseRazorpayWebhook,

  /* Refund (part of) a captured payment back to the payer's original method. The
     idempotency key goes as Razorpay's refund idempotency header and as the refund's receipt. */
  refund: async (credentials, { paymentId, amountMinor, notes, idempotencyKey }) => {
    requireKeys(credentials);
    const response = await call(`${RAZORPAY_API}/payments/${encodeURIComponent(paymentId)}/refund`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuth(credentials),
        ...(idempotencyKey && { "X-Refund-Idempotency": idempotencyKey })
      },
      body: JSON.stringify({ amount: amountMinor, speed: "normal", notes, receipt: idempotencyKey })
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      const error = new Error(`Razorpay refund failed (${response.status})`);
      error.gatewayMessage = detail?.error?.description ?? null;
      /* A 4xx answer: the gateway did not refund. A 5xx: it may have. */
      error.refused = response.status >= 400 && response.status < 500;
      throw error;
    }
    const refund = await response.json();
    return { refundId: refund.id, amountMinor: refund.amount, status: REFUND_STATUSES[refund.status] ?? "PENDING" };
  },

  fetchPayment: async (credentials, { paymentId }) => {
    requireKeys(credentials);
    const response = await call(`${RAZORPAY_API}/payments/${encodeURIComponent(paymentId)}`, {
      headers: { authorization: basicAuth(credentials) }
    });
    if (!response.ok) throw new Error(`Razorpay payment could not be read (${response.status})`);
    return paymentOf(await response.json());
  },

  orderPayments: async (credentials, orderId) => {
    requireKeys(credentials);
    const response = await call(`${RAZORPAY_API}/orders/${encodeURIComponent(orderId)}/payments`, {
      headers: { authorization: basicAuth(credentials) }
    });
    if (!response.ok) throw new Error(`Razorpay order payments could not be read (${response.status})`);
    return ((await response.json()).items ?? []).map(paymentOf);
  },

  /* Settlements created between two Dates, 100 per page */
  settlements: async (credentials, { from, to }) => {
    requireKeys(credentials);
    const found = [];
    for (let skip = 0; ; skip += 100) {
      const query = new URLSearchParams({
        from: String(Math.floor(from.getTime() / 1000)),
        to: String(Math.floor(to.getTime() / 1000)),
        count: "100",
        skip: String(skip)
      });
      const response = await call(`${RAZORPAY_API}/settlements?${query}`, {
        headers: { authorization: basicAuth(credentials) }
      });
      if (!response.ok) throw new Error(`Razorpay settlements could not be read (${response.status})`);
      const page = await response.json();
      found.push(...(page.items ?? []).map(settlementOf));
      if ((page.items ?? []).length < 100) return found;
    }
  },

  /* A cheap authenticated read: 200 = keys accepted, 401 = rejected */
  testConnection: async credentials => {
    requireKeys(credentials);
    try {
      const response = await call(`${RAZORPAY_API}/orders?count=1`, {
        headers: { authorization: basicAuth(credentials) }
      });
      return { ok: response.ok, status: response.status };
    } catch {
      return { ok: false, status: null };
    }
  }
};

/* The mock's refunds by idempotency key, and its orders with what was paid on them */
const mockRefunds = new Map();
const mockOrders = new Map();

const mockPayment = (orderId, order, { paymentId, amountMinor, currency, status = "captured" }) => ({
  paymentId,
  orderId,
  amountMinor: amountMinor ?? order?.amountMinor,
  currency: currency ?? order?.currency ?? null,
  status,
  captured: status === "captured" || status === "refunded"
});

/* Development/test gateway with the same contract and the same signature checks
   (HMAC with the account's own secrets), but no network: orders are made up and
   every key pair "connects". Sign like it with gatewaySignature(secret, data). */
export const mockGateway = {
  name: "mock",
  modeOf,
  createOrder: async (credentials, { amountMinor, currency }) => {
    const orderId = `order_mock_${randomUUID().replaceAll("-", "").slice(0, 14)}`;
    mockOrders.set(orderId, { amountMinor, currency, payments: new Map() });
    return { orderId, amountMinor, currency, keyId: requireKeys(credentials).keyId };
  },
  /* Tests: what happened at the gateway on an order (paid, authorized only, another amount…) */
  simulatePayment: (orderId, { paymentId, amountMinor, currency, status = "captured" }) => {
    const order = mockOrders.get(orderId);
    order?.payments.set(paymentId, mockPayment(orderId, order, { paymentId, amountMinor, currency, status }));
  },
  /* A payment it was not told about came through checkout: captured, the whole order */
  fetchPayment: async (credentials, { paymentId, orderId }) => {
    requireKeys(credentials);
    const order = mockOrders.get(orderId);
    return order?.payments.get(paymentId) ?? mockPayment(orderId, order, { paymentId });
  },
  orderPayments: async (credentials, orderId) => {
    requireKeys(credentials);
    return [...(mockOrders.get(orderId)?.payments.values() ?? [])];
  },
  verifyPayment: verifyCheckout,
  verifyWebhook: verifyBody,
  parseWebhook: body => {
    const event = parseRazorpayWebhook(body);
    return event?.refund ? event : event && { ...event, captured: body.event === "payment.captured" };
  },
  /* Processed at once, like most real refunds; the same idempotency key, the same refund */
  refund: async (credentials, { amountMinor, idempotencyKey }) => {
    requireKeys(credentials);
    if (idempotencyKey && mockRefunds.has(idempotencyKey)) return mockRefunds.get(idempotencyKey);
    const refund = {
      refundId: `rfnd_mock_${randomUUID().replaceAll("-", "").slice(0, 14)}`,
      amountMinor,
      status: "PROCESSED"
    };
    if (idempotencyKey) mockRefunds.set(idempotencyKey, refund);
    return refund;
  },
  /* None by default; tests replace this to simulate payouts */
  settlements: async credentials => {
    requireKeys(credentials);
    return [];
  },
  testConnection: async credentials => {
    requireKeys(credentials);
    return { ok: true, status: 200 };
  }
};

/* HMAC-SHA256 hex signature, as the gateways compute it (tests and dev tooling) */
export const gatewaySignature = (secret, data) => hmacHex(secret, data);

/* PAYMENT_PROVIDER=mock is a global override for development and tests */
export const paymentGateway = () => (env.payments.provider === "mock" ? mockGateway : razorpayGateway);
