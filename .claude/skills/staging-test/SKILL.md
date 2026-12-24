---
name: staging-test
description: Test an update on a staging database before applying or migrating it to live. Use when asked to test, verify, release or deploy an update, or to set up staging for a system that has a staging and a live database.
---

# Test on staging, then release to live

Every system has two databases: **staging** (testing) and **live** (real data).
Order: build → test on staging → get approval → migrate live → deploy → check.

## Rules
- Never write test data or try a migration on live. Reading live is fine.
- Ask before: restoring or creating a project, applying to staging for the first
  time, changing staging accounts or passwords, and applying anything to live.
- Never print passwords, keys or connection strings. The user puts them in the
  gitignored env file, not in chat.
- Keep test scripts, temp files, caches, installed test tools and browser
  profiles on the D: drive (`D:\Temp\<project>-testing`). Set `TEMP`, `TMP` and
  `npm_config_cache` there first.
- Report only what actually ran. Say what was not tested.

## 0. New system setup (once)
- Create `<app>` (live) and `<app>-staging` projects. Save both database passwords.
- Every database change is a migration file in the repo. No dashboard table edits.
- The local app uses staging keys. Only the hosting service holds live keys.
- Seed staging with fake data and one test account per role.

## 1. Before testing
1. Write down both project refs and confirm which one each env value points to.
2. Run tests, type check, lint and build. Note any failures that existed before.
3. Compare applied migrations on staging and live. Compare names as well as
   versions; the histories can differ.

## 2. Bring staging up to date
- Clean history: link the CLI to **staging** and run `supabase db push`.
- Drifted history: do not use `db push`. Apply only the missing files, in order,
  to staging. For many or large files, use a temporary script that reads
  `STAGING_DB_URL` (Session pooler, port 5432) and:
  - refuses to run unless the address contains the staging ref;
  - records each success in `supabase_migrations.schema_migrations`;
  - stops at the first error and names the file;
  - runs `alter type ... add value` on its own before the rest of the file.
- Warn that catching up can change or delete old staging data.

## 3. Test database rules
On staging, inside one transaction that is rolled back:
- Act as each role: `set local role authenticated` and
  `set_config('request.jwt.claims', '{"sub":"<user id>","role":"authenticated"}', true)`.
- Check what succeeds, **and what must be refused** (wrong role, bad input,
  repeated action, stale data, signed-out visitor).
- Check who can and cannot read each record.

## 4. Test in the browser
- Start the app with staging values as process environment variables, so the env
  file keeps its values. Give the live service key a dummy value.
- Block and count any browser request to the live project ref. It must be zero.
- Drive the real screens as each role. Check saved results, not only messages.
- Open generated files (PDF, export) and look at them.
- Check the old features the change could affect.
- When a check fails, look at the screenshot first: decide whether the app or the
  test script is wrong. Never weaken a check to make it pass.

## 5. Release to live (only after approval)
1. Confirm what will be applied and that the user can deploy right after.
2. Apply only the new migration files to live, then deploy the code. State what
   breaks in between.
3. Check the live site without creating test records.
4. Keep a rollback step ready: what to restore, and what data stays.

## 6. Clean up and report
Stop servers you started. Delete temporary caches. Tell the user:
- each check with its pass and fail count;
- what was not tested;
- what was left on staging (accounts, passwords, records) and where files are;
- that live is unchanged, or exactly what changed.

## This project: huswell-tracker
- Live: `huswell-tracker`, ref `erkechsvdygwqrndudeb`. `.env.local` points here.
- Staging: `huswell-tracker-staging`, ref `blyufqomohnbetidkdft`. It pauses when
  unused on the Free plan; ask before restoring it.
- Staging values, including `STAGING_DB_URL`, are in `.env.staging.local`
  (gitignored). Its service role key may be blank; user management cannot be
  tested until the user pastes it.
- Code checks: `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`.
- App on staging: `npm run dev:staging` (http://localhost:3100). It refuses any
  project other than staging.
- **Do not use `supabase db push`.** Migration history differs from the files.
- Staging structure was matched to live on 2026-12-19, including objects no
  migration file creates. Compare again if live was changed by hand since.
- D: folder for test files: `D:\Temp\huswell-testing`. One login per role is
  listed in `test-accounts.txt` there. `migrate.mjs` applies missing migrations
  to staging, `rules.mjs` tests database rules, `ui.mjs` clicks through the app
  (the last two cover printing; extend them for other features).
- Super Admin lands on `/super-admin`; the CRM screens are reached via `/finance`.
