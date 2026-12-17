// Everything on screen comes from one request to /api/payables. Only display choices are stored.
const $ = (id) => document.getElementById(id);
const PAGE_SIZE = 100;
const loginError = new URLSearchParams(location.search).get("error");
if (loginError) history.replaceState(null, "", "/" + location.hash);

let data = null;
let bills = []; // every open bill, with its organization attached
let query = "";
let currency = ""; // chosen on Home when organizations use several currencies
let shown = PAGE_SIZE;
const sort = { bills: ["dueDate", 1], vendors: ["payable", -1] };

// ---------- helpers ----------
// Text is always set as text, never as HTML: names come from Zoho.
function h(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k === "onclick") e.addEventListener("click", v);
    else if (k === "width") e.style.width = v;
    else e.setAttribute(k, v);
  }
  e.append(...children.flat(2).filter((c) => c !== null && c !== undefined && c !== false));
  return e;
}
function svg(id, cls = "ico") {
  const NS = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("class", cls);
  s.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS(NS, id === "pattern" ? "rect" : "use");
  const attrs = id === "pattern" ? { width: "100%", height: "100%", fill: "url(#pattern)" } : { href: `#i-${id}` };
  for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
  s.append(shape);
  return s;
}
const number = (n) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (code, n) => `${code} ${number(n)}`;
const plural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const sum = (rows, f) => rows.reduce((t, r) => t + f(r), 0);
const dateText = (d) => d
  ? new Date(`${d}T00:00`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
  : "No date";
// Whole days past the due date, in local time. Negative means not due yet.
function daysLate(b) {
  if (!b.dueDate) return 0;
  const today = new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD
  return Math.round((Date.parse(today) - Date.parse(b.dueDate)) / 86_400_000);
}
function groupBy(rows, key) {
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r[key])) groups.set(r[key], []);
    groups.get(r[key]).push(r);
  }
  return groups;
}
function status(b) {
  const late = daysLate(b);
  if (late > 0) return ["bad", `Overdue by ${plural(late, "day")}`];
  if (b.balance < b.total) return ["warn", "Partially paid"];
  return ["info", late === 0 && b.dueDate ? "Due today" : "Open"];
}
function badge(b) {
  const [cls, text] = status(b);
  return h("span", { class: `badge ${cls}` }, text);
}
const baseTotal = (rows) => sum(rows, (b) => b.baseBalance);
const totalsText = (rows) => [...groupBy(rows, "base")].map(([c, list]) => money(c, baseTotal(list))).join(" + ");

// ---------- address: #/bills/ID?org=..&status=..&vendor=.. ----------
function route() {
  const [path, search] = location.hash.slice(2).split("?");
  const [page, id] = path.split("/");
  const q = new URLSearchParams(search);
  return {
    page: page in PAGES ? page : "home", id,
    org: q.get("org") ?? "", status: q.get("status") ?? "", vendor: q.get("vendor") ?? "",
  };
}
function link(page, { id, ...filters } = {}) {
  const q = new URLSearchParams(Object.entries({ org: route().org, ...filters }).filter(([, v]) => v));
  return `#/${page}${id ? `/${id}` : ""}${q.size ? `?${q}` : ""}`;
}
const orgsFor = (r) => data.organizations.filter((o) => !r.org || o.id === r.org);
const matches = (...texts) => texts.some((t) => (t ?? "").toLowerCase().includes(query.trim().toLowerCase()));

// ---------- shared pieces ----------
function sortableHead(list, columns) {
  const [key, dir] = sort[list];
  return h("thead", {}, h("tr", {}, columns.map(([k, label, cls]) => {
    const on = k === key;
    const button = h("button", {
      type: "button", "data-sort": k,
      onclick: () => {
        sort[list] = [k, on ? -dir : 1];
        render();
        document.querySelector(`[data-sort="${k}"]`)?.focus();
      },
    }, label, on && (dir > 0 ? " ↑" : " ↓"));
    return h("th", { scope: "col", class: cls, "aria-sort": on && (dir > 0 ? "ascending" : "descending") }, button);
  })));
}
function sorted(list, rows) {
  const [key, dir] = sort[list];
  const isMoney = ["baseBalance", "payable", "overdue", "credits"].includes(key);
  return [...rows].sort((a, b) => {
    // Amounts in different currencies are not comparable, so group by currency first.
    if (isMoney && a.base !== b.base) return a.base.localeCompare(b.base);
    if (typeof a[key] === "number") return dir * (a[key] - b[key]);
    return dir * String(a[key] ?? "").localeCompare(String(b[key] ?? ""), undefined, { numeric: true });
  });
}
const empty = (text, action) => h("div", { class: "empty" }, svg("pattern", "art"), h("h2", {}, text), action);
const more = (total) => total > shown && h("button", {
  type: "button", class: "btn", onclick: () => { shown += PAGE_SIZE; render(); },
}, `Show more (${total - shown} left)`);

