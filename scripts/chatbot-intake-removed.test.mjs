import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const path = (relative) => new URL(relative, import.meta.url);

test("the retired chatbot lead intake stays removed", () => {
  assert.equal(existsSync(path("../app/api/integrations/chatbot")), false);
  assert.doesNotMatch(
    readFileSync(path("../supabase/README.md"), "utf8"),
    /CHATBOT_LEAD_|api\/integrations\/chatbot/,
  );
});
