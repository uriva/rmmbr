import { useCallback, useEffect, useMemo, useState } from "react";
import { id } from "@instantdb/react";
import {
  ArrowLeft,
  Copy,
  CreditCard,
  KeyRound,
  LogOut,
  RefreshCw,
  Shield,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "@/components/ui/toast";
import { hasInstantAppId, instantAppId, instantDb } from "@/lib/instant";
import { RMMBR_API_URL } from "@/lib/links";
import {
  generateServiceToken,
  sha256Hex,
  tokenPrefix,
} from "@/lib/serviceTokens";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type ServiceToken = {
  id: string;
  label?: string;
  tokenPrefix?: string;
  status?: string;
  createdAt?: string | number;
  expiresAt?: string | number;
  revokedAt?: string | number;
};

type BillingStatus = {
  plan: "free" | "pro" | "unlimited";
  limits: {
    monthlyRequests: number;
    maxEntryBytes: number;
    priceUsd: number;
  };
  usage: {
    monthlyRequests: number;
    month: string;
  };
  subscriptionStatus: string | null;
  currentPeriodEnd: string | null;
  hasStripeCustomer: boolean;
  billingEnabled: boolean;
};

const formatDate = (value?: string | number | null) => {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Invalid date";
  return date.toLocaleString();
};

const formatBytes = (bytes: number) => {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
};

const isRevoked = (token: ServiceToken) =>
  token.status === "revoked" || Boolean(token.revokedAt);

const isExpired = (token: ServiceToken) => {
  if (!token.expiresAt) return false;
  const expiry = new Date(token.expiresAt).getTime();
  if (Number.isNaN(expiry)) return false;
  return expiry <= Date.now();
};

const Tokens = () => {
  const auth = instantDb.useAuth();
  const user = auth.user;

  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [magicCodeSent, setMagicCodeSent] = useState(false);
  const [isSendingCode, setIsSendingCode] = useState(false);
  const [isVerifyingCode, setIsVerifyingCode] = useState(false);

  const [label, setLabel] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("90");
  const [isCreatingToken, setIsCreatingToken] = useState(false);
  const [lastRawToken, setLastRawToken] = useState<string | null>(null);

  const [billing, setBilling] = useState<BillingStatus | null>(null);
  const [isLoadingBilling, setIsLoadingBilling] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [isStartingCheckout, setIsStartingCheckout] = useState(false);
  const [isOpeningPortal, setIsOpeningPortal] = useState(false);

  const { data, error: tokenError, isLoading: isLoadingTokens } = instantDb
    .useQuery(
      user
        ? {
          serviceTokens: {
            $: {
              order: {
                createdAt: "desc",
              },
            },
          },
        }
        : null,
    );

  const tokens = useMemo(
    () => ((data?.serviceTokens || []) as ServiceToken[]),
    [data?.serviceTokens],
  );

  const userRefreshToken = user?.refresh_token || "";

  const fetchBillingStatus = useCallback(async (syncSessionId?: string) => {
    if (!userRefreshToken) return;
    setIsLoadingBilling(true);
    setBillingError(null);
    try {
      const endpoint = syncSessionId ? "/billing/sync" : "/billing/status";
      const res = await fetch(`${RMMBR_API_URL}${endpoint}`, {
        method: syncSessionId ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${userRefreshToken}`,
          ...(syncSessionId ? { "Content-Type": "application/json" } : {}),
        },
        ...(syncSessionId
          ? { body: JSON.stringify({ sessionId: syncSessionId }) }
          : {}),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload?.error || "Could not load billing status.");
      }
      setBilling(payload as BillingStatus);
      if (syncSessionId && payload.plan === "pro") {
        toast.success("Pro plan activated! Your higher limits are live.");
      }
    } catch (err) {
      const msg = err instanceof Error
        ? err.message
        : "Could not load plan status.";
      setBillingError(msg);
      if (syncSessionId) toast.error(msg);
    } finally {
      setIsLoadingBilling(false);
    }
  }, [userRefreshToken]);

  useEffect(() => {
    if (!userRefreshToken) {
      setBilling(null);
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const checkout = params.get("checkout");
    const sessionId = params.get("session_id") || undefined;

    if (checkout === "success") {
      window.history.replaceState({}, "", window.location.pathname);
      void fetchBillingStatus(sessionId);
    } else if (checkout === "cancelled") {
      window.history.replaceState({}, "", window.location.pathname);
      toast.error("Checkout cancelled.");
      void fetchBillingStatus();
    } else {
      void fetchBillingStatus();
    }
  }, [userRefreshToken, fetchBillingStatus]);

  const handleUpgrade = async () => {
    if (!userRefreshToken) return;
    setIsStartingCheckout(true);
    try {
      const res = await fetch(`${RMMBR_API_URL}/billing/checkout`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${userRefreshToken}`,
        },
      });
      const payload = await res.json();
      if (!res.ok || !payload?.url) {
        throw new Error(payload?.error || "Could not start checkout.");
      }
      window.location.href = payload.url;
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not start checkout.",
      );
      setIsStartingCheckout(false);
    }
  };

  const handleManageBilling = async () => {
    if (!userRefreshToken) return;
    setIsOpeningPortal(true);
    try {
      const res = await fetch(`${RMMBR_API_URL}/billing/portal`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${userRefreshToken}`,
        },
      });
      const payload = await res.json();
      if (!res.ok || !payload?.url) {
        throw new Error(payload?.error || "Could not open billing portal.");
      }
      window.location.href = payload.url;
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not open billing portal.",
      );
      setIsOpeningPortal(false);
    }
  };

  const handleSendMagicCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!email.trim()) {
      toast.error("Enter an email address first.");
      return;
    }
    setIsSendingCode(true);
    try {
      await instantDb.auth.sendMagicCode({ email: email.trim() });
      setMagicCodeSent(true);
      toast.success("Magic code sent. Check your inbox.");
    } catch (err) {
      console.error(err);
      toast.error("Could not send magic code.");
    } finally {
      setIsSendingCode(false);
    }
  };

  const handleVerifyMagicCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!email.trim() || !code.trim()) {
      toast.error("Enter both email and code.");
      return;
    }
    setIsVerifyingCode(true);
    try {
      await instantDb.auth.signInWithMagicCode({
        email: email.trim(),
        code: code.trim(),
      });
      setCode("");
      toast.success("Signed in.");
    } catch (err) {
      console.error(err);
      toast.error("Invalid or expired code.");
    } finally {
      setIsVerifyingCode(false);
    }
  };

  const handleCreateToken = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!user) return;
    if (!label.trim()) {
      toast.error("Token name is required.");
      return;
    }
    setIsCreatingToken(true);
    try {
      const rawToken = generateServiceToken();
      const tokenHash = await sha256Hex(rawToken);
      const tokenId = id();
      const days = Number.parseInt(expiresInDays, 10);
      const expiresAt = Number.isFinite(days) && days > 0
        ? new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
        : undefined;

      await instantDb.transact([
        instantDb.tx.serviceTokens[tokenId].update({
          tokenHash,
          tokenPrefix: tokenPrefix(rawToken),
          label: label.trim(),
          status: "active",
          createdAt: new Date().toISOString(),
          expiresAt,
        }),
        instantDb.tx.serviceTokens[tokenId].link({ $user: user.id }),
      ]);

      setLabel("");
      setLastRawToken(rawToken);
      toast.success("Service token created.");
    } catch (err) {
      console.error(err);
      toast.error("Could not create token.");
    } finally {
      setIsCreatingToken(false);
    }
  };

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("Copied to clipboard.");
    } catch {
      toast.error("Copy failed.");
    }
  };

  const handleRevoke = async (token: ServiceToken) => {
    try {
      await instantDb.transact(
        instantDb.tx.serviceTokens[token.id].update({
          status: "revoked",
          revokedAt: new Date().toISOString(),
        }),
      );
      toast.success("Token revoked.");
    } catch (err) {
      console.error(err);
      toast.error("Could not revoke token.");
    }
  };

  const handleDelete = async (token: ServiceToken) => {
    try {
      await instantDb.transact(instantDb.tx.serviceTokens[token.id].delete());
      toast.success("Token deleted.");
    } catch (err) {
      console.error(err);
      toast.error("Could not delete token.");
    }
  };

  if (!hasInstantAppId) {
    return (
      <main className="min-h-screen bg-background p-6 md:p-10">
        <div className="mx-auto max-w-2xl">
          <Card>
            <CardHeader>
              <CardTitle>Instant app id missing</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-muted-foreground">
              <p>
                Add <code>VITE_INSTANT_APP_ID</code> to{" "}
                <code>landing-page/.env.local</code>.
              </p>
              <p>
                This page creates token hashes in InstantDB, which your server
                uses for auth verification.
              </p>
              <p>Current value: {instantAppId || "(empty)"}</p>
            </CardContent>
          </Card>
        </div>
      </main>
    );
  }

  const usagePercent = billing && billing.plan !== "unlimited"
    ? Math.min(
      100,
      Math.round(
        (billing.usage.monthlyRequests / billing.limits.monthlyRequests) * 100,
      ),
    )
    : 0;

  return (
    <main className="min-h-screen bg-background">
      <section className="mx-auto max-w-5xl p-6 md:p-10 space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <a
              href="/"
              className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-rmmbr-400 transition-colors mb-2"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to rmmbr
            </a>
            <h1 className="text-3xl font-bold text-foreground">
              Dashboard & Service Tokens
            </h1>
            <p className="text-muted-foreground mt-1">
              Manage your plan, usage, and API tokens for{" "}
              <code className="text-foreground">https://rmmbr.net</code>.
            </p>
          </div>
          {user && (
            <div className="flex items-center gap-3">
              {user.email && (
                <span className="text-sm text-muted-foreground hidden sm:inline">
                  {user.email}
                </span>
              )}
              <Button
                variant="outline"
                onClick={() => instantDb.auth.signOut()}
              >
                <LogOut className="mr-2 h-4 w-4" />
                Sign out
              </Button>
            </div>
          )}
        </header>

        {auth.isLoading && (
          <Card>
            <CardContent className="py-6 text-muted-foreground">
              Checking session...
            </CardContent>
          </Card>
        )}

        {!auth.isLoading && !user && (
          <Card>
            <CardHeader>
              <CardTitle>Sign in to manage tokens & billing</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={handleSendMagicCode} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <Button type="submit" disabled={isSendingCode}>
                  {isSendingCode ? "Sending..." : "Send magic code"}
                </Button>
              </form>

              {magicCodeSent && (
                <form
                  onSubmit={handleVerifyMagicCode}
                  className="rounded-lg border p-4 space-y-3"
                >
                  <Label htmlFor="code">6-digit code</Label>
                  <Input
                    id="code"
                    placeholder="123456"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />
                  <Button type="submit" disabled={isVerifyingCode}>
                    {isVerifyingCode ? "Verifying..." : "Verify and sign in"}
                  </Button>
                </form>
              )}

              {auth.error && (
                <p className="text-sm text-destructive">
                  {String(auth.error.message)}
                </p>
              )}
            </CardContent>
          </Card>
        )}

        {user && (
          <>
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <CardTitle className="flex items-center gap-2">
                    <Sparkles className="h-5 w-5 text-rmmbr-400" />
                    Plan & Usage
                  </CardTitle>
                  {billing && (
                    <Badge
                      variant={billing.plan === "free"
                        ? "secondary"
                        : "default"}
                    >
                      {billing.plan === "pro"
                        ? "Pro ($19/mo)"
                        : billing.plan === "unlimited"
                        ? "Unlimited"
                        : "Free"}
                    </Badge>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => fetchBillingStatus()}
                  disabled={isLoadingBilling}
                >
                  <RefreshCw
                    className={`h-4 w-4 ${
                      isLoadingBilling ? "animate-spin" : ""
                    }`}
                  />
                  Refresh
                </Button>
              </CardHeader>
              <CardContent className="space-y-4">
                {billingError && (
                  <p className="text-sm text-destructive">{billingError}</p>
                )}

                {billing && (
                  <>
                    <div className="grid gap-4 md:grid-cols-3 text-sm">
                      <div className="rounded-lg border bg-muted/40 p-3">
                        <div className="text-muted-foreground">
                          Requests ({billing.usage.month})
                        </div>
                        <div className="text-lg font-semibold text-foreground mt-1">
                          {billing.usage.monthlyRequests.toLocaleString()}
                          {billing.plan !== "unlimited" && (
                            <span className="text-sm font-normal text-muted-foreground">
                              {" "}
                              / {billing.limits.monthlyRequests.toLocaleString()}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="rounded-lg border bg-muted/40 p-3">
                        <div className="text-muted-foreground">
                          Max entry size
                        </div>
                        <div className="text-lg font-semibold text-foreground mt-1">
                          {formatBytes(billing.limits.maxEntryBytes)}
                        </div>
                      </div>
                      <div className="rounded-lg border bg-muted/40 p-3">
                        <div className="text-muted-foreground">
                          {billing.plan === "pro"
                            ? "Current period ends"
                            : "Upgrade available"}
                        </div>
                        <div className="text-sm font-medium text-foreground mt-1.5">
                          {billing.plan === "pro"
                            ? formatDate(billing.currentPeriodEnd)
                            : "Pro: 1M req/mo · 1 MB entries"}
                        </div>
                      </div>
                    </div>

                    {billing.plan !== "unlimited" && (
                      <div className="space-y-1.5">
                        <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                          <div
                            className="h-full bg-rmmbr-500 transition-all"
                            style={{ width: `${usagePercent}%` }}
                          />
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {usagePercent}% of monthly request quota used
                        </p>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-3">
                      {billing.plan === "free" && billing.billingEnabled && (
                        <Button
                          onClick={handleUpgrade}
                          disabled={isStartingCheckout}
                        >
                          <CreditCard className="h-4 w-4" />
                          {isStartingCheckout
                            ? "Redirecting to Stripe..."
                            : "Upgrade to Pro — $19/mo"}
                        </Button>
                      )}
                      {billing.hasStripeCustomer && (
                        <Button
                          variant="outline"
                          onClick={handleManageBilling}
                          disabled={isOpeningPortal}
                        >
                          {isOpeningPortal
                            ? "Opening portal..."
                            : "Manage billing"}
                        </Button>
                      )}
                    </div>
                  </>
                )}

                {!billing && isLoadingBilling && (
                  <p className="text-sm text-muted-foreground">
                    Loading plan & usage...
                  </p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <KeyRound className="h-5 w-5" />
                  Create a new service token
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form
                  onSubmit={handleCreateToken}
                  className="grid gap-4 md:grid-cols-3"
                >
                  <div className="space-y-2 md:col-span-2">
                    <Label htmlFor="token-label">Token name</Label>
                    <Input
                      id="token-label"
                      placeholder="Production worker"
                      value={label}
                      onChange={(e) => setLabel(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="expiry-days">
                      Expire after (days, blank = never)
                    </Label>
                    <Input
                      id="expiry-days"
                      value={expiresInDays}
                      onChange={(e) => setExpiresInDays(e.target.value)}
                    />
                  </div>
                  <div className="md:col-span-3 flex flex-wrap gap-3">
                    <Button type="submit" disabled={isCreatingToken}>
                      {isCreatingToken ? "Creating..." : "Create token"}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            {lastRawToken && (
              <Card className="border-amber-500/40">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-amber-500">
                    <Shield className="h-5 w-5" />
                    Copy this token now
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <p className="text-sm text-muted-foreground">
                    This is the only time the raw token is shown. We only store
                    its SHA-256 hash.
                  </p>
                  <div className="rounded-md border bg-muted/30 px-3 py-2 font-mono text-sm break-all">
                    {lastRawToken}
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <Button
                      variant="outline"
                      onClick={() => handleCopy(lastRawToken)}
                    >
                      <Copy className="h-4 w-4" />
                      Copy token
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() =>
                        handleCopy(
                          `curl -X POST ${RMMBR_API_URL}/ -H "Authorization: Bearer ${lastRawToken}" -H "Content-Type: application/json" -d '{"method":"kv:set","params":{"cacheId":"demo","key":"hello","value":"world","ttl":3600}}'`,
                        )}
                    >
                      <Copy className="h-4 w-4" />
                      Copy quick curl test
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader>
                <CardTitle>Your tokens</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {isLoadingTokens && (
                  <p className="text-sm text-muted-foreground">
                    Loading tokens...
                  </p>
                )}
                {tokenError && (
                  <p className="text-sm text-destructive">
                    {String(tokenError.message)}
                  </p>
                )}
                {!isLoadingTokens && tokens.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    No tokens yet. Create one above.
                  </p>
                )}

                {tokens.map((token) => {
                  const revoked = isRevoked(token);
                  const expired = isExpired(token);
                  const state = revoked
                    ? "revoked"
                    : expired
                    ? "expired"
                    : "active";

                  return (
                    <div
                      key={token.id}
                      className="rounded-lg border p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p className="font-medium text-foreground">
                            {token.label || "Unnamed token"}
                          </p>
                          <p className="text-xs text-muted-foreground font-mono">
                            {token.tokenPrefix || "(no prefix)"}...
                          </p>
                        </div>
                        <Badge
                          variant={state === "active" ? "default" : "secondary"}
                        >
                          {state}
                        </Badge>
                      </div>

                      <div className="grid gap-2 text-sm text-muted-foreground md:grid-cols-3">
                        <p>Created: {formatDate(token.createdAt)}</p>
                        <p>Expires: {formatDate(token.expiresAt)}</p>
                        <p>Revoked: {formatDate(token.revokedAt)}</p>
                      </div>

                      <div className="flex flex-wrap gap-3">
                        {!revoked && (
                          <Button
                            variant="outline"
                            onClick={() => handleRevoke(token)}
                          >
                            Revoke
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          className="text-destructive hover:text-destructive"
                          onClick={() => handleDelete(token)}
                        >
                          <Trash2 className="h-4 w-4" />
                          Delete
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          </>
        )}
      </section>
    </main>
  );
};

export default Tokens;
