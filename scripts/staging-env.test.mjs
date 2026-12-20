import assert from "node:assert/strict";
import test from "node:test";

import { LIVE_REF, STAGING_REF, stagingEnv } from "./staging-env.mjs";

const url = (ref) => `NEXT_PUBLIC_SUPABASE_URL=https://${ref}.supabase.co`;
const key = "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_test";

test("staging values are accepted and override every Supabase setting", () => {
  const env = stagingEnv(`${url(STAGING_REF)}\r\n${key}\r\nSUPABASE_SERVICE_ROLE_KEY=\r\n`);
  assert.equal(env.NEXT_PUBLIC_SUPABASE_URL, `https://${STAGING_REF}.supabase.co`);
  // Never empty: an empty value would let Next fall back to the live key.
  assert.equal(env.SUPABASE_SERVICE_ROLE_KEY, "staging-service-key-not-set");
});

test("the live project, an unknown project and a missing key are refused", () => {
  assert.throws(() => stagingEnv(`${url(LIVE_REF)}\n${key}`), /staging/);
  assert.throws(() => stagingEnv(`${url("someotherproject")}\n${key}`), /staging/);
  assert.throws(() => stagingEnv(""), /staging/);
  assert.throws(() => stagingEnv(url(STAGING_REF)), /publishable key/);
  assert.throws(() => stagingEnv(`${url(STAGING_REF)}\n${key}\nOTHER=${LIVE_REF}`), /live/);
});
