// Prints total accounts payable for every organization the token can see.
import { readEnv } from "../lib/env.mjs";
import { ZohoBooks, allPayables } from "../lib/zoho.mjs";

const money = (n) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

try {
  const env = readEnv();
  const { organizations, failed } = await allPayables(await ZohoBooks.fromEnv(env), env.ZOHO_ORG_ID);
  console.table(organizations.map((o) => ({
    organization: o.name, currency: o.currency, "total payable": money(o.total),
    overdue: money(o.overdue), "open bills": o.bills.length, "unused credits": money(o.credits),
  })));
  const totals = {}; // per base currency: different currencies must not be added together
  for (const o of organizations) totals[o.currency] = (totals[o.currency] ?? 0) + o.total;
  for (const [currency, total] of Object.entries(totals)) console.log(`Total ${currency}: ${money(total)}`);
  if (failed.length) {
    console.error(`\nNOT included in the totals (${failed.length}):`);
    for (const f of failed) console.error(`- ${f.name} (${f.id}): ${f.error}`);
    process.exitCode = 1;
  }
} catch (e) {
  console.error(`Failed: ${e.message}`);
  process.exitCode = 1;
}
