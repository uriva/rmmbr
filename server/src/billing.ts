import { id as instantId } from "npm:@instantdb/admin";
import {
  getInstantAdminDb,
  type VerifiedInstantUser,
  verifyInstantUserToken,
} from "./instantAuth.ts";
import { redisClient } from "./redis.ts";

export type PlanId = "free" | "pro" | "unlimited";

export const PLAN_LIMITS: Record<
  PlanId,
  { monthlyRequests: number; maxEntryBytes: number; priceUsd: number }
> = {
  free: {
    monthlyRequests: 10_000,
    maxEntryBytes: 64 * 1024,
    priceUsd: 0,
  },
  pro: {
    monthlyRequests: 1_000_000,
    maxEntryBytes: 1024 * 1024,
    priceUsd: 19,
  },
  unlimited: {
    monthlyRequests: Number.MAX_SAFE_INTEGER,
    maxEntryBytes: 10 * 1024 * 1024,
    priceUsd: 0,
  },
};

export const UPGRADE_URL = "https://hi.rmmbr.net/tokens";

const PLAN_CACHE_TTL_SECONDS = 15 * 60;
const STRIPE_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const USAGE_KEY_TTL_SECONDS = 40 * 24 * 60 * 60;

const ALLOWED_ORIGINS = new Set([
  "https://hi.rmmbr.net",
  "https://www.rmmbr.net",
  "https://rmmbr-landing-page.pages.dev",
  "http://localhost:8080",
  "http://localhost:5173",
]);

const corsHeaders = (request: Request): Record<string, string> => {
  const origin = request.headers.get("Origin") || "";
  const allowedOrigin = ALLOWED_ORIGINS.has(origin) ||
      /^https:\/\/[a-z0-9-]+\.rmmbr-landing-page\.pages\.dev$/.test(origin)
    ? origin
    : "https://hi.rmmbr.net";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Vary": "Origin",
  };
};

const jsonResponse = (
  request: Request,
  body: unknown,
  status = 200,
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders(request),
    },
  });

export const handleCorsPreflight = (request: Request): Response =>
  new Response(null, {
    status: 204,
    headers: corsHeaders(request),
  });

export const getCurrentMonthKey = () => new Date().toISOString().slice(0, 7);

export const usageKey = (uid: string, month = getCurrentMonthKey()) =>
  `usage:${uid}:${month}`;

export const planCacheKey = (uid: string) => `plan:${uid}`;

export const parsePlanId = (raw: unknown): PlanId | null =>
  raw === "free" || raw === "pro" || raw === "unlimited" ? raw : null;

export const getMonthlyUsage = async (
  uid: string,
  month = getCurrentMonthKey(),
): Promise<number> => {
  const raw = await redisClient.get(usageKey(uid, month));
  const parsed = raw ? Number.parseInt(raw, 10) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
};

export const recordUsage = (uid: string): Promise<number> =>
  redisClient.incr(usageKey(uid), USAGE_KEY_TTL_SECONDS);

type BillingAccountRecord = {
  id: string;
  plan?: string;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  subscriptionStatus?: string;
  currentPeriodEnd?: string | number;
  updatedAt?: string | number;
};

const isActiveStripeStatus = (status?: string | null) =>
  status === "active" || status === "trialing";

const isUnlimitedEmail = (email?: string | null): boolean => {
  if (!email) return false;
  const raw = Deno.env.get("UNLIMITED_EMAILS") || "";
  if (!raw) return false;
  const allowed = raw.split(",").map((s) => s.trim().toLowerCase()).filter(
    Boolean,
  );
  return allowed.includes(email.trim().toLowerCase());
};

const getStripeKey = () => Deno.env.get("STRIPE_SECRET_KEY")?.trim() || "";

