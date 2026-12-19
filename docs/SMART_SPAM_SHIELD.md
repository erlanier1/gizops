# Smart Spam Shield — Phase 2

## Behavior

- The public lead API applies screening to the free-text message independently of event fields, with tenant-specific catering selection checks for Zig's Kitchen.
- Confirmed honeypot submissions are discarded; suspicious content/invalid selections are retained with status `spam`, structured reason codes and no email or new-lead toast. Any manager with existing access can restore to `new`. Existing records are not reclassified.
- Repeated fingerprints of sufficiently long, previously auto-quarantined text are checked within a tenant. This is exact normalized matching, not AI or a fuzzy match. Only solicitation/promotion campaign fingerprints are retained; invalid fields alone do not train the filter. Manually marked leads are not automatically used as training examples; manual feedback can be evaluated separately.
- Client-supplied form timing is not proof of bot/human intent; fast legitimate autofill stays active. Account-scoped per-email and trusted Vercel IP limits, bounded request bytes and authenticated batch imports reduce abuse. Count-then-insert rate/duplicate checks are not atomic; production-grade high-volume protection should use an atomic shared rate limiter or edge firewall.
- Raw request bodies are no longer stored. Canonical contact/event fields are retained. Tokens/secrets are never stored.
- No database migration or paid AI is required. The existing status constraint, metadata and policies support this release.

## Staging and deployment

1. VERIFIED Dec 18, 2026: the live Zig's Kitchen form posts multipart FormData directly to `https://www.gizops.com/api/contact-leads?accountSlug=zigs-kitchen`; ACIRE posts JSON directly to the same API with its account slug in the body. Both display required consent. Neither supplies Turnstile tokens. The old Netlify and GitHub Zig's Kitchen snapshot is not the live website; the owner identified Network Solutions as the current host. Do not deploy the stale source over it. The regression suite now exercises both live request contracts using synthetic data and mocks.
2. Set a stable private `LEAD_SPAM_SALT` if not already set; changing it resets IP history. On Vercel, verify that trusted client-IP headers are platform-generated and not from an upstream shared proxy. If no trusted address is available the email limit still applies. Keep the optional CAPTCHA configuration blank initially.
3. If a provider uses signed webhooks or batch imports, coordinate a strong `LEAD_WEBHOOK_SECRET` and send it server-to-server as `x-gizops-lead-secret` (never embed it in client code). Batch imports always require it, including one-item batches. When configured, wrapped single submissions must be authenticated; existing unsigned flat website forms still go through screening.
4. Test real form submissions in a preview connected to a non-production database with notifications disabled or redirected to a test address. Verify the existing ACIRE contact form too, then verify spam quarantine, restoration, valid catering selections, no owner email/toast for spam, and tenant isolation.
5. For Turnstile, configure the website widget with action `contact_lead`, and send `cf-turnstile-response` or `turnstileToken` to the intake API. Configure the server-only `LEAD_TURNSTILE_SECRET` and `LEAD_TURNSTILE_HOSTS` (slug-to-hostnames JSON, e.g. `{"zigs-kitchen":["zigskitchen.com","www.zigskitchen.com"]}`). Enabling a tenant before the widget/forwarding integration is compatible will prevent that tenant's unsigned form submissions. Signed server-to-server webhooks do not require browser tokens; the ingress website or webhook provider must verify its own challenge. Preview test real site/secret keys; test keys may omit action/return example.com. Validate hostname/action, challenge replay/expiration, missing token, service outage and other tenants.
6. Review existing Spam records before deleting anything. Monitor new held leads and tune rules with human feedback. Do not treat a label as proof of fraud. Phase 3 should verify every public ingress, embed Turnstile, and evaluate least-privilege grants and atomic limits before enforcing CAPTCHA across tenants.

## Local regression checks

Run `node scripts/test-contact-intake.cjs` (Node 20+; the script starts a VM-module subprocess when needed). The test uses mocked Supabase, Resend and Turnstile; no production database writes or emails. A full Next build and the preview integration tests are separate deployment gates.
