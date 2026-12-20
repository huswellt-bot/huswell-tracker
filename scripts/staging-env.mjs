// Reads .env.staging.local and refuses anything that is not the staging project.
export const LIVE_REF = "erkechsvdygwqrndudeb";
export const STAGING_REF = "blyufqomohnbetidkdft";

export function stagingEnv(fileText) {
  const values = Object.fromEntries(
    fileText
      .split(/\r?\n/)
      .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
      .filter(Boolean)
      .map(([, name, value]) => [name, value.replace(/^["']|["']$/g, "")]),
  );
  if (fileText.includes(LIVE_REF)) {
    throw new Error("Refused: .env.staging.local mentions the live project.");
  }
  if (values.NEXT_PUBLIC_SUPABASE_URL !== `https://${STAGING_REF}.supabase.co`) {
    throw new Error("Refused: NEXT_PUBLIC_SUPABASE_URL in .env.staging.local is not the staging project.");
  }
  if (!values.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error("Add the staging publishable key to .env.staging.local.");
  }
  return {
    ...values,
    // Set even when blank, so the live key in .env.local is never picked up.
    SUPABASE_SERVICE_ROLE_KEY: values.SUPABASE_SERVICE_ROLE_KEY || "staging-service-key-not-set",
  };
}