// deno-lint-ignore no-explicit-any
const stripeGet = async (path: string): Promise<any> => {
  const key = getStripeKey();
  if (!key) throw new Error("Billing is not configured on this server.");
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data?.error?.message || `Stripe request failed (${res.status})`,
    );
  }
  return data;
};

const stripePost = async (
  path: string,
  params: Record<string, string>,
  // deno-lint-ignore no-explicit-any
): Promise<any> => {
  const key = getStripeKey();
  if (!key) throw new Error("Billing is not configured on this server.");
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(params).toString(),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data?.error?.message || `Stripe request failed (${res.status})`,
    );
  }
  return data;
};

const getBillingAccountForUser = async (
  uid: string,
): Promise<BillingAccountRecord | null> => {
  const db = getInstantAdminDb();
  if (!db) return null;
  const result = await db.query({
    billingAccounts: {
      $: {
        where: {
          "$user.id": uid,
        },
      },
    },
  });
  const account = result.billingAccounts?.[0] as
    | BillingAccountRecord
    | undefined;
  return account || null;
};

const upsertBillingAccount = async (
  uid: string,
  existing: BillingAccountRecord | null,
  patch: {
    plan: PlanId;
    stripeCustomerId?: string;
    stripeSubscriptionId?: string;
    subscriptionStatus?: string;
    currentPeriodEnd?: string;
  },
): Promise<BillingAccountRecord> => {
  const db = getInstantAdminDb();
  const recordId = existing?.id || instantId();
  const updatedAt = new Date().toISOString();
  const data = {
    plan: patch.plan,
    ...(patch.stripeCustomerId
      ? { stripeCustomerId: patch.stripeCustomerId }
      : {}),
    ...(patch.stripeSubscriptionId
      ? { stripeSubscriptionId: patch.stripeSubscriptionId }
      : {}),
    ...(patch.subscriptionStatus
      ? { subscriptionStatus: patch.subscriptionStatus }
      : {}),
    ...(patch.currentPeriodEnd
      ? { currentPeriodEnd: patch.currentPeriodEnd }
      : {}),
    updatedAt,
  };

  if (db) {
    // deno-lint-ignore no-explicit-any
    const tx = db.tx as any;
    const ops = [tx.billingAccounts[recordId].update(data)];
    if (!existing) {
      ops.push(tx.billingAccounts[recordId].link({ $user: uid }));
    }
    await db.transact(ops);
  }

  await redisClient.set(planCacheKey(uid), patch.plan, {
    ex: PLAN_CACHE_TTL_SECONDS,
  });

  return {
    id: recordId,
    ...existing,
    ...data,
  };
};

// deno-lint-ignore no-explicit-any
const extractPeriodEndIso = (sub: any): string | undefined => {
  const ts = sub?.current_period_end ??
    sub?.items?.data?.[0]?.current_period_end;
  if (typeof ts === "number" && Number.isFinite(ts)) {
    return new Date(ts * 1000).toISOString();
  }
  return undefined;
};

// deno-lint-ignore no-explicit-any
const isRmmbrSubscription = (sub: any): boolean => {
  if (sub?.metadata?.app === "rmmbr") return true;
  // deno-lint-ignore no-explicit-any
  const items: any[] = sub?.items?.data || [];
  return items.some((item) => {
    const nick = String(item?.price?.nickname || "").toLowerCase();
    const metaApp = String(item?.price?.metadata?.app || "").toLowerCase();
    return metaApp === "rmmbr" || nick.includes("rmmbr");
  });
};

