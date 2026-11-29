import "./style.css";
import { db, mode, currentUser, signIn, signOut, sendReset, setPassword, onPasswordRecovery, uploadPhoto, photoUrl, readBillWithApi, parseJsonReply, shrinkImage, importBackup, allDocs } from "./backend.js";

(() => {
  // ---------- constants ----------
  const CATS = {
    property: [
      ["property_tax", "Property tax"], ["home_insurance", "Home insurance"], ["flood_insurance", "Flood insurance"],
      ["liability_insurance", "Liability insurance"], ["umbrella_insurance", "Umbrella insurance"], ["hoa", "HOA / condo fees"], ["other", "Other"]
    ],
    rented: [
      ["rent", "Rent"], ["renters_insurance", "Renters insurance"], ["utilities", "Utilities"], ["other", "Other"]
    ],
    vehicle: [
      ["car_insurance", "Car insurance"], ["lease", "Lease payment"], ["registration", "Registration"], ["other", "Other"]
    ],
    personal: [["umbrella_insurance", "Umbrella insurance"], ["other", "Other"]]
  };
  const CAT_LABEL = Object.fromEntries([...CATS.property, ...CATS.rented, ...CATS.vehicle, ...CATS.personal]);
  const EXPECTED = { property: ["property_tax", "home_insurance"], rented: ["rent"], vehicle: ["car_insurance", "registration"], personal: ["umbrella_insurance"] };
  const isRented = (h) => h && h.kind === "property" && h.ownership === "rent";
  const catGroup = (h) => h?.kind === "vehicle" ? "vehicle" : h?.kind === "personal" ? "personal" : isRented(h) ? "rented" : "property";
  // Which tab a holding lives on: the car, the home I rent and live in, or investment properties (owned or managed).
  const tabOf = (h) => !h ? "invest" : h.kind === "vehicle" ? "car" : isRented(h) ? "myhome" : "invest";
  const billTab = (b) => tabOf(holdings.find(h => h.id === b.holdingId));
  const tabBills = () => bills.filter(b => billTab(b) === tab);
  const FREQS = [["monthly", "Monthly", 1], ["quarterly", "Quarterly", 3], ["semiannual", "Every 6 months", 6], ["annual", "Yearly", 12], ["once", "One time", 0]];
  const FREQ_MONTHS = Object.fromEntries(FREQS.map(f => [f[0], f[2]]));
  const FREQ_LABEL = Object.fromEntries(FREQS.map(f => [f[0], f[1]]));
  const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

  // ---------- state ----------
  const sample = true; // scanning is always offered: Claude API when set up, else the Claude app
  let holdings = [], bills = [];
  let tab = "invest";
  try { const t = localStorage.getItem("pat-tab"); if (["invest", "myhome", "car"].includes(t)) tab = t; } catch (e) {}

  // ---------- helpers ----------
  const $ = (s) => document.querySelector(s);
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "text") n.textContent = v;
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) n.append(k instanceof Node ? k : String(k));
    return n;
  }
  const money = (n) => (n == null || n === "" || isNaN(n)) ? "—" : Number(n).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: Number(n) % 1 ? 2 : 0 });
  function parseDate(s) { if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null; const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
  function fmtDate(d) { return d ? `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}` : ""; }
  function iso(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
  function today() { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), t.getDate()); }
  function addMonths(d, n) { const r = new Date(d.getFullYear(), d.getMonth() + n, 1); const last = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate(); r.setDate(Math.min(d.getDate(), last)); return r; }
  const daysUntil = (d) => Math.round((d - today()) / 86400000);
  function holdingLabel(h) {
    if (!h) return "Unassigned";
    if (h.kind === "vehicle") return [h.year, h.make, h.model].filter(Boolean).join(" ") || h.nickname || "Vehicle";
    if (h.kind === "personal") return h.nickname || "Personal coverage";
    return h.street || h.address || "Property";
  }
  const WINDOW = 90;
  // state: overdue | soon (within 90 days) | paid (paid, next due later) | later (not paid yet, due later) | nodate
  // Autopay bills are tracked but never flagged as due; their next date rolls forward on its own.
  const AUTOPAY = new Set(["lease", "rent"]);
  const WINDOWS = { car_insurance: 45, registration: 45, lease: 45 };
  const URGENT = 10; // fewer days than this turns a due bill red
  function rolledDue(b) {
    let d = parseDate(b.nextDue); const m = FREQ_MONTHS[b.frequency];
    if (d && m) while (daysUntil(d) < 0) d = addMonths(d, m);
    return d;
  }
  // Lease ending: yellow 6 months before the end date, red 3 months before.
  const LEASE_WARN = 182, LEASE_URGENT = 91;
  function status(b) {
    if (b.category === "lease" && b.periodEnd) {
      const end = parseDate(b.periodEnd), n = daysUntil(end);
      if (n < 0) return { cls: "bad", state: "overdue", text: "Lease ended", days: n, due: end, leaseEnd: true };
      if (n <= LEASE_URGENT) return { cls: "bad", state: "soon", urgent: true, text: `Lease ends in ${n} days`, days: n, due: end, leaseEnd: true };
      if (n <= LEASE_WARN) return { cls: "warn", state: "soon", text: `Lease ends in ${n} days`, days: n, due: end, leaseEnd: true };
    }
    if (AUTOPAY.has(b.category) || (b.category === "car_insurance" && b.frequency === "monthly")) { const d = rolledDue(b); return { cls: "ok", state: "paid", text: "Autopay", auto: true, due: d }; }
    if (b.frequency === "once" && b.lastPaid) return { cls: "ok", state: "paid", text: "Paid" };
    // Monthly car insurance: payments are automatic, what matters is the renewal date.
    const renewalOnly = b.category === "car_insurance" && b.frequency === "monthly" && b.periodEnd;
    const d = renewalOnly ? parseDate(b.periodEnd) : parseDate(b.nextDue);
    if (!d) return b.lastPaid ? { cls: "ok", state: "paid", text: "Paid" } : { cls: "muted", state: "nodate", text: "No due date" };
    const n = daysUntil(d);
    const win = WINDOWS[b.category] || WINDOW;
    const verb = renewalOnly ? "Renews" : "Due";
    if (n < 0) return { cls: "bad", state: "overdue", text: renewalOnly ? "Renewal passed" : `${-n} day${n === -1 ? "" : "s"} overdue`, days: n, due: d };
    if (n === 0) return { cls: "bad", state: "overdue", text: `${verb} today`, days: n, due: d };
    if (n <= win) return { cls: n < URGENT ? "bad" : "warn", state: "soon", urgent: n < URGENT, text: `${verb} in ${n} day${n === 1 ? "" : "s"}`, days: n, due: d };
    if (renewalOnly) return { cls: "ok", state: "paid", text: "Active", days: n, due: d, renewal: true };
    if (b.lastPaid) return { cls: "ok", state: "paid", text: "Paid", days: n };
    return { cls: "muted", state: "later", text: `Due in ${n} days`, days: n };
  }
  // ---------- payment plans: a premium paid in 2–4 installments ----------
  // b.installments = [{ due: "YYYY-MM-DD", amount, paidOn? }]; b.nextDue always tracks the next unpaid one.
  const planOf = (b) => Array.isArray(b.installments) && b.installments.length > 1 ? b.installments : null;
  function nextInst(b) { const p = planOf(b); if (!p) return null; const i = p.findIndex(x => !x.paidOn); return i < 0 ? null : { i, n: p.length, ...p[i] }; }
  const dueAmount = (b) => { const x = nextInst(b); return x && x.amount != null ? x.amount : b.amount; };
  const planLabel = (b) => { const x = nextInst(b); return x ? `payment ${x.i + 1} of ${x.n}` : ""; };
  function yearly(b) { const m = FREQ_MONTHS[b.frequency]; const a = Number(b.amount); return m && a ? a * (12 / m) : 0; }
  function toast(msg) { const t = el("div", { class: "toast", role: "status", text: msg }); document.body.append(t); setTimeout(() => t.remove(), 2600); }
  function notice(msg) { const n = $("#notice"); n.textContent = msg || ""; n.hidden = !msg; }
  function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || ("id-" + Date.now()); }

  // ---------- render ----------
  function renderSummary() {
    let overdue = 0, soonSum = 0, soonCount = 0, year = 0;
    const per = { invest: 0, myhome: 0, car: 0 };
    for (const b of bills) per[billTab(b)] += yearly(b);
    year = per.invest + per.myhome + per.car;
    $("#s-year-sub").textContent = `Investments ${money(per.invest)} · My home ${money(per.myhome)} · Car ${money(per.car)}`;
    for (const b of tabBills()) {
      const st = status(b);
      if (st.state === "overdue") overdue++;
      else if (st.state === "soon") { soonCount++; soonSum += Number(dueAmount(b)) || 0; }
    }
    $("#s-soon-label").textContent = tab === "invest" ? "Due next 90 days" : "Coming up";
    $("#s-overdue").textContent = String(overdue);
    $("#s-soon").textContent = soonCount ? `${money(soonSum)} · ${soonCount}` : "$0";
    $("#s-year").textContent = money(year);
  }

  function dateBlock(b) {
    const d = status(b).due || parseDate(b.nextDue);
    if (!d) return el("div", { class: "date" }, el("div", { class: "m", text: "Due" }), el("div", { class: "d", text: "—" }));
    return el("div", { class: "date" }, el("div", { class: "m", text: MONTHS[d.getMonth()] }), el("div", { class: "d", text: d.getDate() }), el("div", { class: "y", text: d.getFullYear() }));
  }

  function billRow(b) {
    const h = holdings.find(x => x.id === b.holdingId);
    const st = status(b);
    const paidBtn = st.state === "paid" ? null : el("button", {
      class: "btn small", type: "button", text: "Mark paid",
      onclick: (e) => { e.stopPropagation(); markPaid(b); }
    });
    const metaBits = [b.provider, FREQ_LABEL[b.frequency], st.state === "paid" && b.lastPaid ? `paid ${fmtDate(parseDate(b.lastPaid))}, next due shown` : null, b.periodEnd ? `coverage ends ${fmtDate(parseDate(b.periodEnd))}` : null].filter(Boolean);
    return el("div", { class: "row clickable", tabindex: "0", onclick: () => openBill(b), onkeydown: (e) => { if (e.key === "Enter") openBill(b); } },
      dateBlock(b),
      el("div", { style: "min-width:0" },
        el("div", { class: "cat", text: CAT_LABEL[b.category] || "Bill" }),
        el("div", { class: "title" }, holdingLabel(h), h?.ownership === "manage" ? el("span", { class: "chip managed", style: "margin-left:6px", text: "for " + (h.ownerName || "owner") }) : null),
        el("div", { class: "meta", text: metaBits.join(" · ") })
      ),
      el("div", { class: "right" },
        el("span", { class: "amt", text: money(dueAmount(b)) + (nextInst(b) ? " · " + planLabel(b) : "") }),
        el("span", { class: "chip " + st.cls, text: st.text }),
        paidBtn
      )
    );
  }

  function renderUpcoming(main) {
    if (!bills.length && tab !== "car") {
      main.append(el("div", { class: "empty" },
        el("strong", { text: "No bills yet" }),
        sample ? "Tap “Scan a bill” and take a photo of a tax bill, insurance declaration, lease statement or registration. I'll read it and fill in the details." :
                 "Tap “+ Add” to enter a tax bill, insurance policy, lease payment or registration."));
      return;
    }
    const list = tabBills();
    const byDue = (a, b) => ((status(a).due && iso(status(a).due)) || a.nextDue || "9999").localeCompare((status(b).due && iso(status(b).due)) || b.nextDue || "9999");
    const now = list.filter(b => ["overdue", "soon"].includes(status(b).state)).sort(byDue);
    main.append(el("h2", { class: "group-title" }, tab === "invest" ? "Due in the next 90 days" : "Coming up", el("span", { class: "group-count", text: String(now.length) })));
    main.append(now.length ? el("div", { class: "list" }, now.map(billRow)) : el("div", { class: "empty slim", text: tab === "car" ? "Nothing coming up. Lease and insurance are on autopay." : tab === "myhome" ? "Nothing coming up. Rent is on autopay." : "Nothing due in the next 90 days." }));
  }

  // Slots every holding should show, even with nothing recorded. Insurance slot is satisfied by any insurance bill.
  const SLOTS = {
    property: [{ key: "property_tax", label: "Property tax", match: ["property_tax"] }, { key: "home_insurance", label: "Insurance", match: ["home_insurance", "flood_insurance", "liability_insurance"] }],
    rented: [{ key: "rent", label: "Rent", match: ["rent"] }],
    vehicle: [{ key: "car_insurance", label: "Car insurance", match: ["car_insurance"] }, { key: "registration", label: "Registration", match: ["registration"] }],
    personal: [{ key: "umbrella_insurance", label: "Umbrella insurance", match: ["umbrella_insurance"] }]
  };
  const RANK = { overdue: 0, soon: 1, missing: 2, nodate: 3, later: 4, paid: 5 };
  const ICON = { overdue: "!", soon: "⏱", missing: "?", nodate: "?", later: "–", paid: "✓" };
  const BIG = { overdue: "Overdue", soon: "Due soon", missing: "No record", nodate: "No due date", later: "Not due yet", paid: "Paid" };
  const bigText = (st) => st.leaseEnd ? (st.state === "overdue" ? "Lease ended" : "Lease ending") : st.auto ? "Autopay" : st.renewal ? "Active" : (st.state === "soon" && st.text.startsWith("Renews")) ? "Renews soon" : BIG[st.state];

  // A holding's bills, plus the property tax of a holding it shares one tax bill with (two homes on one lot).
  function billsFor(h) {
    const own = bills.filter(b => b.holdingId === h.id);
    if (!h.taxSharedWith) return own;
    return own.concat(bills.filter(b => b.holdingId === h.taxSharedWith && b.category === "property_tax"));
  }
  const isSharedFor = (h, b) => b.holdingId !== h.id;

  function holdingState(h) {
    const mine = billsFor(h);
    const items = mine.map(b => ({ b, st: status(b) }));
    const missing = SLOTS[catGroup(h)].filter(s => !mine.some(b => s.match.includes(b.category)));
    let worst = "paid";
    for (const i of items) if (RANK[i.st.state] < RANK[worst]) worst = i.st.state;
    if (missing.length && RANK.missing < RANK[worst]) worst = "missing";
    return { mine, items, missing, worst };
  }

  function tile(h, b) {
    const st = status(b);
    const cls = { overdue: "bad", soon: "warn", paid: "ok", later: "muted", nodate: "muted" }[st.state];
    const due = st.due || parseDate(b.nextDue);
    let detail;
    if (st.auto) detail = `${money(b.amount)} autopay · next ${due ? fmtDate(due) : "date not set"}` + (b.category === "lease" ? (b.periodEnd ? ` · lease ends ${fmtDate(parseDate(b.periodEnd))}` : " · lease end date not set") : "");
    else if (st.renewal) detail = `${money(b.amount)}/mo · renews ${fmtDate(due)}`;
    else if (st.state === "paid" && nextInst(b) && nextInst(b).i > 0) detail = `Paid ${nextInst(b).i} of ${nextInst(b).n} · next ${money(dueAmount(b))} due ${fmtDate(due)}`;
    else if (st.state === "paid") detail = (b.lastPaid ? `Paid ${fmtDate(parseDate(b.lastPaid))}` : "Paid") + (due ? ` · next due ${fmtDate(due)}` : "") + (planOf(b) ? ` · ${planOf(b).length} payments` : "");
    else if (st.leaseEnd) detail = `${money(b.amount)}/mo autopay · lease ends ${fmtDate(due)} (${st.text.toLowerCase()})`;
    else if (st.state === "soon" || st.state === "overdue") detail = `${money(dueAmount(b))} due ${fmtDate(due)}${nextInst(b) ? " (" + planLabel(b) + ")" : ""} · ${st.text.toLowerCase()}`;
    else if (st.state === "later") detail = `${money(dueAmount(b))} due ${fmtDate(due)}${nextInst(b) ? " (" + planLabel(b) + ")" : ""}`;
    else detail = b.lastPaid ? `Last paid ${fmtDate(parseDate(b.lastPaid))}` : "Add a due date";
    const label = CAT_LABEL[b.category] + (b.provider ? ` · ${b.provider}` : "") + (isSharedFor(h, b) ? ` · same bill as ${holdingLabel(holdings.find(x => x.id === b.holdingId))}` : "");
    return el("div", { class: "tile " + cls },
      el("button", { class: "tile-main", type: "button", onclick: () => openBill(b), "aria-label": `${label}: ${bigText(st)}. Open details` },
        el("span", { class: "tile-icon", "aria-hidden": "true", text: ICON[st.state] }),
        el("span", { class: "tile-text" },
          el("span", { class: "tile-label", text: label }),
          el("span", { class: "tile-big", text: bigText(st) }),
          el("span", { class: "tile-detail", text: detail }))),
      st.state !== "paid" && !st.leaseEnd ? el("button", { class: "btn small", type: "button", text: "Mark paid", onclick: () => markPaid(b) }) : null
    );
  }

  function missingTile(h, slot) {
    return el("div", { class: "tile missing-tile" },
      el("button", { class: "tile-main", type: "button", onclick: () => openBill({ holdingId: h.id, category: slot.key }), "aria-label": `${slot.label}: no record. Add details` },
        el("span", { class: "tile-icon", "aria-hidden": "true", text: "?" }),
        el("span", { class: "tile-text" },
          el("span", { class: "tile-label", text: slot.label }),
          el("span", { class: "tile-big", text: "No record" }),
          el("span", { class: "tile-detail", text: "Not found yet. Mark it paid or add the bill." }))),
      el("button", { class: "btn small", type: "button", text: "Mark paid", onclick: () => quickPaid(h, slot.key) })
    );
  }

  // What the car costs: each recurring bill per month and per year, plus the total.
  function costTable(mine) {
    const rows = mine.filter(b => yearly(b) > 0).sort((a, b) => yearly(b) - yearly(a)).map(b => ({ label: CAT_LABEL[b.category] + (b.provider ? ` · ${b.provider.split(" (")[0].split(" via ")[0]}` : ""), yr: yearly(b) }));
    if (!rows.length) return null;
    const total = rows.reduce((s, r) => s + r.yr, 0);
    const m2 = (n) => Number(n).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const line = (label, yr, cls) => el("div", { class: "cost-row " + (cls || "") }, el("span", { text: label }), el("span", { class: "num", text: m2(yr / 12) }), el("span", { class: "num", text: m2(yr) }));
    return el("div", { class: "cost" },
      el("div", { class: "cost-row cost-head" }, el("span", { text: "What you pay" }), el("span", { text: "Per month" }), el("span", { text: "Per year" })),
      rows.map(r => line(r.label, r.yr)),
      rows.length > 1 ? line("Total", total, "cost-total") : null);
  }

  // Quick-reference facts for a car or a property, each with a copy button.
  function copyButton(text) {
    const b = el("button", { class: "copy", type: "button", "aria-label": "Copy " + text, text: "Copy" });
    b.addEventListener("click", async (e) => {
      e.stopPropagation();
      try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; }
      catch (err) {
        const dd = b.previousElementSibling; const r = document.createRange(); r.selectNodeContents(dd);
        const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); b.textContent = "Selected";
      }
      setTimeout(() => { b.textContent = "Copy"; }, 1500);
    });
    return b;
  }
  function detailsPanel(h, mine) {
    const fd = (s) => s ? fmtDate(parseDate(s)) : "";
    const of = (cats) => mine.filter(b => cats.includes(b.category));
    let rows;
    if (h.kind === "vehicle") {
      const lease = of(["lease"])[0], ins = of(["car_insurance"])[0], reg = of(["registration"])[0];
      rows = [
        ["Plate", h.plate, true], ["VIN", h.vin, true], ["Registered in", h.state], ["Color", h.color],
        ["Leased from", h.lessor || lease?.provider], ["Lessor phone", h.phone, true],
        ["Lease account #", lease?.account, true],
        ["Lease payment", lease?.amount ? `${money(lease.amount)}/mo · due the ${parseDate(lease.nextDue)?.getDate() || "?"}th` : ""],
        ["Lease ends", fd(lease?.periodEnd)],
        ["Insurance", ins?.provider], ["Policy #", ins?.account, true], ["Insurance renews", fd(ins?.periodEnd)],
        ["Registration valid to", fd(reg?.periodEnd)],
        ["Notes", h.note]
      ];
    } else {
      const full = [h.street, [h.city, [h.state, h.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")].filter(Boolean).join(", ");
      rows = [
        ["Address", full, true], ["ZIP", h.zip, true],
        h.ownership === "manage" ? ["Owner", h.ownerName] : null,
        ...of(["property_tax"]).map(b => ["Tax account / folio", b.account, true]),
        ...of(["home_insurance", "flood_insurance", "renters_insurance"]).map(b => [`Insurance · ${b.provider || ""}`, b.account, true]),
        ...of(["liability_insurance", "umbrella_insurance"]).map(b => [`${CAT_LABEL[b.category]} · ${b.provider || ""}`, b.account, true]),
        ...of(["rent"]).map(b => ["Rent paid to", b.provider]),
        ["Notes", h.note]
      ].filter(Boolean);
    }
    rows = rows.filter(r => r[1]);
    if (!rows.length) return null;
    return el("details", { class: "car-details", open: true },
      el("summary", { text: h.kind === "vehicle" ? "Car details" : "Property details" }),
      el("dl", null, rows.map(([k, v, copy]) => el("div", { class: "drow" }, el("dt", { text: k }), el("dd", { text: v }), copy ? copyButton(String(v)) : el("span")))));
  }

  function holdingCard(h) {
    const hs = holdingState(h);
    const mine = hs.mine.slice().sort((a, b) => {
      const ra = RANK[status(a).state], rb = RANK[status(b).state];
      return ra - rb || (a.nextDue || "9999").localeCompare(b.nextDue || "9999");
    });
    const bannerText = {
      overdue: "Overdue: " + hs.items.filter(i => i.st.state === "overdue").map(i => CAT_LABEL[i.b.category]).join(", "),
      soon: "Due in the next 90 days: " + hs.items.filter(i => i.st.state === "soon").map(i => `${CAT_LABEL[i.b.category]} ${money(dueAmount(i.b))}`).join(", "),
      missing: "Missing: " + hs.missing.map(s => s.label).join(", "),
      nodate: "Some bills have no due date",
      later: "Nothing due in the next 90 days",
      paid: "All paid"
    }[hs.worst];
    const bannerCls = { overdue: "bad", soon: "warn", missing: "muted", nodate: "muted", later: "ok", paid: "ok" }[hs.worst];
    const missing = [];
    const sub = h.kind === "vehicle"
      ? [h.plate && `Plate ${h.plate}`, h.vin && `VIN …${String(h.vin).slice(-6)}`].filter(Boolean).join(" · ")
      : [h.city, h.state].filter(Boolean).join(", ") + (h.estimate && !isRented(h) ? ` · est. ${money(h.estimate)}` : "");
    return el("div", { class: "card" + (h.ownership === "manage" ? " dim-card" : "") },
      el("div", { class: "banner " + bannerCls }, el("span", { "aria-hidden": "true", text: ICON[hs.worst] }), el("span", { text: bannerText })),
      el("div", { class: "card-head" },
        el("div", { style: "min-width:0" }, el("h3", { text: holdingLabel(h) }), sub ? el("div", { class: "loc", text: sub }) : null,
          isRented(h) ? el("span", { class: "chip muted", style: "margin-top:6px", text: "Renting · not owned" }) : null,
          h.ownership === "manage" ? el("span", { class: "chip managed", style: "margin-top:6px", text: "Managed for " + (h.ownerName || "someone else") }) : null),
        h.kind === "personal" ? null : el("button", { class: "btn small", type: "button", text: "Edit", onclick: () => openHolding(h) })
      ),
      detailsPanel(h, mine),
      costTable(mine.filter(b => !isSharedFor(h, b))),
      el("div", { class: "tiles" }, hs.missing.map(s => missingTile(h, s)), mine.map(b => tile(h, b))),
      missing.length ? el("div", { class: "missing" }, "Not tracked yet: ", el("b", { text: missing.join(", ") })) : null,
      el("div", { class: "card-actions" },
        el("button", { class: "btn small", type: "button", text: "+ Add bill", onclick: () => openBill({ holdingId: h.id }) }),
        sample ? el("button", { class: "btn small", type: "button", text: "Scan for this " + (h.kind === "vehicle" ? "vehicle" : "property"), onclick: () => startScan(h.id) }) : null
      )
    );
  }

  // Soonest date something needs paying on this holding: overdue and due-soon first, autopay ignored.
  function nextDueKey(h) {
    let best = null;
    for (const b of billsFor(h)) {
      const st = status(b);
      if (st.auto || st.renewal) continue;
      const d = st.due || parseDate(b.nextDue);
      if (d && (!best || d < best)) best = d;
    }
    return best ? best.getTime() : Infinity;
  }

  function renderHoldings(main) {
    const kind = tab === "car" ? "vehicle" : "property";
    const list = holdings.filter(h => tabOf(h) === tab)
      .sort((a, b) => (a.ownership === "manage") - (b.ownership === "manage") || nextDueKey(a) - nextDueKey(b) || RANK[holdingState(a).worst] - RANK[holdingState(b).worst] || holdingLabel(a).localeCompare(holdingLabel(b)));
    const addBtn = el("button", { class: "btn", type: "button", text: kind === "vehicle" ? "+ Add vehicle" : "+ Add property",
      onclick: () => openHolding({ kind, ownership: tab === "myhome" ? "rent" : "own" }) });
    const title = { invest: "Investment properties · soonest due first", myhome: "My home", car: "Vehicles" }[tab];
    main.append(el("h2", { class: "group-title", style: "margin-top:28px" }, title, el("span", { class: "group-count", text: String(list.length) })));
    if (!list.length) {
      main.append(el("div", { class: "empty" }, el("strong", { text: kind === "vehicle" ? "No vehicles yet" : "Nothing here yet" }),
        kind === "vehicle" ? "Add your car, or scan its insurance card or registration and the vehicle is created for you." : "Add a property to start tracking it.",
        el("div", { style: "margin-top:12px" }, addBtn)));
      return;
    }
    main.append(el("div", { class: "holdings" }, list.map(holdingCard)), el("div", { style: "margin-top:14px" }, addBtn));
  }


  // Record a payment for something with no bill yet: creates the bill and logs the payment in one step.
  function quickPaid(h, category) {
    const group = catGroup(h);
    const fCat = select("q-cat", CATS[group], category);
    const fProv = input("q-prov", "", { placeholder: category === "property_tax" ? "e.g. Miami-Dade Tax Collector" : "e.g. Citizens, Geico" });
    const fAmt = input("q-amt", "", { type: "number", step: "0.01", min: "0", inputmode: "decimal", placeholder: "0.00" });
    const fDate = input("q-date", iso(today()), { type: "date" });
    const fFreq = select("q-freq", FREQS.map(f => [f[0], f[1]]), category === "rent" || category === "lease" ? "monthly" : "annual");
    const fNext = input("q-next", "", { type: "date" });
    const fillNext = () => { const m = FREQ_MONTHS[fFreq.value]; const d = parseDate(fDate.value); fNext.value = m && d ? iso(addMonths(d, m)) : ""; };
    fDate.addEventListener("change", fillNext); fFreq.addEventListener("change", fillNext); fillNext();
    const save = el("button", { class: "btn primary", type: "button", text: "Save as paid", onclick: async () => {
      save.disabled = true;
      const paidOn = fDate.value || iso(today());
      const amount = fAmt.value === "" ? null : Number(fAmt.value);
      try {
        await db.collection("bills").doc().set({
          holdingId: h.id, category: fCat.value, provider: fProv.value.trim(), account: "", amount, frequency: fFreq.value,
          nextDue: fNext.value || null, periodEnd: null, notes: "", photoId: null, lastPaid: paidOn,
          history: [{ paidOn, forDue: null, amount, note: "Marked paid by hand" }], updatedAt: new Date().toISOString()
        });
        dlg.close(); toast("Marked paid");
      } catch (e) { save.disabled = false; toast("Couldn't save. Try again."); }
    } });
    openDialog(`Mark paid · ${holdingLabel(h)}`, [
      el("div", { class: "two" }, field("What", fCat), field("Paid to", fProv)),
      el("div", { class: "two" }, field("Amount paid (USD)", fAmt), field("Paid on", fDate)),
      el("div", { class: "two" }, field("How often", fFreq), field("Next due date", fNext)),
      el("div", { class: "missing", text: "You can add the policy number and other details later by tapping the tile." })
    ], [el("span"), el("div", { class: "grp" }, el("button", { class: "btn", type: "button", text: "Cancel", onclick: () => dlg.close() }), save)]);
  }

  // ---------- status grid: rows are properties and the car, columns are payment types ----------
  const MCOLS = [
    { key: "tax", label: "Property tax / registration", cats: ["property_tax", "registration"] },
    { key: "ins", label: "Insurance", cats: ["home_insurance", "flood_insurance", "liability_insurance", "car_insurance", "renters_insurance"] }
  ];
  // Which columns each kind of row must have; a missing required one shows "+", an optional one shows a blank.
  const MREQ = { property: ["tax", "ins"], rented: [], vehicle: ["tax", "ins"] };
  const MAPPLIES = { property: ["tax", "ins"], rented: ["ins"], vehicle: ["tax", "ins"] };

  function cellLook(b) {
    const st = status(b);
    if (st.state === "paid") return { cls: "ok", sym: "✓", word: st.auto ? "Autopay" : "Paid" };
    if (st.state === "overdue") return { cls: "bad", sym: "!", word: st.text };
    if (st.state === "soon") return st.urgent ? { cls: "bad", sym: "!", word: st.text } : { cls: "warn", sym: "!", word: st.text };
    return { cls: "unk", sym: "?", word: st.state === "nodate" ? "No due date" : "Not marked paid" };
  }
  const LOOK_RANK = { bad: 0, warn: 1, unk: 2, ok: 3 };

  function statusButton(label, list, onEmpty) {
    const looks = list.map(b => ({ b, ...cellLook(b) })).sort((x, y) => LOOK_RANK[x.cls] - LOOK_RANK[y.cls]);
    const worst = looks[0];
    const tip = looks.map(l => `${CAT_LABEL[l.b.category]}${l.b.provider ? " · " + l.b.provider : ""}: ${l.word}`).join("\n");
    return [el("button", { class: "dot big " + worst.cls, type: "button", title: tip, "aria-label": `${label}: ${looks.map(l => l.word).join(", ")}`, text: worst.sym, onclick: () => openBill(worst.b) }),
      looks.length > 1 ? el("span", { class: "mcount", text: "×" + looks.length }) : null,
      worst.cls !== "ok" ? (() => { const d = status(worst.b).due || parseDate(worst.b.nextDue); return d ? el("span", { class: "mdue " + worst.cls, text: `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}` }) : null; })() : null];
  }

  // Grid groups, top to bottom. The umbrella gets its own row because it covers everything.
  const gridGroup = (h) => h.kind === "vehicle" ? "car" : h.ownership === "manage" ? "managed" : "invest";
  const GRID_ORDER = { invest: 0, managed: 1, car: 2 };
  const GRID_TITLE = { invest: "Investment properties", car: "Car", managed: "Managed for others" };

  function renderMatrix() {
    const box = $("#matrix");
    const rows = holdings.filter(h => h.kind !== "personal" && !isRented(h)).sort((a, b) =>
      GRID_ORDER[gridGroup(a)] - GRID_ORDER[gridGroup(b)] || nextDueKey(a) - nextDueKey(b) || holdingLabel(a).localeCompare(holdingLabel(b)));
    if (!rows.length) { box.replaceChildren(el("div", { class: "missing", style: "padding:12px", text: "Add a property or vehicle to see its status here." })); return; }
    const head = el("tr", null, el("th", { scope: "col", class: "mrow-h", text: "" }), MCOLS.map(c => el("th", { scope: "col", text: c.label })));
    const umbrellas = bills.filter(b => b.category === "umbrella_insurance");
    const body = [];
    const groupHead = (title, cls) => body.push(el("tr", { class: "mgroup " + (cls || "") }, el("th", { colspan: String(MCOLS.length + 1), scope: "colgroup", text: title })));
    const umbrellaRow = () => {
      if (!umbrellas.length) return;
      groupHead("Umbrella");
      const u = umbrellas[0];
      body.push(el("tr", { class: "mumbrella" },
        el("th", { scope: "row", class: "mrow-h" }, el("span", { class: "mname", text: "Umbrella · " + (u.provider || "policy") }), el("span", { class: "msub", text: "Covers all properties and cars" })),
        el("td", { colspan: String(MCOLS.length), class: "mspan" },
          el("span", { class: "mspan-in" }, statusButton("Umbrella", umbrellas),
            el("span", { class: "mspan-text", text: (() => { const st = cellLook(u); const end = parseDate(u.periodEnd || u.nextDue); return st.word + (end ? ` · renews ${fmtDate(end)}` : ""); })() })))));
    };
    let lastGroup = null, umbDone = false;
    for (const h of rows) {
      const g = gridGroup(h);
      if (g !== lastGroup) {
        if (g === "car" && !umbDone) { umbrellaRow(); umbDone = true; }
        groupHead(GRID_TITLE[g], g === "managed" ? "dim" : "");
        lastGroup = g;
      }
      const grp = catGroup(h);
      const mine = billsFor(h).filter(b => b.category !== "umbrella_insurance");
      const cells = MCOLS.map(c => {
        const inCol = mine.filter(b => c.cats.includes(b.category));
        if (!inCol.length) {
          if ((MREQ[grp] || []).includes(c.key)) {
            const catKey = { tax: grp === "vehicle" ? "registration" : "property_tax", ins: grp === "vehicle" ? "car_insurance" : "home_insurance" }[c.key];
            return el("td", null, el("button", { class: "dot miss big", type: "button", title: `${c.label}: no record. Mark it paid`, "aria-label": `${holdingLabel(h)}, ${c.label}: no record. Mark it paid`, text: "+", onclick: () => quickPaid(h, catKey) }));
          }
          return el("td", null, el("span", { class: "na", "aria-label": "Not applicable", text: (MAPPLIES[grp] || []).includes(c.key) ? "·" : "" }));
        }
        return el("td", null, statusButton(`${holdingLabel(h)}, ${c.label}`, inCol));
      });
      const sub = h.kind === "vehicle" ? "" : h.ownership === "manage" ? "for " + (h.ownerName || "owner") : [h.city].filter(Boolean).join("");
      body.push(el("tr", { class: g === "managed" ? "dim" : "" }, el("th", { scope: "row", class: "mrow-h" }, el("span", { class: "mname", text: holdingLabel(h) }), sub ? el("span", { class: "msub", text: sub }) : null), cells));
    }
    if (!umbDone) umbrellaRow();
    box.replaceChildren(el("table", { class: "matrix" }, el("thead", null, head), el("tbody", null, body)));
  }


  function render() {
    renderMatrix();
    renderSummary();
    document.querySelectorAll(".tab").forEach(t => t.setAttribute("aria-selected", String(t.dataset.tab === tab)));
    const main = $("#main"); main.replaceChildren();
    renderUpcoming(main);
    renderHoldings(main);
  }

  document.querySelectorAll(".tab").forEach(t => t.addEventListener("click", () => {
    tab = t.dataset.tab; try { localStorage.setItem("pat-tab", tab); } catch (e) {} render();
  }));

  // ---------- dialogs ----------
  const dlg = $("#dlg"), inner = $("#dlg-inner");
  function openDialog(title, body, foot) {
    inner.replaceChildren(
      el("div", { class: "dlg-head" }, el("h2", { text: title }), el("button", { class: "x", type: "button", "aria-label": "Close", text: "×", onclick: () => dlg.close() })),
      el("div", { class: "dlg-body" }, body),
      foot ? el("div", { class: "dlg-foot" }, foot) : null
    );
    if (!dlg.open) dlg.showModal();
  }
  function field(label, input) { return el("div", { class: "field" }, el("label", { for: input.id, text: label }), input); }
  function input(id, value, attrs) { return el("input", Object.assign({ id, value: value ?? "" }, attrs || {})); }
  function select(id, options, value) {
    const s = el("select", { id }, options.map(([v, l]) => el("option", { value: v, text: l })));
    if (value != null) s.value = value; return s;
  }
  function deleteButton(onConfirm) {
    let armed = false, timer;
    const b = el("button", { class: "btn danger", type: "button", text: "Delete", onclick: () => {
      if (!armed) { armed = true; b.classList.add("armed"); b.textContent = "Tap again to delete"; timer = setTimeout(() => { armed = false; b.classList.remove("armed"); b.textContent = "Delete"; }, 4000); return; }
      clearTimeout(timer); onConfirm();
    } });
    return b;
  }

  // Bill form. `draft` may carry AI-extracted values and a pending new vehicle/property.
  function openBill(b, opts = {}) {
    const isNew = !b.id;
    const pendingNew = opts.newHolding || null; // {kind, ...}
    const holdOpts = holdings.slice().sort((x, y) => x.kind.localeCompare(y.kind) || holdingLabel(x).localeCompare(holdingLabel(y)))
      .map(h => [h.id, (h.kind === "vehicle" ? "🚗 " : "🏠 ") + holdingLabel(h)]);
    if (pendingNew) holdOpts.unshift(["__new__", "+ New " + pendingNew.kind + ": " + holdingLabel(pendingNew)]);
    if (!holdOpts.length) holdOpts.push(["", "Add a property or vehicle first"]);
    const fHold = select("f-hold", holdOpts, pendingNew && !b.holdingId ? "__new__" : (b.holdingId || holdOpts[0][0]));
    const kindOf = () => fHold.value === "__new__" ? catGroup(pendingNew) : catGroup(holdings.find(h => h.id === fHold.value));
    const fCat = select("f-cat", CATS[kindOf()], b.category);
    fHold.addEventListener("change", () => { const prev = fCat.value; fCat.replaceChildren(...CATS[kindOf()].map(([v, l]) => el("option", { value: v, text: l }))); fCat.value = prev; if (!fCat.value) fCat.selectedIndex = 0; });
    const fProv = input("f-prov", b.provider, { placeholder: "e.g. Miami-Dade Tax Collector, Geico" });
    const fAcct = input("f-acct", b.account, { placeholder: "Policy, folio or account number" });
    const fAmt = input("f-amt", b.amount, { type: "number", step: "0.01", min: "0", inputmode: "decimal", placeholder: "0.00" });
    const fFreq = select("f-freq", FREQS.map(f => [f[0], f[1]]), b.frequency || "annual");
    const fDue = input("f-due", b.nextDue, { type: "date" });
    const fEnd = input("f-end", b.periodEnd, { type: "date" });
    const fNotes = el("textarea", { id: "f-notes" }); fNotes.value = b.notes || "";
    // Payment plan: the amount above is the full premium; split it into installments.
    let planRows = (planOf(b) || []).map(x => ({ ...x }));
    const fPlan = select("f-plan", [["1", "Pay in full"], ["2", "2 payments"], ["3", "3 payments"], ["4", "4 payments"]], String(planRows.length || 1));
    const planBox = el("div", { class: "plan" });
    function defaultPlan(n) {
      const total = Number(fAmt.value) || 0, start = parseDate(fDue.value) || today();
      const term = FREQ_MONTHS[fFreq.value] || 12, step = Math.max(1, Math.floor(term / n));
      const each = Math.floor(total / n * 100) / 100;
      return Array.from({ length: n }, (_, k) => ({ due: iso(addMonths(start, k * step)), amount: k === n - 1 ? Math.round((total - each * (n - 1)) * 100) / 100 : each }));
    }
    function drawPlan() {
      const n = Number(fPlan.value);
      fDue.disabled = n > 1;
      if (n <= 1) { planRows = []; planBox.replaceChildren(); return; }
      if (planRows.length !== n) planRows = defaultPlan(n);
      planBox.replaceChildren(
        el("div", { class: "plan-row plan-head" }, el("span"), el("span", { text: "Due" }), el("span", { text: "Amount" }), el("span")),
        ...planRows.map((r, k) => el("div", { class: "plan-row" },
          el("span", { class: "plan-n", text: String(k + 1) }),
          input(`f-pd-${k}`, r.due, { type: "date", "aria-label": `Payment ${k + 1} due date`, disabled: !!r.paidOn, onchange: (e) => { r.due = e.target.value || null; } }),
          input(`f-pa-${k}`, r.amount, { type: "number", step: "0.01", min: "0", inputmode: "decimal", "aria-label": `Payment ${k + 1} amount`, disabled: !!r.paidOn, onchange: (e) => { r.amount = e.target.value === "" ? null : Number(e.target.value); } }),
          el("span", { class: "plan-s", text: r.paidOn ? "✓ Paid" : "" }))),
        el("div", { class: "missing", text: "Filled in evenly to start. Change the dates and amounts to match your plan." }));
    }
    fPlan.addEventListener("change", () => { planRows = []; drawPlan(); });
    drawPlan();

    const body = [];
    if (opts.aiNote) body.push(el("div", { class: "ai-note", text: opts.aiNote }));
    if (b.photoId || opts.previewUrl) {
      const img = el("img", { alt: "Scanned document" });
      const link = el("a", { target: "_blank", rel: "noopener", text: "Open full document" });
      if (opts.previewUrl) img.src = opts.previewUrl;
      else photoUrl(b.photoId).then(u => { if (u) { img.src = u; link.href = u; } else link.textContent = "Photo not found"; });
      body.push(el("div", { class: "photo" }, img,
        b.photoId ? link : el("span", { class: "missing", text: "Photo will be saved with this bill." })));
    }
    body.push(field("Property or vehicle", fHold),
      el("div", { class: "two" }, field("Type", fCat), field("Paid to", fProv)),
      el("div", { class: "two" }, field("Amount (USD)", fAmt), field("How often", fFreq)),
      el("div", { class: "two" }, field("Next due date", fDue), field(kindOf() === "vehicle" && fCat.value === "lease" ? "Lease ends" : "Ends (policy, registration or lease)", fEnd)),
      field("Payment plan", fPlan), planBox,
      field("Policy or account #", fAcct),
      field("Notes", fNotes));
    if (b.history && b.history.length) {
      body.push(el("div", { class: "field" }, el("label", { text: "Payments" }),
        el("div", { class: "mini" }, b.history.map(p => el("div", { class: "mini-row", style: "cursor:default" },
          el("div", { class: "t", text: fmtDate(parseDate(p.paidOn)) + (p.forDue ? ` · for ${fmtDate(parseDate(p.forDue))}` : "") + (p.note ? ` · ${p.note}` : "") }),
          el("span", { class: "amt", text: money(p.amount) }))))));
    } else if (b.lastPaid) body.push(el("div", { class: "missing", text: "Last marked paid " + fmtDate(parseDate(b.lastPaid)) }));

    const save = el("button", { class: "btn primary", type: "button", text: isNew ? "Save bill" : "Save changes", onclick: async () => {
      if (!fHold.value) { toast("Add a property or vehicle first."); return; }
      save.disabled = true;
      try {
        let holdingId = fHold.value;
        if (holdingId === "__new__") { holdingId = await saveHolding(pendingNew); }
        const data = {
          holdingId, category: fCat.value, provider: fProv.value.trim(), account: fAcct.value.trim(),
          amount: fAmt.value === "" ? null : Number(fAmt.value), frequency: fFreq.value,
          nextDue: fDue.value || null, periodEnd: fEnd.value || null, notes: fNotes.value.trim(),
          photoId: b.photoId || opts.photoId || null, lastPaid: b.lastPaid || null, history: b.history || [],
          updatedAt: new Date().toISOString()
        };
        const inst = Number(fPlan.value) > 1 ? planRows.map(r => ({ due: r.due || null, amount: r.amount ?? null, ...(r.paidOn ? { paidOn: r.paidOn } : {}) })) : null;
        data.installments = inst;
        if (inst) { const nx = inst.find(x => !x.paidOn); if (nx && nx.due) data.nextDue = nx.due; }
        if (opts.photoPromise && !data.photoId) { try { const up = await opts.photoPromise; if (up) data.photoId = up.id; } catch (e) {} }
        const ref = isNew ? db.collection("bills").doc() : db.doc("bills/" + b.id);
        await ref.set(data);
        dlg.close(); toast(isNew ? "Bill saved" : "Changes saved");
      } catch (e) { save.disabled = false; toast(e?.code === "invalid_argument" ? "You don't have permission to edit this tracker." : "Couldn't save. Check your connection and try again."); }
    } });
    const cancel = el("button", { class: "btn", type: "button", text: "Cancel", onclick: () => dlg.close() });
    const left = isNew ? el("span") : deleteButton(async () => { try { await db.doc("bills/" + b.id).delete(); dlg.close(); toast("Bill deleted"); } catch (e) { toast("Couldn't delete. Try again."); } });
    openDialog(isNew ? (opts.aiNote ? "Check what I found" : "Add a bill") : (CAT_LABEL[b.category] || "Bill"), body, [left, el("div", { class: "grp" }, cancel, save)]);
  }

  async function saveHolding(h) {
    const { id, ...rest } = h;
    const newId = id || slug((h.kind === "vehicle" ? "car-" : "home-") + holdingLabel(h)) + "-" + Math.random().toString(36).slice(2, 6);
    await db.doc("holdings/" + newId).set({ ...rest, updatedAt: new Date().toISOString() });
    return newId;
  }

  function openHolding(h) {
    const isNew = !h.id;
    const kind = h.kind || "property";
    let fields, collect;
    if (kind === "vehicle") {
      const fy = input("h-year", h.year, { inputmode: "numeric", placeholder: "2024" });
      const fm = input("h-make", h.make, { placeholder: "Toyota" });
      const fmo = input("h-model", h.model, { placeholder: "RAV4" });
      const fp = input("h-plate", h.plate, { placeholder: "ABC1234" });
      const fv = input("h-vin", h.vin, { placeholder: "17 characters" });
      const fs = input("h-state", h.state, { placeholder: "FL" });
      const fl = input("h-lessor", h.lessor, { placeholder: "e.g. Chase Auto, Kia Finance" });
      const fph = input("h-phone", h.phone, { placeholder: "Lessor phone" });
      const fcol = input("h-color", h.color, { placeholder: "Optional" });
      const fn = el("textarea", { id: "h-notes", placeholder: "Anything else: key fob code, toll tag, roadside assistance…" }); fn.value = h.note || "";
      fields = [el("div", { class: "two" }, field("Year", fy), field("Make", fm)), el("div", { class: "two" }, field("Model", fmo), field("Plate", fp)),
        el("div", { class: "two" }, field("VIN", fv), field("Registered in (state)", fs)),
        el("div", { class: "two" }, field("Leased / financed by", fl), field("Lessor phone", fph)), field("Color", fcol), field("Notes", fn),
        el("div", { class: "missing", text: "Policy numbers, account numbers and dates come from each bill. Edit them by tapping the tile." })];
      collect = () => ({ kind, year: fy.value.trim(), make: fm.value.trim(), model: fmo.value.trim(), plate: fp.value.trim(), vin: fv.value.trim(), state: fs.value.trim(),
        lessor: fl.value.trim(), phone: fph.value.trim(), color: fcol.value.trim(), note: fn.value.trim() });
    } else {
      const fst = input("h-street", h.street, { placeholder: "123 Main St" });
      const fc = input("h-city", h.city, { placeholder: "City" });
      const fs = input("h-state", h.state, { placeholder: "FL" });
      const fz = input("h-zip", h.zip, { inputmode: "numeric" });
      const fe = input("h-est", h.estimate, { type: "number", inputmode: "numeric", placeholder: "Optional" });
      const fo = select("h-own", [["own", "I own it"], ["manage", "I manage it for someone"], ["rent", "I rent it"]], h.ownership || "own");
      const fon = input("h-owner", h.ownerName, { placeholder: "e.g. a parent or client" });
      const ownerField = field("Owner's name", fon);
      const syncOwner = () => { ownerField.hidden = fo.value !== "manage"; };
      fo.addEventListener("change", syncOwner); syncOwner();
      fields = [field("Street address", fst), el("div", { class: "two" }, field("City", fc), field("State", fs)), el("div", { class: "two" }, field("ZIP", fz), field("Ownership", fo)), ownerField, field("Estimated value", fe)];
      collect = () => ({ kind, ownership: fo.value, ownerName: fo.value === "manage" ? fon.value.trim() : "", street: fst.value.trim(), city: fc.value.trim(), state: fs.value.trim(), zip: fz.value.trim(), estimate: fe.value === "" ? null : Number(fe.value), source: h.source || "manual" });
    }
    const save = el("button", { class: "btn primary", type: "button", text: "Save", onclick: async () => {
      save.disabled = true;
      try { await saveHolding({ ...(h.id ? { id: h.id } : {}), ...collect() }); dlg.close(); toast("Saved"); }
      catch (e) { save.disabled = false; toast("Couldn't save. Try again."); }
    } });
    const count = h.id ? bills.filter(b => b.holdingId === h.id).length : 0;
    const left = isNew ? el("span") : deleteButton(async () => {
      try { for (const b of bills.filter(b => b.holdingId === h.id)) await db.doc("bills/" + b.id).delete(); await db.doc("holdings/" + h.id).delete(); dlg.close(); toast("Deleted"); }
      catch (e) { toast("Couldn't delete. Try again."); }
    });
    const body = [...fields];
    if (count) body.push(el("div", { class: "missing", text: `Deleting also removes its ${count} bill${count === 1 ? "" : "s"}.` }));
    openDialog(isNew ? (kind === "vehicle" ? "Add a vehicle" : "Add a property") : "Edit " + holdingLabel(h), body,
      [left, el("div", { class: "grp" }, el("button", { class: "btn", type: "button", text: "Cancel", onclick: () => dlg.close() }), save)]);
  }

  function markPaid(b) {
    const h = holdings.find(x => x.id === b.holdingId);
    const inst = nextInst(b);
    const fDate = input("p-date", iso(today()), { type: "date" });
    const fAmt = input("p-amt", dueAmount(b) ?? "", { type: "number", step: "0.01", min: "0", inputmode: "decimal" });
    const fNote = input("p-note", "", { placeholder: "Optional, e.g. paid by check #1042" });
    const months = FREQ_MONTHS[b.frequency];
    const save = el("button", { class: "btn primary", type: "button", text: "Save payment", onclick: async () => {
      save.disabled = true;
      const paidOn = fDate.value || iso(today());
      const patch = { lastPaid: paidOn, updatedAt: new Date().toISOString() };
      let forDue = b.nextDue || null, msg;
      if (inst) {
        forDue = inst.due || forDue;
        let plan = planOf(b).map((x, k) => k === inst.i ? { ...x, paidOn } : x);
        let nx = plan.find(x => !x.paidOn);
        if (!nx) { // the whole term is paid: the same plan repeats next term
          const shift = months || 12;
          plan = plan.map(x => ({ due: x.due ? iso(addMonths(parseDate(x.due), shift)) : null, amount: x.amount }));
          nx = plan[0];
        }
        patch.installments = plan; patch.nextDue = nx.due || b.nextDue || null;
        msg = `Payment ${inst.i + 1} of ${inst.n} saved.` + (patch.nextDue ? ` Next due ${fmtDate(parseDate(patch.nextDue))}` : "");
      } else {
        let next = b.nextDue;
        const d = parseDate(b.nextDue);
        if (months && d) { let n = addMonths(d, months); while (daysUntil(n) < -months * 31) n = addMonths(n, months); next = iso(n); }
        patch.nextDue = next;
        msg = months && next ? `Payment saved. Next due ${fmtDate(parseDate(next))}` : "Payment saved";
      }
      const entry = { paidOn, forDue, amount: fAmt.value === "" ? null : Number(fAmt.value) };
      const note = [inst ? `Payment ${inst.i + 1} of ${inst.n}` : "", fNote.value.trim()].filter(Boolean).join(" · ");
      if (note) entry.note = note.slice(0, 120);
      patch.history = [entry, ...(b.history || [])].slice(0, 36);
      try {
        await db.doc("bills/" + b.id).update(patch);
        dlg.close(); toast(msg);
      } catch (e) { save.disabled = false; toast("Couldn't save. Try again."); }
    } });
    const forText = inst ? `This is payment ${inst.i + 1} of ${inst.n}` + (inst.due ? `, due ${fmtDate(parseDate(inst.due))}.` : ".")
      : b.nextDue ? `This payment is for ${fmtDate(parseDate(b.nextDue))}.` + (months ? " The next due date moves forward automatically." : "") : null;
    openDialog(`${CAT_LABEL[b.category] || "Bill"} · ${holdingLabel(h)}`, [
      el("div", { class: "two" }, field("Paid on", fDate), field("Amount paid (USD)", fAmt)),
      field("Note", fNote),
      forText ? el("div", { class: "missing", text: forText }) : null
    ], [el("span"), el("div", { class: "grp" }, el("button", { class: "btn", type: "button", text: "Cancel", onclick: () => dlg.close() }), save)]);
  }

  // ---------- scanning ----------
  let scanForHolding = null;
  const fileIn = $("#file-in");
  function startScan(holdingId) { scanForHolding = holdingId || null; fileIn.value = ""; fileIn.click(); }
  $("#scan-btn").addEventListener("click", () => startScan(null));
  fileIn.addEventListener("change", () => { const f = fileIn.files && fileIn.files[0]; if (f) runScan(f, scanForHolding); });

  async function runScan(original, holdingId) {
    const ctl = new AbortController();
    const statusText = el("div", { text: "Reading the document…" });
    const previewUrl = URL.createObjectURL(original);
    openDialog("Scanning", [el("div", { class: "scan-status" }, el("img", { src: previewUrl, alt: "" }), el("div", { class: "spinner", "aria-hidden": "true" }), statusText)],
      [el("span"), el("button", { class: "btn", type: "button", text: "Stop", onclick: () => { ctl.abort(); dlg.close(); } })]);

    const file = await shrinkImage(original);
    const photoPromise = uploadPhoto(file).catch(() => null);
    const list = holdings.map(h => ({ id: h.id, kind: isRented(h) ? "rented home" : h.kind, label: h.kind === "vehicle" ? holdingLabel(h) + (h.vin ? " VIN " + h.vin : "") + (h.plate ? " plate " + h.plate : "") : [h.street, h.city, h.state, h.zip].filter(Boolean).join(", ") }));
    const prompt = `You are reading a photo of a household bill or document. It is one of: a property tax bill, a homeowners/condo insurance declaration or renewal, a flood insurance policy, an HOA/condo association statement, a car insurance card/declaration/renewal, a car lease statement, or a vehicle registration.

The owner's properties and vehicles (JSON):
${JSON.stringify(list)}
${holdingId ? `The owner said this document belongs to id "${holdingId}".` : ""}

Today is ${iso(today())}. Extract the details and reply with ONLY one JSON object, no other text:
{
 "category": one of "property_tax","home_insurance","flood_insurance","liability_insurance","hoa","rent","renters_insurance","utilities","car_insurance","lease","registration","other" (use "rent"/"renters_insurance"/"utilities" for a place marked rented),
 "holding_id": the id from the list that this document is about (match by address, unit number, VIN or plate; null if none match),
 "new_vehicle": if it is about a vehicle not in the list, {"year","make","model","vin","plate","state"} using strings (else null),
 "new_property": if it is about a property not in the list, {"street","city","state","zip"} (else null),
 "provider": who gets paid (tax collector, insurer, leasing company, DMV),
 "account": policy number, folio/parcel number, or account number, as a string or null,
 "amount": the amount due for one payment as a number (for tax bills use the gross amount due by the final deadline; for insurance the total premium for the term unless a monthly installment is shown),
 "frequency": one of "monthly","quarterly","semiannual","annual","once",
 "next_due_date": "YYYY-MM-DD" or null — the next payment deadline on or after today if shown,
 "period_end": "YYYY-MM-DD" or null — policy expiration or registration expiration,
 "installments": if a payment plan or installment schedule is shown (2, 3 or 4 payments), every payment for this term in order as [{"due_date": "YYYY-MM-DD", "amount": number}], including ones already paid; otherwise null. When there is a plan, "amount" is still the full premium for the term,
 "notes": short notes worth keeping (discount deadlines, installment schedule, coverage limits, deductible), max 200 characters,
 "readable": true if this was a readable bill/document, false otherwise
}`;
    let r;
    try {
      try {
        r = await readBillWithApi(prompt, file, ctl.signal);
      } catch (e) {
        if (e?.code !== "not_set_up") throw e;
        r = await readWithClaudeApp(prompt, file, previewUrl);
        if (r === null) return; // closed
      }
    } catch (e) {
      if (e?.code === "cancelled" || ctl.signal.aborted) return;
      const msg = e?.code === "rate_limited" ? "Too many scans right now. Wait a minute and try again."
        : e?.code === "bad_reply" ? "That reply didn't have the bill details in it. Try again, or enter it by hand."
        : e?.code === "network" ? "No connection. Check your internet and try again."
        : "I couldn't read that photo. Try again with better light, or enter it by hand.";
      openDialog("Couldn't scan", [el("p", { text: msg })], [el("span"), el("div", { class: "grp" },
        el("button", { class: "btn", type: "button", text: "Enter by hand", onclick: () => openBill({ holdingId }, { previewUrl, photoPromise }) }),
        el("button", { class: "btn primary", type: "button", text: "Try another photo", onclick: () => startScan(holdingId) }))]);
      return;
    }
    if (!dlg.open) return; // stopped
    r = r && typeof r === "object" ? r : {};
    const str = (v) => (v == null ? "" : String(v)).trim();
    const dateOk = (v) => /^\d{4}-\d{2}-\d{2}$/.test(str(v)) ? str(v) : null;
    let hid = holdingId || (holdings.some(h => h.id === r.holding_id) ? r.holding_id : null);
    let newHolding = null;
    if (!hid && r.new_vehicle && typeof r.new_vehicle === "object") {
      const v = r.new_vehicle; newHolding = { kind: "vehicle", year: str(v.year), make: str(v.make), model: str(v.model), vin: str(v.vin), plate: str(v.plate), state: str(v.state) };
    } else if (!hid && r.new_property && typeof r.new_property === "object") {
      const p = r.new_property; newHolding = { kind: "property", street: str(p.street), city: str(p.city), state: str(p.state), zip: str(p.zip), source: "scan" };
    }
    const cat = CAT_LABEL[r.category] ? r.category : "other";
    const amt = Number(r.amount);
    const draft = {
      holdingId: hid, category: cat, provider: str(r.provider).slice(0, 120), account: str(r.account).slice(0, 80),
      amount: isFinite(amt) && amt > 0 ? Math.round(amt * 100) / 100 : "", frequency: FREQ_MONTHS[r.frequency] !== undefined ? r.frequency : "annual",
      nextDue: dateOk(r.next_due_date), periodEnd: dateOk(r.period_end), notes: str(r.notes).slice(0, 300),
      installments: Array.isArray(r.installments) && r.installments.length > 1
        ? r.installments.slice(0, 4).map(x => { const a = Number(x && x.amount); return { due: dateOk(x && x.due_date), amount: isFinite(a) && a > 0 ? Math.round(a * 100) / 100 : null }; }) : null
    };
    if (draft.installments && !draft.amount) draft.amount = Math.round(draft.installments.reduce((t, x) => t + (x.amount || 0), 0) * 100) / 100 || "";
    // A photo of something already tracked (e.g. the payment plan for a policy) updates that bill instead of adding a new one.
    const existing = hid && !newHolding ? bills.find(x => x.holdingId === hid && x.category === cat && (!draft.account || !x.account || x.account === draft.account)) : null;
    if (existing && r.readable !== false) {
      const merged = { ...existing };
      for (const [k, v] of Object.entries(draft)) if (v !== "" && v != null && k !== "holdingId") merged[k] = v;
      if (draft.installments) merged.installments = draft.installments.map(x => { const old = (existing.installments || []).find(o => o.due === x.due); return old && old.paidOn ? { ...x, paidOn: old.paidOn } : x; });
      openBill(merged, { aiNote: `This matches your ${CAT_LABEL[cat]} for ${holdingLabel(holdings.find(h => h.id === hid))}, so I filled it into that bill instead of adding a new one. Check the changes, then save.` + (draft.installments ? " Mark any installments you've already paid after saving." : ""), previewUrl, photoPromise });
      return;
    }
    const note = r.readable === false ? "This didn't look like a bill I recognize. Fill in what you can."
      : "I read this from your photo. Check the amount and dates, then save." + (newHolding ? ` It looks like a ${newHolding.kind} you haven't added yet, so I'll create it when you save.` : "");
    openBill(draft, { aiNote: note, previewUrl, photoPromise, newHolding });
  }

  $("#add-btn").addEventListener("click", () => {
    openDialog("What do you want to add?", [
      el("button", { class: "btn", type: "button", text: "A bill or policy", onclick: () => openBill({ holdingId: null }) }),
      el("button", { class: "btn", type: "button", text: "A property", onclick: () => openHolding({ kind: "property" }) }),
      el("button", { class: "btn", type: "button", text: "A vehicle", onclick: () => openHolding({ kind: "vehicle" }) })
    ]);
  });

  // Free route when the Claude API isn't set up: send the photo and instructions to the Claude app,
  // then paste Claude's reply back here. Resolves to the parsed reply, or null if closed.
  function readWithClaudeApp(prompt, file, previewUrl) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (v) => { if (!settled) { settled = true; resolve(v); } };
      dlg.addEventListener("close", () => finish(null), { once: true });
      const shareFile = new File([file], "bill.jpg", { type: file.type || "image/jpeg" });
      const canShare = !!(navigator.canShare && navigator.canShare({ files: [shareFile] }));
      const copy = async () => { try { await navigator.clipboard.writeText(prompt); return true; } catch (e) { return false; } };
      const sendBtn = el("button", { class: "btn primary", type: "button", text: canShare ? "1. Send photo to Claude" : "1. Copy instructions", onclick: async () => {
        const copied = await copy();
        if (canShare) {
          try { await navigator.share({ files: [shareFile], text: prompt }); } catch (e) { if (e.name !== "AbortError") toast("Couldn't open the share menu."); return; }
          toast(copied ? "If Claude didn't get the text, paste it: it's copied." : "Sent");
        } else toast(copied ? "Instructions copied. Paste them in Claude with the photo." : "Couldn't copy. Select the text below.");
      } });
      const reply = el("textarea", { id: "chat-reply", placeholder: "Paste Claude's whole reply here", style: "min-height:110px" });
      const useBtn = el("button", { class: "btn primary", type: "button", text: "Use this reply", onclick: () => {
        try { const r = parseJsonReply(reply.value); finish(r); } catch (e) { toast("That doesn't look like Claude's JSON reply. Paste the whole message."); }
      } });
      const promptBox = el("details", null, el("summary", { class: "missing", text: "Show the instructions" }), el("pre", { style: "white-space:pre-wrap;font-size:0.75rem;max-height:200px;overflow:auto", text: prompt }));
      openDialog("Read it with the Claude app", [
        el("div", { class: "scan-status" }, el("img", { src: previewUrl, alt: "" }), el("div", { class: "missing", text: "Automatic reading isn't set up yet, so this uses your Claude app (no extra cost)." })),
        sendBtn,
        el("div", { class: "missing" }, canShare ? "Pick Claude in the share menu and send. " : "Open ", canShare ? null : el("a", { href: "https://claude.ai/new", target: "_blank", rel: "noopener", text: "Claude" }), canShare ? null : ", attach this photo and paste the instructions. ", "When Claude replies, copy its whole reply and come back."),
        field("2. Paste Claude's reply", reply),
        promptBox
      ], [el("button", { class: "btn", type: "button", text: "Enter by hand", onclick: () => { finish(null); openBill({}, { previewUrl, photoPromise: uploadPhoto(file).catch(() => null) }); } }), el("div", { class: "grp" }, useBtn)]);
    });
  }

  // ---------- settings: backup, sign out ----------
  $("#settings-btn").addEventListener("click", () => {
    const fileImp = el("input", { type: "file", accept: "application/json,.json", hidden: true });
    const status = el("div", { class: "missing", text: "" });
    fileImp.addEventListener("change", async () => {
      const f = fileImp.files && fileImp.files[0]; if (!f) return;
      try {
        status.textContent = "Reading the file…";
        const obj = JSON.parse(await f.text());
        const res = await importBackup(obj, (m) => { status.textContent = m; });
        status.textContent = `Imported ${res.docs} records and ${res.photos} photos.`;
        toast("Import done");
      } catch (e) { status.textContent = "Import failed: " + (e.message || e); }
    });
    const exportBtn = el("button", { class: "btn", type: "button", text: "Download a backup (no photos)", onclick: () => {
      const blob = new Blob([JSON.stringify(allDocs(), null, 2)], { type: "application/json" });
      const a = el("a", { href: URL.createObjectURL(blob), download: `tracker-backup-${iso(today())}.json` });
      document.body.append(a); a.click(); a.remove();
    } });
    openDialog("Settings", [
      el("div", { class: "missing", text: mode === "local" ? "Preview mode: data is saved in this browser only." : "Signed in as " + (signedInEmail || "you") + ". Data syncs across your devices." }),
      el("button", { class: "btn", type: "button", text: "Import a backup file", onclick: () => fileImp.click() }), fileImp, status,
      exportBtn,
      mode === "local" ? null : el("button", { class: "btn danger", type: "button", text: "Sign out", onclick: () => signOut() })
    ]);
  });

  // ---------- sign in ----------
  let signedInEmail = "";
  function showLogin() {
    document.body.classList.add("signed-out");
    const email = input("l-email", "", { type: "email", autocomplete: "username", placeholder: "you@example.com" });
    const pass = input("l-pass", "", { type: "password", autocomplete: "current-password" });
    const msg = el("div", { class: "missing", role: "status" });
    const go = el("button", { class: "btn primary", type: "submit", text: "Sign in" });
    const form = el("form", { class: "card login", onsubmit: async (e) => {
      e.preventDefault(); go.disabled = true; msg.textContent = "";
      try { await signIn(email.value.trim(), pass.value); location.reload(); }
      catch (err) { go.disabled = false; msg.textContent = "That email and password didn't work."; }
    } },
      el("h3", { text: "Sign in" }), field("Email", email), field("Password", pass), go, msg,
      el("button", { class: "btn small", type: "button", text: "Forgot password?", onclick: async () => {
        if (!email.value.trim()) { msg.textContent = "Type your email first."; return; }
        try { await sendReset(email.value.trim()); msg.textContent = "Check your email for a reset link."; } catch (err) { msg.textContent = "Couldn't send the email. Try again later."; }
      } }));
    $("#main").replaceChildren(form);
  }
  onPasswordRecovery(() => {
    const p = input("n-pass", "", { type: "password", autocomplete: "new-password", minlength: "8" });
    openDialog("Choose a new password", [field("New password (8+ characters)", p)], [el("span"), el("button", { class: "btn primary", type: "button", text: "Save", onclick: async () => {
      if (p.value.length < 8) { toast("Use at least 8 characters."); return; }
      try { await setPassword(p.value); dlg.close(); toast("Password changed"); } catch (e) { toast("Couldn't change it. Try again."); }
    } })]);
  });

  // ---------- boot ----------
  (async () => {
    const user = await currentUser();
    if (!user) { showLogin(); return; }
    signedInEmail = user.email || "";
    if (mode === "local") notice("Preview mode: nothing is synced. Add your Supabase settings to use your real data.");
    let gotH = false, gotB = false;
    const timer = setTimeout(() => { if (!gotH || !gotB) notice("Your data is taking a while to load. It will appear once the connection catches up."); }, 10000);
    const done = () => { if (gotH && gotB) { clearTimeout(timer); if (mode !== "local") notice(""); } };
    db.collection("holdings").onSnapshot(s => { holdings = s.docs.map(d => ({ id: d.id, ...d.data() })); gotH = true; done(); render(); },
      e => { clearTimeout(timer); notice("Couldn't load your properties and vehicles. Check your connection and reopen the app."); });
    db.collection("bills").onSnapshot(s => { bills = s.docs.map(d => ({ id: d.id, ...d.data() })); gotB = true; done(); render(); },
      e => { clearTimeout(timer); notice("Couldn't load your bills. Check your connection and reopen the app."); });
    $("#scan-btn").hidden = false;
    render();
  })();
})();
