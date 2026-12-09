# Supabase Auth Korean email templates (dev)

This inventory is based on the previously prepared eight template types; exact current dashboard HTML is not verified/exported. Preserve the applied templates, not a reconstruction.

| Dashboard template | Source filename | Handling |
|---|---|---|
| Confirm sign up | signup.html | token_hash, type=signup |
| Invite user | invite.html | current account handler does not support invite; keep flow disabled until verified |
| Magic link or OTP | magic-link.html | current account handler does not support magiclink; keep flow disabled until verified |
| Change email address | email-change.html | token_hash, type=email_change; verify old/new confirmations |
| Reset password | recovery.html | token_hash, type=recovery |
| Reauthentication | reauthentication.html | OTP flow; do not treat it as an account-confirm link |
| Password changed | password-changed.html | security notification only |
| Email address changed | email-address-changed.html | security notification only |

## Import exact sources
1. In Supabase dev dashboard Authentication > Email Templates, copy each current HTML body exactly to its named file here and record its exact subject in subjects.json. Do not include rendered tokens, customer addresses, SMTP credentials, API keys or signing secrets.
2. Verify the confirmation/recovery/change templates use the literal Go template variables and HTML escaped ampersand in links, for example `{{ .SiteURL }}/auth/confirm/?token_hash={{ .TokenHash }}&amp;type=signup`. Validate all supported flows against current handler and allowlist; use no URL rewriting or tracking that breaks links.
3. Review source diff, commit via PR. Record the deployed revision and back up dashboard subjects and bodies before any approved change. Test using only a designated dev account. No production apply.
4. Security notifications must not contain tokens or credentials. Auth templates are separate from Worker service notifications and their outbox.

Current status: eight templates applied per user report; exact eight HTML bodies/subjects not available to this session. No placeholder HTML is marked as the source of truth.