const syncUserBillingFromStripe = async (
  user: VerifiedInstantUser,
  existing: BillingAccountRecord | null,
  sessionId?: string,
): Promise<BillingAccountRecord | null> => {
  if (!getStripeKey()) return existing;

  let customerId = existing?.stripeCustomerId;
  // deno-lint-ignore no-explicit-any
  let matchedSub: any = null;

  if (sessionId) {
    const session = await stripeGet(
      `checkout/sessions/${
        encodeURIComponent(sessionId)
      }?expand[]=subscription`,
    );
    const sessionUserId = session?.metadata?.userId ||
      session?.client_reference_id;
    const sessionEmail = String(
      session?.customer_details?.email || session?.customer_email || "",
    ).toLowerCase();
    const userEmail = String(user.email || "").toLowerCase();
    const matchesOwner = sessionUserId
      ? sessionUserId === user.id
      : (Boolean(userEmail) && sessionEmail === userEmail);

    if (!matchesOwner) {
      throw new Error("Checkout session does not belong to this account.");
    }

    if (typeof session.customer === "string") {
      customerId = session.customer;
    } else if (session.customer?.id) {
      customerId = session.customer.id;
    }

    if (session.subscription && typeof session.subscription === "object") {
      matchedSub = session.subscription;
    } else if (typeof session.subscription === "string") {
      matchedSub = await stripeGet(
        `subscriptions/${encodeURIComponent(session.subscription)}`,
      );
    }

    const isRmmbrSession = session?.metadata?.app === "rmmbr" ||
      (matchedSub != null && isRmmbrSubscription(matchedSub));
    if (!isRmmbrSession) {
      throw new Error("Checkout session does not belong to rmmbr.");
    }
  } else if (existing?.stripeSubscriptionId) {
    try {
      matchedSub = await stripeGet(
        `subscriptions/${encodeURIComponent(existing.stripeSubscriptionId)}`,
      );
      if (typeof matchedSub?.customer === "string") {
        customerId = matchedSub.customer;
      }
    } catch {
      matchedSub = null;
    }
  } else if (customerId) {
    const subs = await stripeGet(
      `subscriptions?customer=${
        encodeURIComponent(customerId)
      }&status=all&limit=10`,
    );
    const candidates = (subs?.data || []).filter(isRmmbrSubscription);
    matchedSub = candidates.find((s: { status?: string }) =>
      isActiveStripeStatus(s.status)
    ) || candidates[0] || null;
  } else if (user.email) {
    const customers = await stripeGet(
      `customers?email=${encodeURIComponent(user.email)}&limit=5`,
    );
    for (const cust of customers?.data || []) {
      const subs = await stripeGet(
        `subscriptions?customer=${
          encodeURIComponent(cust.id)
        }&status=all&limit=10`,
      );
      const candidates = (subs?.data || []).filter(isRmmbrSubscription);
      const active = candidates.find((s: { status?: string }) =>
        isActiveStripeStatus(s.status)
      );
      if (active) {
        customerId = cust.id;
        matchedSub = active;
        break;
      }
    }
  }

  if (!matchedSub && !customerId) {
    return existing;
  }

  const status = matchedSub?.status as string | undefined;
  const plan: PlanId = existing?.plan === "unlimited"
    ? "unlimited"
    : isActiveStripeStatus(status)
    ? "pro"
    : "free";

  return await upsertBillingAccount(user.id, existing, {
    plan,
    stripeCustomerId: customerId,
    stripeSubscriptionId: matchedSub?.id || existing?.stripeSubscriptionId,
    subscriptionStatus: status || existing?.subscriptionStatus,
    currentPeriodEnd: extractPeriodEndIso(matchedSub),
  });
};