// ---------- Home ----------
const BUCKETS = [["Current", 0, 0], ["1-15 days", 1, 15], ["16-30 days", 16, 30], ["31-45 days", 31, 45], ["Above 45 days", 46, Infinity]];

function homePage(r) {
  const orgs = orgsFor(r);
  const mine = bills.filter((b) => !r.org || b.orgId === r.org);
  const late = mine.filter((b) => b.late > 0);
  // Currencies are never mixed: one is shown at a time, the busiest first.
  const codes = [...groupBy(orgs, "currency")]
    .map(([code, list]) => [code, sum(list, (o) => o.bills.length)])
    .sort((a, b) => b[1] - a[1]).map(([code]) => code);
  const code = codes.includes(currency) ? currency : codes[0];
  const inCode = mine.filter((b) => b.base === code);
  const lateInCode = inCode.filter((b) => b.late > 0);
  const soon = inCode.filter((b) => b.dueDate && b.late <= 0 && b.late >= -30)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const credits = sum(orgs.filter((o) => o.currency === code), (o) => o.credits);

  const summary = late.length ? `${late.length} of ${plural(mine.length, "open bill")} overdue.`
    : mine.length ? `${plural(mine.length, "open bill")}, none overdue.` : "No open bills.";
  const kpi = (label, n, note) => h("div", { class: "card kpi" },
    h("span", { class: "muted" }, label), h("strong", {}, money(code, n)), h("small", {}, note));

  return h("div", { class: "wide" },
    h("section", { class: "card banner" }, svg("pattern", "art"),
      h("div", {}, h("h1", {}, r.org ? orgs[0].name : "All organizations"), h("p", { class: "muted" }, summary)),
      mine.length > 0 && h("a", { class: "btn primary", href: link("bills", { status: late.length ? "overdue" : "" }) },
        late.length ? "View overdue bills" : "View bills")),
    codes.length > 1 && h("div", { class: "chips", role: "group", "aria-label": "Currency" }, codes.map((c) =>
      h("button", { type: "button", class: "chip", "aria-pressed": String(c === code), onclick: () => { currency = c; render(); } }, c))),
    code && h("section", { class: "kpis", "aria-label": `Totals in ${code}` },
      kpi("Total payable", baseTotal(inCode), plural(inCode.length, "open bill")),
      kpi("Overdue", baseTotal(lateInCode), plural(lateInCode.length, "overdue bill")),
      kpi("Due in next 30 days", baseTotal(soon), plural(soon.length, "bill")),
      kpi("Unused credits", credits, "Not deducted from total payable")),
    !r.org && organizationsCard(orgs, codes),
    inCode.length > 0 && h("div", { class: "two" }, agingCard(inCode, code), dueCard(soon)));
}

function organizationsCard(orgs, codes) {
  const heads = [["Organization"], ["Total payable", "num"], ["Overdue", "num"], ["Open bills", "num"], ["Unused credits", "num"]];
  const rows = [...orgs].sort((a, b) => codes.indexOf(a.currency) - codes.indexOf(b.currency) || b.total - a.total);
  return h("section", { class: "card" },
    h("header", {}, h("h2", {}, "Payables by organization"), h("span", { class: "muted" }, plural(orgs.length, "organization"))),
    h("div", { class: "scroll" }, h("table", {},
      h("thead", {}, h("tr", {}, heads.map(([text, cls]) => h("th", { scope: "col", class: cls }, text)))),
      h("tbody", {}, rows.map((o) => h("tr", {},
        h("th", { scope: "row" }, h("a", { href: link("home", { org: o.id }) }, h("b", {}, o.name))),
        h("td", { class: "num" }, h("b", {}, money(o.currency, o.total))),
        h("td", { class: `num${o.overdue > 0 ? " late" : ""}` }, money(o.currency, o.overdue)),
        h("td", { class: "num" }, String(o.bills.length)),
        h("td", { class: "num" }, money(o.currency, o.credits))))))));
}

