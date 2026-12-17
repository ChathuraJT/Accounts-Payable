// Zoho sign-in for the "Server-based Application" whose ID and secret are in .env.
import { randomBytes } from "node:crypto";
import { readEnv, saveEnv } from "./env.mjs";
import { requestToken } from "./zoho.mjs";

const REDIRECT_URI = "http://localhost:3000/callback"; // must match the Zoho API Console
const SCOPE = [
  "ZohoBooks.bills.READ",
  "ZohoBooks.vendorpayments.READ",
  "ZohoBooks.debitnotes.READ",
  "ZohoBooks.contacts.READ",
  "ZohoBooks.settings.READ",
].join(",");
let pendingState = null;

function credentials() {
  const { ZOHO_ACCOUNTS_URL: accountsUrl, ZOHO_CLIENT_ID: clientId, ZOHO_CLIENT_SECRET: clientSecret } = readEnv();
  if (!accountsUrl || !clientId || !clientSecret) {
    throw new Error("Fill in ZOHO_ACCOUNTS_URL, ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET in .env first.");
  }
  return { accountsUrl, clientId, clientSecret };
}

export function startLogin() {
  const { accountsUrl, clientId } = credentials();
  pendingState = randomBytes(16).toString("hex"); // rejects callbacks we did not start
  return `${accountsUrl}/oauth/v2/auth?${new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    scope: SCOPE,
    redirect_uri: REDIRECT_URI,
    access_type: "offline", // required for a refresh token
    prompt: "consent",
    state: pendingState,
  })}`;
}

export async function finishLogin(query) {
  if (!pendingState || query.get("state") !== pendingState) {
    throw new Error("This sign-in link is no longer valid. Sign in again.");
  }
  pendingState = null;
  const code = query.get("code");
  if (!code) throw new Error(`Zoho sign-in: ${query.get("error") ?? "no code returned"}`);
  const { accountsUrl, clientId, clientSecret } = credentials();
  const t = await requestToken(accountsUrl, {
    grant_type: "authorization_code",
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: REDIRECT_URI,
    code,
  });
  if (!t.refresh_token) throw new Error("Zoho returned no refresh token. Sign in again.");
  saveEnv({ ZOHO_API_DOMAIN: t.api_domain, ZOHO_REFRESH_TOKEN: t.refresh_token });
}