export const resolveUserPlanFromDb = async (uid: string): Promise<PlanId> => {
  const db = getInstantAdminDb();
  if (!db) return "free";

  try {
    const userRes = await db.query({
      $users: {
        $: { where: { id: uid } },
        billingAccount: {},
      },
    });
    // deno-lint-ignore no-explicit-any
    const userRecord = userRes.$users?.[0] as any;
    const email: string | null = userRecord?.email ?? null;
    if (isUnlimitedEmail(email)) {
      await redisClient.set(planCacheKey(uid), "unlimited", {
        ex: PLAN_CACHE_TTL_SECONDS,
      });
      return "unlimited";
    }

    const rawAccount = Array.isArray(userRecord?.billingAccount)
      ? userRecord.billingAccount[0]
      : userRecord?.billingAccount;
    let account: BillingAccountRecord | null = rawAccount || null;

    if (account?.stripeSubscriptionId) {
      const updatedMs = account.updatedAt
        ? new Date(account.updatedAt).getTime()
        : 0;
      if (!updatedMs || Date.now() - updatedMs > STRIPE_REFRESH_INTERVAL_MS) {
        try {
          account = await syncUserBillingFromStripe(
            { id: uid, email },
            account,
          );
        } catch (err) {
          console.error("Background Stripe refresh failed:", err);
        }
      }
    }

    const plan: PlanId = account?.plan === "unlimited"
      ? "unlimited"
      : account?.plan === "pro" &&
          (!account.subscriptionStatus ||
            isActiveStripeStatus(account.subscriptionStatus))
      ? "pro"
      : "free";

    await redisClient.set(planCacheKey(uid), plan, {
      ex: PLAN_CACHE_TTL_SECONDS,
    });
    return plan;
  } catch (err) {
    console.error("Failed to resolve user plan:", err);
    return "free";
  }
};

export const getUserPlan = async (uid: string): Promise<PlanId> => {
  const cached = parsePlanId(await redisClient.get(planCacheKey(uid)));
  if (cached) return cached;
  return await resolveUserPlanFromDb(uid);
};

const getBearerToken = (request: Request): string | null => {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  return auth.slice("Bearer ".length).trim() || null;
};

const authenticatePortalUser = async (
  request: Request,
): Promise<VerifiedInstantUser | null> => {
  const token = getBearerToken(request);
  if (!token) return null;
  return await verifyInstantUserToken(token);
};

const buildStatusPayload = async (
  user: VerifiedInstantUser,
  account: BillingAccountRecord | null,
) => {
  const month = getCurrentMonthKey();
  const monthlyUsed = await getMonthlyUsage(user.id, month);
  const plan: PlanId = isUnlimitedEmail(user.email)
    ? "unlimited"
    : account?.plan === "unlimited"
    ? "unlimited"
    : account?.plan === "pro" &&
        (!account.subscriptionStatus ||
          isActiveStripeStatus(account.subscriptionStatus))
    ? "pro"
    : "free";

  return {
    plan,
    limits: PLAN_LIMITS[plan],
    usage: {
      monthlyRequests: monthlyUsed,
      month,
    },
    subscriptionStatus: account?.subscriptionStatus || null,
    currentPeriodEnd: account?.currentPeriodEnd || null,
    hasStripeCustomer: Boolean(account?.stripeCustomerId),
    billingEnabled: Boolean(getStripeKey()),
  };
};

export const handleBillingStatus = async (
  request: Request,
): Promise<Response> => {
  const user = await authenticatePortalUser(request);
  if (!user) return jsonResponse(request, { error: "Unauthorized" }, 401);

  try {
    let account = await getBillingAccountForUser(user.id);
    if (getStripeKey()) {
      try {
        account = await syncUserBillingFromStripe(user, account);
      } catch (err) {
        console.error("Stripe status sync error:", err);
      }
    }
    return jsonResponse(request, await buildStatusPayload(user, account));
  } catch (err) {
    console.error("handleBillingStatus error:", err);
    return jsonResponse(
      request,
      { error: "Could not load billing status" },
      500,
    );
  }
};

export const handleBillingSync = async (
  request: Request,
): Promise<Response> => {
  const user = await authenticatePortalUser(request);
  if (!user) return jsonResponse(request, { error: "Unauthorized" }, 401);

  try {
    let sessionId: string | undefined;
    try {
      const body = await request.json();
      if (typeof body?.sessionId === "string" && body.sessionId.trim()) {
        sessionId = body.sessionId.trim();
      }
    } catch {
      // Optional JSON body
    }

    const existing = await getBillingAccountForUser(user.id);
    const updated = await syncUserBillingFromStripe(user, existing, sessionId);
    return jsonResponse(request, await buildStatusPayload(user, updated));
  } catch (err) {
    const message = err instanceof Error
      ? err.message
      : "Could not sync billing";
    console.error("handleBillingSync error:", err);
    return jsonResponse(request, { error: message }, 400);
  }
};