function agingCard(rows, code) {
  const aging = BUCKETS.map(([label, from, to]) => {
    const list = rows.filter((b) => Math.max(b.late, 0) >= from && Math.max(b.late, 0) <= to);
    return { label, count: list.length, amount: baseTotal(list) };
  });
  const max = Math.max(...aging.map((a) => a.amount));
  return h("section", { class: "card" },
    h("header", {}, h("h2", {}, "Payables aging"), h("span", { class: "muted" }, `${code}, by days past due`)),
    h("div", { class: "aging" }, aging.map((a) => h("div", { title: `${a.label}: ${money(code, a.amount)}, ${plural(a.count, "bill")}` },
      h("span", {}, a.label),
      h("span", { class: "track" }, a.amount > 0 && h("span", { class: "bar", width: `${(a.amount / max) * 100}%` })),
      h("span", { class: "num" }, number(a.amount), h("small", { class: "muted" }, ` (${a.count})`))))));
}

function dueCard(soon) {
  return h("section", { class: "card" },
    h("header", {}, h("h2", {}, "Upcoming dues"), h("span", { class: "muted" }, "Next 30 days")),
    soon.length ? h("ul", { class: "due" }, soon.slice(0, 5).map((b) => h("li", {},
      h("div", {}, h("a", { href: link("bills", { id: b.id }) }, h("b", {}, b.vendor)),
        h("small", {}, `${b.number}, due ${dateText(b.dueDate)}`)),
      h("span", { class: "num" }, money(b.currency, b.balance)))))
      : h("p", { class: "muted", style: "padding:20px" }, "Nothing is due in the next 30 days."));
}

// ---------- Bills ----------
const VIEWS = [
  ["", "All", () => true],
  ["overdue", "Overdue", (b) => b.late > 0],
  ["notdue", "Not yet due", (b) => b.late <= 0],
  ["partial", "Partially paid", (b) => b.balance < b.total],
];

function billsPage(r) {
  const base = bills.filter((b) => (!r.org || b.orgId === r.org) && (!r.vendor || b.vendorId === r.vendor)
    && matches(b.vendor, b.number, b.reference));
  const view = VIEWS.find(([key]) => key === r.status) ?? VIEWS[0];
  const rows = sorted("bills", base.filter(view[2]));
  const filters = { status: r.status, vendor: r.vendor };
  const selected = r.id && bills.find((b) => b.id === r.id);
  if (selected) return splitView(rows, selected, filters, view[1]);

  const vendorName = r.vendor && bills.find((b) => b.vendorId === r.vendor)?.vendor;
  const clear = () => h("button", {
    type: "button", class: "btn",
    onclick: () => { query = $("search").value = ""; location.hash = link("bills"); render(); },
  }, "Clear filters");
  const columns = [["date", "Date"], ["number", "Bill#"], ["vendor", "Vendor"], ...(r.org ? [] : [["org", "Organization"]]),
    ["late", "Status"], ["dueDate", "Due date"], ["baseBalance", "Balance due", "num"]];

  return h("section", { class: "card" },
    h("header", {}, h("h1", {}, vendorName ? `Bills: ${vendorName}` : "Open bills"), (query || r.vendor) && rows.length > 0 && clear()),
    h("div", { class: "chips", role: "group", "aria-label": "Filter bills" }, VIEWS.map(([key, label, test]) =>
      h("button", {
        type: "button", class: "chip", "aria-pressed": String(key === view[0]),
        onclick: () => { location.hash = link("bills", { ...filters, status: key }); },
      }, `${label} (${base.filter(test).length})`))),
    rows.length ? [
      h("div", { class: "scroll" }, h("table", {}, sortableHead("bills", columns),
        h("tbody", {}, rows.slice(0, shown).map((b) => h("tr", {},
          h("td", { class: "date" }, dateText(b.date)),
          h("th", { scope: "row" }, h("a", { href: link("bills", { ...filters, id: b.id }) }, h("b", {}, b.number || "No number"))),
          h("td", {}, b.vendor),
          !r.org && h("td", {}, b.org),
          h("td", {}, badge(b)),
          h("td", { class: "date" }, dateText(b.dueDate)),
          h("td", { class: "num" }, h("b", {}, money(b.currency, b.balance)),
            b.currency !== b.base && h("small", {}, money(b.base, b.baseBalance)))))))),
      h("div", { class: "foot" }, h("span", {}, `${plural(rows.length, "bill")}, balance due `, h("b", {}, totalsText(rows))), more(rows.length)),
    ] : empty(bills.length ? "No bills match these filters" : "No open bills", bills.length > 0 && clear()));
}

