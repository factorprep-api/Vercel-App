# Shop / Payments / Entitlements — Audit & Regression Checklist

Audited at v1.14.2 (commit after b06cf19). Highest-stakes pathway: money and
access gating.

## 1. Pathway map

```
Paddle checkout (Shop.jsx, Paddle.js overlay, client token)
  -> Paddle -> transaction.completed / subscription.* events
  -> Edge Function paddle-webhook (Deno)
       HMAC-SHA256 signature verify (timing-safe)  [PADDLE_WEBHOOK_SECRET]
       idempotency: paddle_webhook_events (event id = key)
       handleTransaction: one_time -> lifetime; subscription -> active
       handleSubscription: renewals / cancels / past_due
       manual-fulfilment products: logged, admin fulfils
  -> user_entitlements (service role; clients SELECT-only)

data model
  shop_products (slug unique, fulfilment auto|manual, grants_pods[],
    grants_coach_role, athlete_guidance jsonb, archived_at, linked_program_id)
  shop_product_programs (bundle: many ordered programs, unique product+program)
  user_entitlements (unique athlete+product; status active|past_due|canceled|lifetime)

access
  fetchMyPods = granted (athlete_team_memberships.active_pods) UNION purchased
  (viewer_entitled_pods RPC: status in active/lifetime ONLY - past_due grants
  nothing). RLS prg_select: public OR owned OR viewer_has_active_assignment
  OR viewer_has_program_entitlement.

ADMIN (ManageShop, gated by is_shop_admin RPC)
  upsert products (onConflict slug), archive/restore (never hard-delete a
  product with purchases - guarded in UI + FK restrict), program bundles,
  grant/revoke entitlements (mirrors webhook cancel path incl. coach-role
  demotion only when no other coach-role entitlement remains), teams.
```

## 2. Findings & fixes

| # | Severity | Finding | Fix | Commit |
|---|----------|---------|-----|--------|
| W1 | high | webhook logged the event BEFORE processing; a fulfilment failure after logging was swallowed by the idempotency guard on Paddle's retry - paid purchase permanently unfulfilled | catch block deletes the event log row before returning 500, so the retry re-runs fulfilment | (this commit) |

Verified healthy: signature verification (timing-safe), idempotency design,
service-role-only entitlement writes, client SELECT-only RLS, archive-not-
delete UX matching the FK restrict, coach-role grant/revoke mirroring,
past_due excluded from pod access, bundle uniqueness, archived products keep
existing entitlements working.

## 3. Known residual risks (documented, accepted)

- If the rollback DELETE itself fails during a fulfilment error, the retry
  still hits the duplicate guard. Extremely unlikely; the louder failure mode
  (silent unfulfilled purchase) is fixed.
- Athlete matching on transaction.completed falls back to email when
  custom_data.athlete_id is absent - email changes in Paddle checkout could
  mis-attribute. custom_data carries the id from the checkout session.

## 4. Paddle go-live checklist (Paddle is NOT yet connected)

The webhook fix (W1) lives in the repo but is NOT deployed - Edge Functions
are hosted by Supabase, not Vercel, so a git push never deploys them. Deploy
as part of the Paddle connection setup:

1. supabase login (browser auth)
2. supabase functions deploy paddle-webhook
3. supabase secrets set PADDLE_WEBHOOK_SECRET=pdl_ntfset_...  (from Paddle)
4. Register the webhook URL in the Paddle dashboard:
   https://<project-ref>.supabase.co/functions/v1/paddle-webhook
   (select transaction.completed + subscription.* events)
5. Sandbox test purchase -> entitlement row appears -> pods unlock.
6. Replay/duplicate event -> no double grant.

Until then the old function version runs harmlessly - with Paddle
unconnected, no events ever reach it.

## 5. Regression test matrix

1. Buy a one-time product (sandbox) -> entitlement lifetime -> pods appear.
2. Buy a subscription -> active; cancel -> pods disappear; resubscribe -> back.
3. past_due -> pods hidden until payment resolves.
4. Coaching Kit -> role elevated to coach; revoke -> demoted ONLY if no other
   coach-role entitlement remains.
5. Delete product with purchases -> blocked; archive -> shop hides it,
   buyers keep access; restore works.
6. Program bundle: order programs, guidance on product only; athlete next-
   program card advances by sort_order.
7. Builder save of a program referenced by a live product -> warning shown.
8. Webhook replay of a processed event id -> duplicate, no double grant.