export const handleBillingCheckout = async (
  request: Request,
): Promise<Response> => {
  const user = await authenticatePortalUser(request);
  if (!user) return jsonResponse(request, { error: "Unauthorized" }, 401);
  if (!user.email) {
    return jsonResponse(
      request,
      { error: "Sign in with an email address to upgrade to Pro." },
      400,
    );
  }
  if (!getStripeKey()) {
    return jsonResponse(
      request,
      { error: "Billing is not configured yet." },
      503,
    );
  }

  try {
    const existing = await getBillingAccountForUser(user.id);
    const origin = request.headers.get("Origin");
    const returnBase = origin && ALLOWED_ORIGINS.has(origin)
      ? origin
      : "https://hi.rmmbr.net";

    const priceId = Deno.env.get("STRIPE_PRO_PRICE_ID")?.trim();
    const params: Record<string, string> = {
      mode: "subscription",
      "line_items[0][quantity]": "1",
      allow_promotion_codes: "true",
      client_reference_id: user.id,
      "metadata[app]": "rmmbr",
      "metadata[userId]": user.id,
      "subscription_data[metadata][app]": "rmmbr",
      "subscription_data[metadata][userId]": user.id,
      success_url:
        `${returnBase}/tokens?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${returnBase}/tokens?checkout=cancelled`,
    };

    if (existing?.stripeCustomerId) {
      params.customer = existing.stripeCustomerId;
    } else {
      params.customer_email = user.email;
    }

    if (priceId) {
      params["line_items[0][price]"] = priceId;
    } else {
      params["line_items[0][price_data][currency]"] = "usd";
      params["line_items[0][price_data][unit_amount]"] = "1900";
      params["line_items[0][price_data][recurring][interval]"] = "month";
      params["line_items[0][price_data][product_data][name]"] = "rmmbr Pro";
      params["line_items[0][price_data][product_data][description]"] =
        "1,000,000 cached requests/month, up to 1 MB per entry, 90-day max TTL";
    }

    const session = await stripePost("checkout/sessions", params);
    return jsonResponse(request, { url: session.url, sessionId: session.id });
  } catch (err) {
    const message = err instanceof Error
      ? err.message
      : "Could not start checkout";
    console.error("handleBillingCheckout error:", err);
    return jsonResponse(request, { error: message }, 500);
  }
};

export const handleBillingPortal = async (
  request: Request,
): Promise<Response> => {
  const user = await authenticatePortalUser(request);
  if (!user) return jsonResponse(request, { error: "Unauthorized" }, 401);

  try {
    let account = await getBillingAccountForUser(user.id);
    if (!account?.stripeCustomerId && getStripeKey()) {
      account = await syncUserBillingFromStripe(user, account);
    }
    if (!account?.stripeCustomerId) {
      return jsonResponse(
        request,
        { error: "No active billing profile found for this account." },
        404,
      );
    }

    const origin = request.headers.get("Origin");
    const returnBase = origin && ALLOWED_ORIGINS.has(origin)
      ? origin
      : "https://hi.rmmbr.net";

    const portal = await stripePost("billing_portal/sessions", {
      customer: account.stripeCustomerId,
      return_url: `${returnBase}/tokens`,
    });
    return jsonResponse(request, { url: portal.url });
  } catch (err) {
    const message = err instanceof Error
      ? err.message
      : "Could not open billing portal";
    console.error("handleBillingPortal error:", err);
    return jsonResponse(request, { error: message }, 500);
  }
};
