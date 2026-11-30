// The AUTH_MODE branch of the self-host preflight: per-mode required-variable
// checks. Split out of selfhost-preflight.ts to keep that file under the
// max-lines cap and checkAuthMode under the complexity cap.
import { AUTH_MODES } from "@/lib/auth-mode";
import {
  MIN_BETTER_AUTH_SECRET_LENGTH,
  isHttpsOrLocalhostUrl,
  isHttpsUrl,
  validateTeamDomain,
} from "@/shared/selfhost-checks";

// Same env-record shape the preflight builds from runtime env.
type EnvRecord = Record<string, string | undefined>;

// One setup-check row; mirrors selfhost-preflight's PreflightItem.
type PreflightItem = {
  key: string;
  name: string;
  level: "ok" | "info" | "warn" | "fail";
  message: string;
};

function get(env: EnvRecord, name: string): string | undefined {
  return env[name];
}

function checkAuthMode(env: EnvRecord, items: PreflightItem[]): void {
  const rawMode = get(env, "AUTH_MODE");

  if (rawMode && !(AUTH_MODES as readonly string[]).includes(rawMode)) {
    items.push({
      key: "auth",
      name: "AUTH_MODE",
      level: "fail",
      message: `"${rawMode}" is not a valid AUTH_MODE. Valid values: ${AUTH_MODES.join(", ")}.`,
    });
    return;
  }

  const mode = rawMode ?? "cloudflare_access";

  if (mode === "local_noauth") {
    items.push({
      key: "auth",
      name: "AUTH_MODE",
      level: "ok",
      message:
        "local_noauth — no auth, single admin user. Do not expose publicly without your own auth in front.",
    });
    return;
  }

  if (mode === "password") {
    const url = get(env, "BETTER_AUTH_URL");
    const secret = get(env, "BETTER_AUTH_SECRET");
    const missing = [
      url ? null : "BETTER_AUTH_URL",
      secret && secret.length >= MIN_BETTER_AUTH_SECRET_LENGTH
        ? null
        : `BETTER_AUTH_SECRET (at least ${MIN_BETTER_AUTH_SECRET_LENGTH} characters)`,
    ].filter(Boolean);
    items.push(
      missing.length
        ? {
            key: "auth",
            name: "AUTH_MODE",
            level: "fail",
            message: `password mode requires ${missing.join(" and ")}.`,
          }
        : {
            key: "auth",
            name: "AUTH_MODE",
            level: "ok",
            message:
              "password — email and password accounts; the first visitor creates the admin account and invitations add the rest",
          },
    );
    return;
  }

  if (mode === "everyapp") {
    // The gateway mints each identity for the Worker's name
    // (EVERYAPP_AUDIENCE); only local dev falls back to the app id.
    const audience =
      get(env, "EVERYAPP_AUDIENCE") ||
      (get(env, "EVERYAPP_DEV") && get(env, "EVERYAPP_APP_ID"));
    const deployed = get(env, "EVERYAPP_IDENTITY_PUBLIC_KEYS") && audience;
    items.push({
      key: "auth",
      name: "AUTH_MODE",
      level: deployed ? "ok" : "fail",
      message: deployed
        ? "everyapp — signed in through the Every App gateway"
        : "everyapp needs the gateway's identity keys and the Worker's name as EVERYAPP_AUDIENCE: deploy with `everyapp deploy`, or run `pnpm dev:everyapp` locally.",
    });
    return;
  }

  if (mode === "oauth") {
    // oauth mode (spec 016): the instance authenticates users against the
    // operator's own OpenID Connect IdP. Failures name the exact missing
    // variable so a half-configured switch never silently re-opens (or
    // bricks) the instance.
    const missing: string[] = [];
    for (const name of [
      "BETTER_AUTH_URL",
      "BETTER_AUTH_SECRET",
      "OAUTH_SIGNIN_ISSUER",
      "OAUTH_SIGNIN_CLIENT_ID",
      "OAUTH_SIGNIN_CLIENT_SECRET",
    ]) {
      if (!get(env, name)) missing.push(name);
    }
    const baseUrl = get(env, "BETTER_AUTH_URL");
    if (baseUrl && !isHttpsOrLocalhostUrl(baseUrl)) {
      missing.push("BETTER_AUTH_URL (must be https, or http://localhost)");
    }
    const issuer = get(env, "OAUTH_SIGNIN_ISSUER");
    if (issuer && !isHttpsUrl(issuer)) {
      missing.push("OAUTH_SIGNIN_ISSUER (must be https)");
    }
    const secret = get(env, "BETTER_AUTH_SECRET");
    if (secret && secret.length < MIN_BETTER_AUTH_SECRET_LENGTH) {
      missing.push(
        `BETTER_AUTH_SECRET (at least ${MIN_BETTER_AUTH_SECRET_LENGTH} characters)`,
      );
    }
    items.push(
      missing.length
        ? {
            key: "auth",
            name: "AUTH_MODE",
            level: "fail",
            message: `oauth mode requires ${missing.join(", ")}. See docs/SELF_HOSTING_DOCKER.md.`,
          }
        : {
            key: "auth",
            name: "AUTH_MODE",
            level: "ok",
            message: `oauth — OIDC sign-in via ${issuer}`,
          },
    );
    return;
  }

  if (mode === "hosted") {
    const missing = [
      "BETTER_AUTH_URL",
      "BETTER_AUTH_SECRET",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
    ].filter((name) => !get(env, name));
    items.push(
      missing.length
        ? {
            key: "auth",
            name: "AUTH_MODE",
            level: "fail",
            message: `hosted mode requires ${missing.join(", ")}.`,
          }
        : { key: "auth", name: "AUTH_MODE", level: "ok", message: "hosted" },
    );
    return;
  }

  // cloudflare_access (explicit or defaulted)
  const teamDomain = get(env, "TEAM_DOMAIN");
  const policyAud = get(env, "POLICY_AUD");
  const modeLabel = rawMode
    ? "cloudflare_access"
    : "cloudflare_access (default — AUTH_MODE is unset)";

  if (!teamDomain || !policyAud) {
    const missing = [
      teamDomain ? null : "TEAM_DOMAIN",
      policyAud ? null : "POLICY_AUD",
    ]
      .filter(Boolean)
      .join(" and ");
    items.push({
      key: "auth",
      name: "AUTH_MODE",
      level: "fail",
      message: `${modeLabel} requires ${missing}. See docs/SELF_HOSTING_CLOUDFLARE.md — or set AUTH_MODE=oauth for OAuth sign-in (docs/SELF_HOSTING_DOCKER.md), or AUTH_MODE=local_noauth for a private, no-auth deployment.`,
    });
    return;
  }

  const teamDomainResult = validateTeamDomain(teamDomain);
  if (!teamDomainResult.ok) {
    items.push({
      key: "auth",
      name: "TEAM_DOMAIN",
      level: "fail",
      message: teamDomainResult.message,
    });
    return;
  }

  items.push({
    key: "auth",
    name: "AUTH_MODE",
    level: "ok",
    message: modeLabel,
  });
}


export { checkAuthMode };