function splitView(rows, b, filters, viewName) {
  const fact = (label, value) => h("div", {}, h("dt", {}, label), h("dd", {}, value));
  const line = (label, value, cls) => h("div", { class: cls }, h("span", {}, label), h("span", { class: "num" }, value));
  return h("div", { class: "card split" },
    h("section", { class: "pane list", "aria-label": "Bill list" },
      h("header", {}, h("h2", {}, `${viewName} bills`), h("span", { class: "muted" }, String(rows.length))),
      rows.slice(0, shown).map((x) => h("a", { class: "item", href: link("bills", { ...filters, id: x.id }), "aria-current": x === b && "true" },
        h("b", {}, x.vendor), h("span", { class: "num" }, money(x.currency, x.balance)),
        h("small", { class: "muted" }, `${x.number}, ${dateText(x.date)}`),
        h("small", { class: `num ${x.late > 0 ? "late" : "muted"}` }, status(x)[1]))),
      rows.length > shown && h("div", { class: "foot" }, more(rows.length))),
    h("section", { class: "pane detail", "aria-label": `Bill ${b.number}` },
      h("header", {}, h("h1", {}, b.number || "No number"), h("div", { class: "tools" },
        h("a", { class: "btn primary", target: "_blank", rel: "noreferrer", href: `${data.booksUrl}/app/${b.orgId}#/bills/${b.id}` }, "Open in Zoho Books"),
        h("a", { class: "btn icon", href: link("bills", filters), title: "Close (Esc)", "aria-label": "Close bill" }, svg("close")))),
      b.late > 0 && h("div", { class: "alert bad" }, svg("alert"), h("span", {}, `This bill is overdue by ${plural(b.late, "day")}.`)),
      h("article", { class: "card sheet" },
        h("div", { class: "sheet-head" }, h("div", {}, h("h2", {}, b.org), badge(b)),
          h("div", { class: "num" }, h("span", { class: "muted" }, "Balance due"), h("strong", {}, money(b.currency, b.balance)))),
        h("dl", { class: "facts" },
          fact("Vendor", h("a", { href: link("bills", { vendor: b.vendorId }) }, b.vendor)),
          fact("Bill number", b.number || "None"), fact("Bill date", dateText(b.date)), fact("Due date", dateText(b.dueDate)),
          b.reference && fact("Reference", b.reference)),
        h("div", { class: "totals" },
          line("Bill total", money(b.currency, b.total)),
          line("Paid or credited", money(b.currency, b.total - b.balance)),
          line("Balance due", money(b.currency, b.balance), "due-row"),
          b.currency !== b.base && line(`In ${b.base}`, money(b.base, b.baseBalance), "muted")))));
}

// ---------- Vendors ----------
function vendorsPage(r) {
  const rows = orgsFor(r).flatMap((o) => {
    const byVendor = groupBy(bills.filter((b) => b.orgId === o.id), "vendorId");
    const known = new Map(o.vendors.map((v) => [v.id, v]));
    return [...new Set([...byVendor.keys(), ...known.keys()])].map((id) => {
      const list = byVendor.get(id) ?? [];
      return {
        id, name: known.get(id)?.name ?? list[0].vendor, org: o.name, orgId: o.id, base: o.currency,
        payable: baseTotal(list), overdue: baseTotal(list.filter((b) => b.late > 0)),
        count: list.length, credits: known.get(id)?.credits ?? 0,
      };
    });
  }).filter((v) => (v.count || v.credits) && matches(v.name));
  const columns = [["name", "Vendor"], ...(r.org ? [] : [["org", "Organization"]]), ["payable", "Payable", "num"],
    ["overdue", "Overdue", "num"], ["count", "Open bills", "num"], ["credits", "Unused credits", "num"]];

  return h("section", { class: "card" },
    h("header", {}, h("h1", {}, "Vendors"), h("span", { class: "muted" }, `${rows.length} with open bills or unused credits`)),
    rows.length ? [
      h("div", { class: "scroll" }, h("table", {}, sortableHead("vendors", columns),
        h("tbody", {}, sorted("vendors", rows).slice(0, shown).map((v) => h("tr", {},
          h("th", { scope: "row" }, v.count ? h("a", { href: link("bills", { org: v.orgId, vendor: v.id }) }, h("b", {}, v.name)) : v.name),
          !r.org && h("td", {}, v.org),
          h("td", { class: "num" }, h("b", {}, money(v.base, v.payable))),
          h("td", { class: `num${v.overdue > 0 ? " late" : ""}` }, money(v.base, v.overdue)),
          h("td", { class: "num" }, String(v.count)),
          h("td", { class: "num" }, money(v.base, v.credits))))))),
      rows.length > shown && h("div", { class: "foot" }, more(rows.length)),
    ] : empty(query ? "No vendors match your search" : "No vendors with a balance"));
}

// ---------- render and load ----------
const PAGES = { home: homePage, bills: billsPage, vendors: vendorsPage };

