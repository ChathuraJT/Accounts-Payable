// Minimal read-only Zoho Books client. One access token is shared by all organizations.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function requestToken(accountsUrl, params) {
  const res = await fetch(`${accountsUrl}/oauth/v2/token`, {
    method: "POST",
    body: new URLSearchParams(params),
  });
  const json = await res.json().catch(() => ({}));
  // Zoho can return HTTP 200 with an "error" field, so check the token itself.
  if (!json.access_token) {
    throw new Error(`Zoho token error: ${json.error ?? `HTTP ${res.status}`}`);
  }
  return json;
}

export class ZohoBooks {
  constructor(apiDomain, accessToken) {
    this.base = `${apiDomain}/books/v3`;
    this.token = accessToken;
  }

  static async fromEnv(env) {
    for (const key of ["ZOHO_ACCOUNTS_URL", "ZOHO_CLIENT_ID", "ZOHO_CLIENT_SECRET", "ZOHO_REFRESH_TOKEN"]) {
      if (!env[key]) throw new Error(`${key} is missing. Fill in .env, then sign in with Zoho on the dashboard.`);
    }
    const t = await requestToken(env.ZOHO_ACCOUNTS_URL, {
      grant_type: "refresh_token",
      client_id: env.ZOHO_CLIENT_ID,
      client_secret: env.ZOHO_CLIENT_SECRET,
      refresh_token: env.ZOHO_REFRESH_TOKEN,
    }).catch((e) => {
      if (!e.message.includes("invalid_code")) throw e;
      throw new Error("The saved sign-in does not work with this Client ID, or was cancelled. Click \"Change Zoho account\" to sign in again.");
    });
    return new ZohoBooks(t.api_domain ?? env.ZOHO_API_DOMAIN, t.access_token);
  }

  async get(path, params = {}) {
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(`${this.base}/${path}?${new URLSearchParams(params)}`, {
        headers: { Authorization: `Zoho-oauthtoken ${this.token}` },
      });
      const json = await res.json().catch(() => ({}));
      // Code 45 is the daily limit: waiting a minute will not help.
      if (res.status === 429 && json.code !== 45 && attempt < 3) {
        console.error("Rate limit reached, waiting 60 seconds...");
        await sleep(60_000);
        continue;
      }
      if (!res.ok || json.code !== 0) {
        throw new Error(`${path}: ${json.message ?? `HTTP ${res.status}`}`);
      }
      return json;
    }
  }

  async list(path, key, params) {
    const rows = [];
    for (let page = 1; ; page++) {
      const json = await this.get(path, { ...params, per_page: "200", page: String(page) });
      // A missing key must not look like "nothing owed".
      if (!Array.isArray(json[key])) throw new Error(`${path}: "${key}" missing from the response`);
      rows.push(...json[key]);
      if (!json.page_context?.has_more_page) return rows;
    }
  }

  async organizations() {
    return (await this.get("organizations")).organizations ?? [];
  }

  // Amount in the organization's base currency. Never assumes a rate of 1 for foreign currency.
  async #baseBalance(bill, org) {
    const balance = Number(bill.balance);
    if (bill.currency_code === org.currency_code) return balance;
    let rate = Number(bill.exchange_rate);
    if (!rate) {
      const json = await this.get(`bills/${bill.bill_id}`, { organization_id: org.organization_id });
      rate = Number(json.bill?.exchange_rate);
    }
    if (!rate) throw new Error(`No exchange rate for bill ${bill.bill_id}`);
    return balance * rate;
  }

  async payables(org) {
    const organization_id = org.organization_id;
    const bills = new Map(); // keyed by ID: the status filters may overlap
    for (const status of ["open", "overdue", "partially_paid"]) {
      for (const b of await this.list("bills", "bills", { organization_id, status })) {
        if (Number(b.balance) > 0) bills.set(b.bill_id, b);
      }
    }
    const today = new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local time
    let total = 0;
    let overdue = 0;
    const openBills = [];
    for (const b of bills.values()) {
      const amount = await this.#baseBalance(b, org);
      total += amount;
      if (b.due_date && b.due_date < today) overdue += amount;
      openBills.push({
        id: b.bill_id, number: b.bill_number, reference: b.reference_number,
        vendorId: b.vendor_id, vendor: b.vendor_name, date: b.date, dueDate: b.due_date,
        currency: b.currency_code, total: Number(b.total), balance: Number(b.balance),
        baseBalance: amount, // in the organization's currency
      });
    }
    // Zoho's own figure per vendor: vendor credits plus payments not yet applied to bills.
    let credits = 0;
    const vendors = [];
    for (const v of await this.list("contacts", "contacts", { organization_id, contact_type: "vendor" })) {
      const unused = Number(v.unused_credits_payable_amount_bcy);
      if (Number.isNaN(unused)) throw new Error("contacts: unused credits missing from the response");
      credits += unused;
      vendors.push({ id: v.contact_id, name: v.contact_name, credits: unused });
    }
    return { total, overdue, credits, bills: openBills, vendors };
  }
}

// One organization at a time. A failed organization is reported, never counted as zero.
// orgIds is ZOHO_ORG_ID from .env: comma-separated IDs, or empty for every organization.
export async function allPayables(zoho, orgIds = "") {
  const organizations = [];
  const failed = [];
  const wanted = orgIds.split(",").map((id) => id.trim()).filter(Boolean);
  const available = await zoho.organizations();
  for (const id of wanted) {
    if (!available.some((o) => o.organization_id === id)) {
      failed.push({ id, name: "Organization", error: "this Zoho sign-in has no access to it" });
    }
  }
  for (const org of available) {
    if (wanted.length && !wanted.includes(org.organization_id)) continue;
    const base = { id: org.organization_id, name: org.name, currency: org.currency_code };
    try {
      organizations.push({ ...base, ...(await zoho.payables(org)) });
    } catch (e) {
      failed.push({ ...base, error: e.message });
    }
  }
  return { organizations, failed, updatedAt: new Date().toISOString() };
}
