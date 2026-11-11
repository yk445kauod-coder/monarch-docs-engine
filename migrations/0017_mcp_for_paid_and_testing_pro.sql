-- 0017_mcp_for_paid_and_testing_pro.sql
--
-- Two changes while the product is still pre-launch:
--
-- 1. MCP moves from Agency-only to every paid plan. It is a core part of the
--    engine, not an agency-tier extra, so Free stays without it (the free tier
--    is for trying documents, not for wiring an agent) and Pro and Agency get
--    it.
--
-- 2. Every existing org is put on Pro so the whole system can be exercised
--    end to end before launch. `plan_expires_at` is cleared because `expirePlans`
--    would otherwise drop an org back to Free the next time it runs.
--
--    New sign-ups are handled in the API, gated by the `TESTING_ALL_PRO` var, so
--    that this can be switched off at launch with a config change and no code
--    edit. This migration is the one-time backfill for orgs that already exist.

-- ------------------------------------------------------------ MCP on paid

update plans set mcp_enabled = true  where id <> 'free';
update plans set mcp_enabled = false where id = 'free';

update plans
set tagline = 'للفرق الصغيرة — 300 مستند شهرياً + MCP'
where id = 'pro';

-- ------------------------------------------------------- everyone on Pro

update orgs
set plan            = 'pro',
    plan_started_at = coalesce(plan_started_at, now()),
    plan_expires_at = null
where plan <> 'pro';
