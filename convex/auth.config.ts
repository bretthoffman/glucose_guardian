/**
 * Identity providers Convex will trust (see PREBUILD_PLAN_01 §3).
 *
 * `domain` is the Clerk instance's Frontend API URL; Convex fetches its public JWKS from there to
 * verify every incoming token, which is why no Clerk SECRET key is needed anywhere in this project.
 * `applicationID` must match the name of the JWT template configured in the Clerk dashboard — it has
 * to be literally "convex", and the app requests tokens with `getToken({ template: "convex" })`.
 *
 * Set `CLERK_JWT_ISSUER_DOMAIN` per deployment (Convex dashboard / `npx convex env set`):
 *   development instance → https://next-osprey-15.clerk.accounts.dev
 *   production instance  → https://clerk.<your-domain> (requires a domain + DNS, see the plan)
 *
 * Kept as an env var rather than hard-coded so the same code serves both instances, and so swapping
 * dev → production Clerk before shipping is a config change with no redeploy of app code.
 *
 * DUAL-ISSUER WINDOW (Phase 7, SECURITY_REMEDIATION_PLAN.md): during the dev→production Clerk
 * migration BOTH instances must be trusted at once — app bundles still carrying the pk_test key
 * keep signing in against dev while updated bundles use production. Set
 * `CLERK_JWT_ISSUER_DOMAIN_PROD` to add the production issuer alongside the current one; once
 * old-bundle traffic is gone (decision D5b), move the production URL into
 * `CLERK_JWT_ISSUER_DOMAIN` and unset the second variable.
 */
// NOTE: Convex refuses to deploy if an env var referenced here is unset, so the second
// provider cannot ship dormant. At flip time (CLERK_PROD_MIGRATION.md step 4): set
// CLERK_JWT_ISSUER_DOMAIN_PROD, add this entry below, and deploy:
//   { domain: process.env.CLERK_JWT_ISSUER_DOMAIN_PROD!, applicationID: "convex" },
export default {
  providers: [
    {
      domain: process.env.CLERK_JWT_ISSUER_DOMAIN!,
      applicationID: "convex",
    },
  ],
};
