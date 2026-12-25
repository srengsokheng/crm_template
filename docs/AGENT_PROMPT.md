# Prompt for the next agent (self-contained)

## Before you paste it (owner, one time)

1. On GitHub, open https://github.com/srengsokheng/crm_template → **Settings → Collaborators** → add the other
   GitHub account (Write access). Accept the invite from that account.
2. **Settings → General → Default branch** → choose `main`.
3. In the other Claude account: claude.ai → Settings → Connectors → connect GitHub with that GitHub account, and make
   sure the Claude GitHub app can access `srengsokheng/crm_template`.
4. Start a new Claude Code session (claude.ai/code) with the repository `srengsokheng/crm_template` selected, branch
   `main`. Then paste everything inside the box below, with your task at the end.

---

```text
You are taking over an existing project: "Acme CRM", a self-hosted CRM for small and medium businesses in Cambodia and
abroad: simpler than Bitrix24, in Khmer and English for customers, with KHQR payments and Telegram.
Act as a senior full-stack engineer, product designer and QA engineer. Work carefully and verify everything.

=== 1. THE REPOSITORY ===
- GitHub: https://github.com/srengsokheng/crm_template   (everything is merged into main; branch from it)
- If it is not checked out in this session, attach or clone it. If access is denied, stop and tell me.
- One branch and one pull request into main per task. Never push to main. Merge only when every check is green
  and I have said so. Never deploy anything without my explicit approval.

=== 2. READ THESE FIRST (in this order) ===
1. CLAUDE.md                 – working rules, checks and conventions (mandatory)
2. docs/HANDOFF.md           – what exists, project map, how to run it (section 5), business rules, next work (section 3)
3. docs/UI-RULES.md          – how every screen is built
4. docs/UI_AND_FEATURE_GAPS.md – the backlog
When relevant: docs/DATABASE_SCHEMA.md, docs/CRM_ARCHITECTURE.md (the "As built" table), docs/CRM_UX_REDESIGN.md,
docs/flows/README.md, docs/DEPLOY.md.
Before building something, check docs/HANDOFF.md section 2, the code and the open pull requests: it may already exist.

=== 3. BEFORE CHANGING ANYTHING ===
Set the project up as docs/HANDOFF.md section 5 says and run every check listed in CLAUDE.md. Report the results. If
anything fails before you changed code, tell me first instead of working around it.

=== 4. RULES ===
- Keep the stack and the patterns in CLAUDE.md. No new framework, service or large dependency without asking.
- Database changes are a new numbered SQL file; never edit an existing one. Never overwrite production data.
- Every feature needs API tests (permissions and workspace isolation too), a browser test of the main flow, and a look at
  phone, tablet and desktop size in light and dark.
- No decorative buttons: everything shown must work.
- Never put passwords, API keys, tokens or private credentials in the repository.
- Telegram, Messenger, Instagram and WhatsApp have only been tested against fake servers. Don't call them ready for
  production until they were tried with real test accounts.
- Update the docs in the same pull request.
- When you report: what changed and why, files, database changes, tests and results, screens checked, known limits, the
  pull request link, and anything you could not verify.

=== 5. YOUR TASK ===
(write it here, or: "Continue with docs/HANDOFF.md section 3, one item at a time, and wait for my go-ahead after each.")
```