function render() {
  if (!data) return;
  const r = route();
  if (r.org && !data.organizations.some((o) => o.id === r.org)) {
    location.hash = link(r.page, { org: "" }); // the organization is no longer available
    return;
  }
  const listTop = document.querySelector(".pane.list")?.scrollTop;
  $("main").replaceChildren(PAGES[r.page](r));
  if (listTop) document.querySelector(".pane.list")?.scrollTo(0, listTop);
  for (const a of $("nav").children) {
    a.setAttribute("href", link(a.dataset.page));
    if (a.dataset.page === r.page) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  $("org").value = r.org;
}

function showSignIn() {
  document.querySelector(".top").hidden = $("nav").hidden = true;
  $("main").replaceChildren(h("section", { class: "card empty wide" }, svg("pattern", "art"),
    h("h1", {}, "Connect to Zoho Books"),
    h("p", {}, "Sign in with the Zoho account that can see all your organizations."),
    h("a", { class: "btn primary", href: "/login" }, "Sign in with Zoho")));
}

function showErrors(...items) {
  $("error").replaceChildren(svg("alert"), h("div", {}, items));
  $("error").hidden = !items.length;
}

async function load(refresh) {
  $("refresh").disabled = true;
  $("status").textContent = "Syncing with Zoho Books...";
  if (!data) {
    $("main").replaceChildren(h("div", { class: "wide", "aria-hidden": "true" },
      ["", "", " tall"].map((size) => h("div", { class: `card skeleton${size}` }))));
  }
  try {
    const res = await fetch(`/api/payables${refresh ? "?refresh" : ""}`);
    const next = await res.json();
    const notices = loginError ? [h("p", {}, loginError)] : [];
    if (res.status === 401) {
      showErrors(...notices);
      showSignIn();
      return;
    }
    if (!res.ok) throw new Error(next.error);
    const changed = next.updatedAt !== data?.updatedAt;
    data = next;
    bills = data.organizations.flatMap((o) =>
      o.bills.map((b) => ({ ...b, org: o.name, orgId: o.id, base: o.currency, late: daysLate(b) })));
    if (data.failed.length) {
      notices.push(h("b", {}, "Not included in the totals:"),
        h("ul", {}, data.failed.map((f) => h("li", {}, `${f.name} (${f.id}): ${f.error}`))));
    }
    showErrors(...notices);
    const time = new Date(data.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    $("status").textContent = `${data.organizations.length} of ${data.organizations.length + data.failed.length} organizations, synced ${time}`;
    if (changed) {
      $("org").replaceChildren(h("option", { value: "" }, "All organizations"),
        ...data.organizations.map((o) => h("option", { value: o.id }, o.name)));
      render();
    }
  } catch (e) {
    $("status").textContent = data ? "Sync failed, showing earlier data" : "Sync failed";
    showErrors(h("b", {}, "Could not load data from Zoho Books. "), e.message);
    if (!data) $("main").replaceChildren();
  } finally {
    $("refresh").disabled = false;
  }
}

$("refresh").onclick = () => load(true);
$("org").onchange = () => {
  const r = route();
  location.hash = link(r.page, { org: $("org").value, status: r.status });
};
$("search").oninput = () => {
  query = $("search").value;
  shown = PAGE_SIZE;
  const r = route();
  if (r.page === "home" || r.id) location.hash = link("bills", { status: r.status, vendor: r.vendor });
  else render();
};
let lastPage = route().page;
addEventListener("hashchange", () => {
  const { page } = route();
  if (page !== lastPage) {
    shown = PAGE_SIZE;
    scrollTo(0, 0);
  }
  lastPage = page;
  render();
});
addEventListener("keydown", (e) => {
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
  if (typing) return;
  const r = route();
  if (e.key === "/" && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    $("search").focus();
  } else if (e.key === "Escape" && r.id) {
    location.hash = link("bills", { status: r.status, vendor: r.vendor });
  }
});

// Display choices, kept in this browser only.
function setPane(dark) {
  document.body.classList.toggle("dark-pane", dark);
  $("pane-label").textContent = dark ? "Light pane" : "Dark pane";
  localStorage.setItem("pane", dark ? "dark" : "light");
}
setPane(localStorage.getItem("pane") === "dark");
document.body.classList.toggle("collapsed", localStorage.getItem("side") === "collapsed");
$("pane").onclick = () => setPane(!document.body.classList.contains("dark-pane"));
$("collapse").onclick = () =>
  localStorage.setItem("side", document.body.classList.toggle("collapsed") ? "collapsed" : "open");

load(false);
// Auto sync while the page is open. The server asks Zoho again only when its data is 15 minutes old.
setInterval(() => { if (!$("refresh").disabled) load(false); }, 5 * 60_000);
