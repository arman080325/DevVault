/* One function per section. Each returns HTML from the rows in data.js and the UI state in S. */
const S = {
  range: 30, fbTab: "open", fbCat: "", fbSev: "", fbQ: "", fbView: "list", fbSel: "FB-24", fbOpen: false,
  tTab: "all", tPage: 0, tQ: "", tSel: new Set(), uTab: "all", uQ: "", uSort: { k: "last", d: -1 }, uPage: 0,
  logLevel: "", auArea: "", auQ: "", url: "", urlResult: "", state: "signin", notes: {}, reply: {}
};
const open = (f) => f.status !== "resolved" && f.status !== "wont_fix";
const userOf = (id) => users.find((u) => u.id === id);
const resOf = (id) => resources.filter((r) => "u" + r.u === id);
const active = () => testers.filter((t) => t.status === "active");
const metaRate = () => { const a = providers.reduce((s, p) => s + p.ok, 0), b = providers.reduce((s, p) => s + p.req, 0); return (a / b) * 100; };

function gate() {
  const crit = feedback.filter((f) => open(f) && f.severity === "critical").length;
  const high = feedback.filter((f) => open(f) && f.severity === "high").length;
  const act = active().length, eng = active().filter((t) => userOf(t.user).count >= 10).length, m = metaRate();
  const manual = signoffs.map((s) => ({ id: s.id, name: s.name, short: s.short, ok: s.done, val: s.done ? "Signed" : "Not yet", goal: s.done ? `Signed by ${s.by} on ${day(s.at)}` : "Goal: signed off", m: s.done ? 1 : -1, todo: `Run and sign off the ${s.short.toLowerCase()}`, go: s.id === "restore" ? "recovery" : "release", manual: s }));
  return [
    { name: "No critical reports open", short: "Critical reports", ok: crit === 0, val: String(crit), goal: "Goal: 0", m: (0.5 - crit) / 4, todo: `Close ${plural(crit, "critical report")}`, go: "feedback" },
    { name: "Two or fewer high reports open", short: "High reports", ok: high <= 2, val: String(high), goal: "Goal: 2 or fewer", m: (2.5 - high) / 5, todo: `Close ${plural(high - 2, "high report")}`, go: "feedback" },
    { name: "At least 30 active testers", short: "Active testers", ok: act >= 30, val: String(act), goal: "Goal: 30 or more", m: (act - 29.5) / 15, todo: `Add ${plural(30 - act, "active tester")}`, go: "testers" },
    { name: "70% of testers saved 10 links", short: "Saved 10 links", ok: pct(eng, act) >= 70, val: pct(eng, act) + "%", goal: "Goal: 70% or more", m: (pct(eng, act) - 69.5) / 30, todo: "Help more testers save 10 links", go: "testers" },
    { name: "95% of link lookups succeed", short: "Link lookups", ok: m >= 95, val: m.toFixed(1) + "%", goal: "Goal: 95% or more", m: (m - 94.9) / 5, todo: "Fix failing lookups", go: "metadata" },
    { name: "Fewer than 5 lost saves this week", short: "Lost saves", ok: deadLetters < 5, val: String(deadLetters), goal: "Goal: fewer than 5", m: (4.5 - deadLetters) / 5, todo: "Recover lost saves", go: "health" },
    ...manual
  ];
}
/* One row, one rule: a marker right of the goal line is met. "Fewer is better" goals are flipped, so the rule never changes. */
const gauge = (p) => { const at = 60 + Math.sign(p.m) * (13 + 17 * Math.min(1, Math.abs(p.m))) * (p.m < 0 ? 1.4 : 1); return `<span class="gauge" aria-hidden="true" style="--at:${at.toFixed(1)}%"><i class="gap" style="left:${Math.min(at, 60)}%;width:${Math.abs(at - 60)}%"></i><i class="line"></i><b>${p.val}</b></span>`; };
/* The ring has one segment per requirement, met ones first. */
function gateRing(list) {
  const n = list.length, met = list.filter((p) => p.ok).length, r = 62, step = 360 / n;
  const pt = (d) => { const a = ((d - 90) * Math.PI) / 180; return `${(75 + r * Math.cos(a)).toFixed(2)},${(75 + r * Math.sin(a)).toFixed(2)}`; };
  return `<div class="gring" role="img" aria-label="${met} of ${n} requirements met"><svg viewBox="0 0 150 150">${list.map((p, i) => `<path class="${p.ok ? "ok" : ""}" style="--i:${i}" d="M${pt(i * step + 4.5)}A${r},${r} 0 0 1 ${pt((i + 1) * step - 4.5)}" data-tip="${p.short}: ${p.ok ? "met" : "blocking"}"/>`).join("")}</svg><p><strong>${met}</strong>of ${n} met</p></div>`;
}
function lock(big) {
  const g = gate(), yes = g.filter((p) => p.ok), no = g.filter((p) => !p.ok), left = no.length;
  const act = (p) => (big && p.manual && (p.ok || p.id !== "restore" || drill.every((d) => d.done)) ? `<button class="btn" data-act="sign" data-v="${p.id}">${p.ok ? "Undo sign-off" : "Sign off"}</button>` : `<button class="link" data-act="go" data-v="${p.go}" aria-label="Open ${p.short}">Open${icon("right", 14)}</button>`);
  const row = (p, i) => `<li class="req ${p.ok ? "" : "no"}" data-req="${p.short}" style="--i:${i}"><span class="req-ic">${icon(p.ok ? "check" : "block", 18)}<span class="sr">${p.ok ? "Met" : "Blocking"}</span></span><span class="req-t"><b>${p.ok ? p.name : p.todo}</b><small>${p.ok ? "" : p.short + ". "}<span class="sr">Now: ${p.val}. </span>${p.goal}${big && p.manual ? `. Guide: docs/${p.manual.doc}` : ""}</small></span>${gauge(p)}${act(p)}</li>`;
  const rows = big ? [...no, ...yes] : no;
  return `${src("gate")}<div class="gate"><div class="gate-top">${gateRing([...yes, ...no])}<div class="gate-main"><div class="gate-h"><div><h2>${left ? `${left} ${left === 1 ? "thing blocks" : "things block"} version 1` : "Version 1 is ready to release"}</h2><p>${left ? "Each marker must cross the goal line." : `All ${g.length} requirements are met.`}</p></div>${big ? `<button class="btn main" data-act="ship" ${left ? "disabled" : ""}>${icon("lock", 16)}Release version 1</button>` : `<a class="btn" href="#release">Open release</a>`}</div>
  ${rows.length ? `<ul class="reqs"><li class="req-key" aria-hidden="true"><span><em>Not there yet</em><em>Goal met</em></span></li>${rows.map(row).join("")}</ul>` : ""}</div></div>
  ${big || !yes.length ? "" : `<div class="mets"><h3>${left ? "Already met" : "Requirements"}</h3><ul class="${yes.length > 6 ? "four" : ""}">${yes.map((p) => `<li class="req" data-req="${p.short}"><button data-act="go" data-v="${p.go}" aria-label="${p.name}: ${p.val}. Met"><span class="req-ic">${icon("check", 16)}</span><span>${p.short}<strong>${p.val}</strong></span></button></li>`).join("")}</ul></div>`}</div>`;
}

function attention() {
  const out = [];
  feedback.filter((f) => f.status === "new" && (f.severity === "critical" || f.severity === "high")).forEach((f) =>
    out.push({ tone: "bad", ic: "inbox", t: f.title, d: `${cap(f.severity)} report, ${ago(f.created)}`, act: "fb-go", v: f.id, cta: "Triage" }));
  live().filter((i) => i.sev < 3).forEach((i) => out.unshift({ tone: "bad", ic: "siren", t: i.title, d: `SEV-${i.sev} incident, ${PHASES[i.phase].toLowerCase()}`, act: "go", v: "incidents", cta: "Open" }));
  const ig = providers.find((p) => p.name === "Instagram");
  if (ig.ok / ig.req < 0.9) out.push({ tone: "warn", ic: "link", t: `Instagram lookups succeed ${pct(ig.ok, ig.req)}% of the time`, d: ig.set ? "A new token is set. Watch the next lookups" : "No access token is set", act: "go", v: "metadata", cta: "Look" });
  const stale = testers.filter((t) => t.status === "invited" && NOW - t.invited > 7 * DAY);
  if (stale.length) out.push({ tone: "warn", ic: "ticket", t: `${plural(stale.length, "invite")} unanswered for over a week`, d: "Send a reminder or free the places", act: "stale", v: "", cta: "Review" });
  signoffs.filter((s) => !s.done).forEach((s) => out.push({ tone: "warn", ic: "lock", t: s.name + " is not signed off", d: "Required for version 1", act: "go", v: s.id === "restore" ? "recovery" : "release", cta: "Open" }));
  return out;
}
const attList = (a) => `<ul class="rows">${a.map((x) => `<li><span style="color:var(--${x.tone})">${icon(x.ic)}</span><span class="grow"><b>${esc(x.t)}</b><br><small>${esc(x.d)}</small></span><button class="link" data-act="${x.act}" data-v="${x.v}" aria-label="${x.cta}: ${esc(x.t)}">${x.cta}${icon("right", 14)}</button></li>`).join("")}</ul>`;

const dayLabels = (n) => Array.from({ length: n }, (_, i) => day(new Date(+NOW - (n - 1 - i) * DAY)));
const perDay = (n, fn) => { const a = Array(n).fill(0); fn((agoDays) => { if (agoDays < n) a[n - 1 - agoDays]++; }); return a; };
const daysSince = (d) => Math.round((new Date(NOW).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / DAY);
const delta = (a, b, good = 1) => { if (!b) return ""; const p = Math.round(((a - b) / b) * 100); return p === 0 ? "Same as before" : `<span class="${p * good > 0 ? "up" : "down"}">${p > 0 ? "Up" : "Down"} ${Math.abs(p)}%</span> on the ${S.range} days before`; };
const within = (list, f, a, b) => list.filter((x) => { const d = f(x); return d >= a && d < b; });
const rangeSeg = () => seg("range", S.range, [[7, "7 days"], [30, "30 days"]], "Date range");
const auditRows = (rows) => `<ul class="rows">${rows.map((a) => `<li><span class="ava">${initials(a.who)}</span><span class="grow"><b>${esc(a.what)}</b><br><small>${esc(a.who)}, ${ago(a.at)}</small></span></li>`).join("")}</ul>`;

const V = {};
V.overview = () => {
  const n = S.range, a = attention(), urgent = a.filter((x) => x.tone === "bad").length;
  const cur = within(resources, (r) => r.ago, 0, n), prev = within(resources, (r) => r.ago, n, 2 * n);
  const au = new Set(cur.map((r) => r.u)).size, pu = new Set(prev.map((r) => r.u)).size;
  const nu = within(users, (u) => daysSince(u.joined), 0, n).length, npu = within(users, (u) => daysSince(u.joined), n, 2 * n).length;
  const op = feedback.filter(open).length, nw = feedback.filter((f) => f.status === "new").length;
  const wk = [4, 3, 2, 1, 0], inWk = (d, k) => { const s = daysSince(d); return s >= k * 7 && s < k * 7 + 7; };
  return head(urgent ? `${plural(urgent, "serious report")} ${urgent === 1 ? "is" : "are"} waiting for triage` : "No serious reports are waiting", `${NOW.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}, week ${Math.floor((NOW - BETA_START) / (7 * DAY)) + 1} of the beta.`, `${rangeSeg()}<button class="btn main" data-act="invite">${icon("plus", 16)}Invite testers</button>`)
    + `<div>${lock()}</div><section class="sec">${src("kpis")}<dl class="figs">${[["Links saved", num(cur.length), delta(cur.length, prev.length), perDay(n, (h) => cur.forEach((r) => h(r.ago)))], ["People saving links", num(au), delta(au, pu), Array.from({ length: n }, (_, i) => new Set(cur.filter((r) => r.ago === n - 1 - i).map((r) => r.u)).size)], ["New accounts", num(nu), delta(nu, npu), perDay(n, (h) => users.forEach((u) => h(daysSince(u.joined))))], ["Open reports", op, `${nw} not triaged yet`, Array.from({ length: n }, (_, i) => { const d = +NOW - (n - 1 - i) * DAY; return feedback.filter((f) => +f.created <= d && (!f.resolved || +f.resolved > d)).length; })]].map(([t, v, d, sp]) => `<div><dt>${t}</dt><dd>${v}</dd><small>${d}</small>${spark(sp)}</div>`).join("")}</dl></section><div class="cols">`
    + sec("Needs you", { s: "attention", body: a.length ? attList(a) : empty("Nothing is waiting", "New serious reports and failing services show up here.") })
    + sec("Open reports at a glance", { s: "feedback", tools: `<a class="link" href="#feedback">All feedback</a>`, body: fbMap() })
    + `</div><div class="cols">`
    + sec("Links saved each day", { s: "captures", body: chart("line", dayLabels(n), [{ name: `Last ${n} days`, color: "var(--s1)", vals: perDay(n, (hit) => cur.forEach((r) => hit(r.ago))) }, { name: `${n} days before`, color: "var(--rule-strong)", vals: perDay(n, (hit) => prev.forEach((r) => hit(r.ago - n))) }]) })
    + sec("Reports in and out", { sub: "Per week", s: "flow", body: chart("bar", wk.map((k) => (k ? day(new Date(+NOW - (k * 7 + 6) * DAY)) : "This week")), [{ name: "Received", color: "var(--s1)", vals: wk.map((k) => feedback.filter((f) => inWk(f.created, k)).length) }, { name: "Closed", color: "var(--s2)", vals: wk.map((k) => feedback.filter((f) => f.resolved && inWk(f.resolved, k)).length) }]) })
    + `</div><div class="cols">`
    + sec("Every day since launch", { s: "captures", body: calendar() })
    + sec("Recent admin actions", { s: "audit", tools: `<a class="link" href="#audit">Audit log</a>`, body: auditRows(audit.slice(0, 4)) }) + "</div>";
};

const fbFilter = (ignoreTab) => feedback.filter((f) => (ignoreTab || S.fbTab === "all" || (S.fbTab === "open" ? open(f) : f.status === S.fbTab)) && (!S.fbCat || f.category === S.fbCat) && (!S.fbSev || f.severity === S.fbSev) && (!S.fbQ || (f.title + f.description + f.id).toLowerCase().includes(S.fbQ.toLowerCase())));
const shot = (i) => `<svg viewBox="0 0 148 92" aria-hidden="true"><rect width="148" height="92" fill="var(--canvas)"/><rect width="16" height="92" fill="#29241f"/><rect x="26" y="12" width="${60 - i * 14}" height="7" rx="1" fill="var(--ink)"/><rect x="26" y="25" width="90" height="3" fill="var(--rule-strong)"/>${[0, 1, 2].map((k) => `<rect x="${26 + k * 39}" y="37" width="34" height="42" rx="2" fill="var(--sunken)" stroke="var(--rule)"/>`).join("")}<rect x="${26 + i * 39}" y="37" width="34" height="24" rx="2" fill="var(--accent)" opacity=".75"/></svg>`;
const fbTrail = (f) => [...(f.replies || []).map((r) => [r.at, r.t, `${r.who} replied`, 1]), ...audit.filter((a) => new RegExp(f.id + "\\b").test(a.what) && !/^Replied/.test(a.what)).map((a) => [a.at, a.what, a.who]), ...(f.resolved && !audit.some((a) => +a.at === +f.resolved) ? [[f.resolved, FB_STATUS[f.status], "Alex Lin"]] : []), [f.created, "Report sent", userOf(f.user).name]].sort((a, b) => b[0] - a[0]).map(([at, t, who, r]) => `<li class="${r ? "say" : ""}"><b>${esc(t)}</b><small>${esc(who)}, ${ago(at)}</small></li>`).join("");
function fbDetail(f) {
  if (!f) return empty("No report selected", "Pick a report from the list.");
  const u = userOf(f.user), near = feedback.filter((x) => x !== f && x.route_context === f.route_context && x.category === f.category && open(x)).slice(0, 3);
  return `<button class="btn ghost back" data-act="fb-back">${icon("left", 16)}All reports</button>
  <div class="meta"><span>${f.id}</span><span>${FB_CAT[f.category]}</span>${sev(f.severity)}</div><h2>${esc(f.title)}</h2>
  <div class="props"><label>Status${select("fb-status", f.status, Object.entries(FB_STATUS), "Status")}</label><label>Severity${select("fb-severity", f.severity, SEV.map((s) => [s, cap(s)]), "Severity")}</label><label>Assigned to${select("fb-who", f.assignee || "", [["", "Nobody"], ...users.filter((x) => x.role === "Admin").map((x) => [x.name, x.name])], "Assigned to")}</label><label>Category${select("fb-category", f.category, Object.entries(FB_CAT), "Category")}</label></div>
  ${f.dup ? `<p class="note" style="margin-bottom:12px">Duplicate of <button class="link" data-act="fb-go" data-v="${f.dup}">${f.dup}</button></p>` : ""}<p class="desc">${esc(f.description)}</p>
  ${f.shots ? `<h3>Screenshots</h3><div class="shots">${Array.from({ length: f.shots }, (_, i) => `<button data-act="shot" data-v="${i}" aria-label="Open screenshot ${i + 1}">${shot(i)}</button>`).join("")}</div>` : ""}
  <h3>Reported by</h3><div class="row" style="border:0;padding:0">${person(u.name, u.email)}<span class="grow"></span><button class="link" data-act="user" data-v="${u.id}">View account</button></div>
  <h3>Device details</h3><dl class="kv"><div><dt>Page</dt><dd><code>${f.route_context}</code></dd></div><div><dt>Browser</dt><dd>${f.browser_info}</dd></div><div><dt>Screen</dt><dd>${f.viewport}</dd></div><div><dt>App version</dt><dd>${f.app_version}</dd></div><div><dt>Connection</dt><dd>${f.is_online ? "Online" : "Offline"}</dd></div><div><dt>Sync</dt><dd>${cap(f.sync_status)}</dd></div></dl>
  ${near.length ? `<h3>Possibly related</h3><ul class="rows">${near.map((x) => `<li><button class="link grow" data-act="fb" data-v="${x.id}">${esc(x.title)}</button>${sev(x.severity)}</li>`).join("")}</ul>` : ""}
  <h3><label for="fb-note">Private notes</label></h3><textarea id="fb-note" placeholder="Only admins can read this">${esc(S.notes[f.id] ?? f.admin_notes)}</textarea>
  <div class="acts" style="margin-top:10px"><button class="btn dark" data-act="fb-save">Save notes</button><button class="btn" data-act="fb-issue">${icon("copy", 16)}Copy as GitHub issue</button>${open(f) ? `<button class="btn" data-act="fb-dup">Mark as duplicate</button>` : ""}</div>
  ${src("fbextra")}<h3>Conversation and history</h3><ul class="trail">${fbTrail(f)}</ul><form data-form="reply" style="margin-top:12px"><label class="lbl" for="fb-reply">Reply to ${esc(u.name.split(" ")[0])}</label><textarea id="fb-reply" style="margin:6px 0 8px" maxlength="1000" placeholder="They see this in the app">${esc(S.reply[f.id] || "")}</textarea><button class="btn dark">Send reply</button></form>`;
}
const fbSeg = () => seg("fbView", S.fbView, [["list", "List"], ["board", "Board"], ["map", "Map"]], "Layout");
V.feedback = () => {
  const list = fbFilter(), cnt = (s) => fbFilter(true).filter((f) => (s === "all" ? true : s === "open" ? open(f) : f.status === s)).length;
  if (S.fbView === "map") return head("Feedback", "Reports sent by beta testers from inside the app.", fbSeg()) + sec("Where reports are now", { s: "feedback", body: stages() }) + sec("What is open", { sub: "By severity and category", body: fbMap(true) });
  if (S.fbView === "list" && !list.some((f) => f.id === S.fbSel)) S.fbSel = list[0]?.id;
  const filters = `<div class="bar"><input type="search" id="fbQ" data-input="fbQ" placeholder="Search reports" aria-label="Search reports" value="${esc(S.fbQ)}">${select("fbCat", S.fbCat, [["", "All categories"], ...Object.entries(FB_CAT)], "Category filter")}${select("fbSev", S.fbSev, [["", "Any severity"], ...[...SEV].reverse().map((s) => [s, cap(s)])], "Severity filter")}</div>`;
  const body = S.fbView === "board"
    ? `<div class="board" data-keep="board">${Object.entries(FB_STATUS).map(([s, t]) => { const c = fbFilter(true).filter((f) => f.status === s); return `<div data-drop="${s}"><h3>${t}<span class="sub">${c.length}</span></h3>${c.map((f) => `<article data-flip="${f.id}" draggable="true" data-id="${f.id}"><button data-act="fb-go" data-v="${f.id}">${esc(f.title)}</button><div class="meta">${sev(f.severity)}<span>${FB_CAT[f.category]}</span></div></article>`).join("")}</div>`; }).join("")}</div><p class="hint" style="margin-top:8px">Drag a card to change its status, or open it and use the Status menu.</p>`
    : tabs("fbTab", S.fbTab, [["open", "Open", cnt("open")], ...Object.entries(FB_STATUS).map(([k, t]) => [k, t, cnt(k)]), ["all", "All", cnt("all")]])
      + (list.length ? `<div class="desk ${S.fbOpen ? "open" : ""}"><ul data-keep="fblist">${list.map((f) => `<li data-flip="${f.id}"><button data-act="fb" data-v="${f.id}" ${f.id === S.fbSel ? 'aria-current="true"' : ""}><b>${esc(f.title)}</b><span class="meta">${sev(f.severity)}<span>${FB_STATUS[f.status]}</span><time>${ago(f.created)}</time></span></button></li>`).join("")}</ul><div class="det" data-keep="det-${S.fbSel}">${fbDetail(feedback.find((f) => f.id === S.fbSel))}</div></div><p class="hint" style="margin-top:10px"><kbd>J</kbd> and <kbd>K</kbd> move through reports. <kbd>1</kbd> to <kbd>5</kbd> set the status.</p>`
        : empty("No reports match", "Try another tab or clear the filters.", `<button class="btn" data-act="fb-clear">Clear filters</button>`));
  return head("Feedback", "Reports sent by beta testers from inside the app.", exportBtn("feedback") + fbSeg()) + `<div>${src("feedback")}${filters}${body}</div>`;
};

const pager = (key, total) => { const p = S[key], end = Math.min(total, p * 12 + 12); return `<div class="pager"><span>${p * 12 + 1} to ${end} of ${total}</span><span class="acts"><button class="btn" data-act="${key}" data-v="-1" ${p ? "" : "disabled"}>Previous</button><button class="btn" data-act="${key}" data-v="1" ${end < total ? "" : "disabled"}>Next</button></span></div>`; };
const reportsBy = (id) => feedback.filter((f) => f.user === id).length;
V.testers = () => {
  const cnt = (s) => testers.filter((t) => s === "all" || t.status === s).length, act = active();
  const accepted = testers.filter((t) => t.user), saved = accepted.filter((t) => userOf(t.user).count >= 10), sent = saved.filter((t) => reportsBy(t.user));
  const steps = [["Invited", testers.length], ["Joined", accepted.length], ["Saved 10 links", saved.length], ["And sent a report", sent.length]];
  const rows = testers.filter((t) => (S.tTab === "all" || t.status === S.tTab) && (t.name + t.email + t.cohort).toLowerCase().includes(S.tQ.toLowerCase())).sort((a, b) => b.invited - a.invited);
  const cohorts = [...new Set(testers.map((t) => t.cohort))].sort().filter((c) => accepted.some((t) => t.cohort === c));
  const heat = cohorts.map((c) => {
    const m = accepted.filter((t) => t.cohort === c), age = Math.min(...m.map((t) => daysSince(t.activated)));
    return [c, m.length, [0, 1, 2, 3].map((w) => (age < w * 7 ? null : pct(m.filter((t) => { const j = daysSince(t.activated); return resOf(t.user).some((r) => r.ago <= j - w * 7 && r.ago > j - w * 7 - 7); }).length, m.length)))];
  });
  const sel = [...S.tSel]; S.tPage = Math.min(S.tPage, Math.max(0, Math.ceil(rows.length / 12) - 1));
  return head("Beta testers", `${act.length} active testers and ${plural(cnt("invited"), "open invite")}.`, exportBtn("testers") + `<button class="btn main" data-act="invite">${icon("plus", 16)}Invite testers</button>`)
    + `<div class="cols">${sec("From invite to feedback", { s: "funnel", body: river(steps, ["waiting", "under 10", "silent"]) })}
    ${sec("Testers who keep saving links", { sub: "Share active in each week after joining", s: "retention", body: `<table class="heat"><thead><tr><th scope="col">Cohort</th>${[1, 2, 3, 4].map((w) => `<th scope="col">Week ${w}</th>`).join("")}</tr></thead><tbody>${heat.map(([c, n, w]) => `<tr><th scope="row">${c} (${n})</th>${w.map((v) => `<td>${v == null ? "" : `<span style="background:color-mix(in srgb,var(--s1) ${Math.round(v * 0.42)}%,var(--surface))">${v}%</span>`}</td>`).join("")}</tr>`).join("")}</tbody></table>` })}</div>`
    + sec("Every tester", { sub: "Pick a coin to open the person", body: coins(testers) })
    + `<section class="sec">${src("testers")}${tabs("tTab", S.tTab, [["all", "All", cnt("all")], ["active", "Active", cnt("active")], ["invited", "Invited", cnt("invited")], ["revoked", "Revoked", cnt("revoked")]])}
    <div class="bar"><input type="search" id="tQ" data-input="tQ" placeholder="Search name, email or cohort" aria-label="Search testers" value="${esc(S.tQ)}"></div>
    ${sel.length ? `<div class="bulk"><span>${sel.length} selected</span><button class="btn" data-act="t-remind">Send reminder</button><button class="btn" data-act="t-revoke">Revoke access</button><button class="btn" data-act="t-none">Clear</button></div>` : ""}
    ${rows.length ? table([
      [`<span class="sr">Select</span>`, (t) => `<input type="checkbox" data-change="tSel" data-v="${t.id}" aria-label="Select ${esc(t.email)}" ${S.tSel.has(t.id) ? "checked" : ""}>`, { bare: 1 }],
      ["Tester", (t) => person(t.name, t.email), { bare: 1 }], ["Status", (t) => chip(t.status)], ["Cohort", (t) => t.cohort], ["Invited", (t) => day(t.invited)],
      ["Links saved", (t) => (t.user ? userOf(t.user).count : "–"), { n: 1 }], ["Reports", (t) => (t.user ? reportsBy(t.user) : "–"), { n: 1 }],
      ["Last seen", (t) => (t.user ? ago(userOf(t.user).last) : "Not joined")],
      [`<span class="sr">Action</span>`, (t) => (t.status === "active" ? `<button class="link" data-act="user" data-v="${t.user}">View</button>` : t.status === "invited" ? `<button class="link" data-act="t-remind" data-v="${t.id}">Remind</button>` : `<button class="link" data-act="t-restore" data-v="${t.id}">Restore</button>`), { bare: 1 }]
    ], rows.slice(S.tPage * 12, S.tPage * 12 + 12)) + pager("tPage", rows.length) : empty("No testers match", "Check the spelling or pick another tab.")}</section>`;
};

const SORTS = { name: (u) => u.name, joined: (u) => +u.joined, last: (u) => +u.last, count: (u) => u.count };
V.users = () => {
  const T = { all: () => true, beta: (u) => testers.some((t) => t.user === u.id && t.status === "active"), quiet: (u) => NOW - u.last > 14 * DAY, sync: (u) => u.sync !== "Synced", suspended: (u) => u.state === "Suspended" };
  const { k, d } = S.uSort, f = SORTS[k];
  const rows = users.filter((u) => T[S.uTab](u) && (u.name + u.email).toLowerCase().includes(S.uQ.toLowerCase())).sort((a, b) => (f(a) > f(b) ? 1 : -1) * d);
  const pages = Math.max(1, Math.ceil(rows.length / 12)); S.uPage = Math.min(S.uPage, pages - 1);
  const c = (t) => users.filter(T[t]).length, topCount = Math.max(...users.map((u) => u.count));
  return head("Users", `${num(users.length)} accounts. You can see counts and status here, never what someone saved.`)
    + `<div class="cols wide-l">${sec("Who is here, who is drifting away", { s: "users", body: peopleMap() })}${sec("Accounts over time", { sub: "Total", body: chart("line", dayLabels(60), [{ name: "Accounts", color: "var(--s2)", vals: Array.from({ length: 60 }, (_, i) => users.filter((u) => daysSince(u.joined) >= 59 - i).length) }]) })}</div><section class="sec">${tabs("uTab", S.uTab, [["all", "All", c("all")], ["beta", "Beta testers", c("beta")], ["quiet", "Away 14 days", c("quiet")], ["sync", "Sync trouble", c("sync")], ["suspended", "Suspended", c("suspended")]])}
    <div class="bar"><input type="search" id="uQ" data-input="uQ" placeholder="Search name or email" aria-label="Search users" value="${esc(S.uQ)}"></div>
    ${rows.length ? table([
      ["User", (u) => person(u.name, u.email), { k: "name", bare: 1 }], ["Type", (u) => (u.role === "Admin" ? chip("Admin") : T.beta(u) ? "Beta tester" : "Member")], ["Joined", (u) => day(u.joined), { k: "joined" }],
      ["Links saved", (u) => meter(u.count, topCount), { k: "count" }], ["Sync", (u) => chip(u.sync)], ["Last seen", (u) => ago(u.last), { k: "last" }],
      [`<span class="sr">Open</span>`, (u) => (u.state === "Suspended" ? chip("Suspended") : "") + `<button class="link" data-act="user" data-v="${u.id}" aria-label="View ${esc(u.name)}">View</button>`, { bare: 1 }]
    ], rows.slice(S.uPage * 12, S.uPage * 12 + 12), { sort: S.uSort, row: (u) => `class="go" data-act="user" data-v="${u.id}"` })
      + pager("uPage", rows.length)
      : empty("No accounts here", S.uTab === "suspended" && !S.uQ ? "Suspended accounts will be listed here." : "Check the spelling or pick another tab.")}</section>`;
};
function userDrawer(id) {
  const u = userOf(id), t = testers.find((x) => x.user === id), r = resOf(id), fb = feedback.filter((f) => f.user === id);
  const weeks = [7, 6, 5, 4, 3, 2, 1, 0], pf = Object.entries(r.reduce((a, x) => ((a[x.platform] = (a[x.platform] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]).slice(0, 4);
  return `<button class="icon-btn close" data-act="close" aria-label="Close">${icon("x")}</button><div class="person" style="margin-bottom:14px"><span class="ava lg">${initials(u.name)}</span><span><h2 style="margin:0">${esc(u.name)}</h2><small>${esc(u.email)}</small></span></div>
  <div class="acts">${u.role === "Admin" ? chip("Admin") : ""}${t ? chip(t.status, t.status === "active" ? "Beta tester" : "Beta access revoked") : ""}${chip(u.sync)}${u.state === "Suspended" ? chip("Suspended") : ""}</div>
  <h3>Account</h3><dl class="kv"><div><dt>Joined</dt><dd>${day(u.joined)}</dd></div><div><dt>Last seen</dt><dd>${ago(u.last)}</dd></div><div><dt>Signs in with</dt><dd>${u.provider}</dd></div><div><dt>Cohort</dt><dd>${t ? t.cohort : "Not in the beta"}</dd></div></dl>
  <h3>Vault size</h3><dl class="kv"><div><dt>Links</dt><dd>${u.count}</dd></div><div><dt>Collections</dt><dd>${u.collections}</dd></div><div><dt>Tags</dt><dd>${u.tags}</dd></div><div><dt>Saved views</dt><dd>${u.views}</dd></div></dl>
  <p class="note" style="margin-top:14px">Titles, links and notes in this vault are private and are not shown to admins.</p>
  ${r.length ? `<h3>Links saved each week</h3>${chart("bar", weeks.map((w) => day(new Date(+NOW - w * 7 * DAY))), [{ name: "Links saved", color: "var(--s1)", vals: weeks.map((w) => r.filter((x) => x.ago >= w * 7 && x.ago < w * 7 + 7).length) }], true)}<h3>Saved from</h3>${hbars(pf, "var(--s2)")}` : ""}
  ${fb.length ? `<h3>Reports</h3><ul class="rows">${fb.map((f) => `<li><button class="link grow" data-act="fb-go" data-v="${f.id}">${esc(f.title)}</button>${chip(f.status, FB_STATUS[f.status])}</li>`).join("")}</ul>` : ""}
  ${u.role === "Admin" ? "" : `<h3>Actions</h3><div class="acts">${!t ? `<button class="btn" data-act="u-beta" data-v="${id}">Add to beta</button>` : ""}<button class="btn" data-act="u-suspend" data-v="${id}">${u.state === "Suspended" ? "Lift suspension" : "Suspend"}</button><button class="btn" data-act="u-signout" data-v="${id}">Sign out everywhere</button>${u.provider === "Email" ? `<button class="btn" data-act="u-reset" data-v="${id}">Send password reset</button>` : ""}<button class="btn danger" data-act="u-delete" data-v="${id}">Delete account</button></div>`}`;
}

V.library = () => {
  const cur = resources.filter((r) => r.ago < S.range), by = (k) => Object.entries(cur.reduce((a, r) => ((a[r[k]] = (a[r[k]] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]).map(([l, v]) => [esc(l), v]);
  const st = ["To explore", "Exploring", "Completed"].map((s) => [s, cur.filter((r) => r.status === s).length]), cols = ["#a5432d", "#007391", "#8f6200"];
  const act = users.filter((u) => u.count), share = (f) => pct(act.filter(f).length, act.length);
  const use = [["Tags", share((u) => u.tags)], ["Collections", share((u) => u.collections)], ["Saved views", share((u) => u.views)], ["Installed the app", share((u) => u.pwa)], ["Saved offline", share((u) => u.offline)]].sort((a, b) => b[1] - a[1]);
  const top = by("platform");
  return head("Library insights", `What people save, as totals only. ${top[0][0]} leads with ${pct(top[0][1], cur.length)}% of links.`, rangeSeg())
    + `<div>${src("library")}</div><div class="cols">${sec("Where links come from", { body: hbars(top) })}${sec("What they are about", { body: treemap(by("category")) + `<p class="hint" style="margin-top:8px">Smallest: ${by("category").slice(-2).map(([l, v]) => `${l} ${pct(v, cur.length)}%`).join(", ")}.</p>` })}</div><div class="cols">`
    + sec("Do people come back to what they save?", { body: `<div class="legend">${st.map(([l], i) => `<span><i style="background:${cols[i]}"></i>${l}</span>`).join("")}</div><div class="split" role="img" aria-label="${st.map(([l, v]) => `${l} ${pct(v, cur.length)}%`).join(", ")}">${st.map(([l, v], i) => `<i style="flex:${v};background:${cols[i]}" data-tip="${l}: ${num(v)} links">${pct(v, cur.length)}%</i>`).join("")}</div><p class="sub" style="margin-top:12px">${pct(st[1][1] + st[2][1], cur.length)}% of links saved in this period are being explored or are completed.</p>` })
    + sec("Features people use", { sub: "Share of people with a saved link", s: "adoption", body: `<ul class="rings">${use.map(([l, v]) => `<li>${ring(v)}${l}</li>`).join("")}</ul>` }) + "</div>"
    + sec("Links saved each day", { body: chart("line", dayLabels(S.range), [{ name: "Links saved", color: "var(--s1)", vals: perDay(S.range, (hit) => cur.forEach((r) => hit(r.ago))) }]) });
};

V.metadata = () => {
  const req = providers.reduce((a, p) => a + p.req, 0), fail = providers.reduce((a, p) => a + p.req - p.ok, 0), worst = [...providers].sort((a, b) => a.ok / a.req - b.ok / b.req)[0];
  return head("Link metadata", `The engine that fills in titles and thumbnails. ${worst.name} causes ${worst.req - worst.ok} of ${fail} failures in the last 7 days.`)
    + `<div>${src("metadata")}<dl class="figs"><div><dt>Lookups</dt><dd>${num(req)}</dd><small>Last 7 days</small></div><div><dt>Succeeded</dt><dd>${metaRate().toFixed(1)}%</dd><small>Goal: 95% or more</small></div><div><dt>Answered from cache</dt><dd>${Math.round(providers.reduce((a, p) => a + p.cache * p.req, 0) / req)}%</dd><small>No request sent out</small></div><div><dt>Over the rate limit</dt><dd>4</dd><small>30 lookups a minute each</small></div></dl></div>`
    + sec("Where lookups go", { sub: "Closer dots mean more traffic", tools: motionBtn(), body: flow([
      { id: "in", t: "Link pasted", d: num(req) + " this week", ic: "link", at: [0, 1.5], nat: [0.5, 0] }, { id: "safe", t: "Safety check", d: "2 private links refused", ic: "shield", at: [1, 1.5], nat: [0.5, 1] },
      ...providers.map((p, i) => ({ id: p.name, t: p.name, d: `${((p.ok / p.req) * 100).toFixed(0)}% succeed`, ic: ["library", "image", "home", "alert"][i], tone: p.ok / p.req < 0.95 ? "warn" : "", at: [2, i], nat: [i % 2, 2 + Math.floor(i / 2)] })),
      { id: "ok", t: "Full preview", d: num(req - fail) + " links", ic: "check", tone: "good", at: [3, 1], nat: [0, 4] }, { id: "no", t: "Saved without one", d: fail + " links", ic: "block", tone: "bad", at: [3, 2.5], nat: [1, 4] }
    ], [["in", "safe", req], ...providers.flatMap((p) => [["safe", p.name, p.req], [p.name, "ok", p.ok], [p.name, "no", p.req - p.ok, "s1"]])], 4, 4, 5, "Path of a link lookup from paste to preview") })
    + sec("Providers", { body: table([["Provider", (p) => `<b>${p.name}</b>`], ["Health", (p) => (p.ok / p.req >= 0.95 ? chip("ok", "Healthy") : chip("warn", "Failing often"))], ["Lookups", (p) => p.req, { n: 1 }], ["Succeeded", (p) => meter(p.ok, p.req, ((p.ok / p.req) * 100).toFixed(1) + "%", p.ok / p.req < 0.95 ? "--s1" : "--s2")], ["Slowest 5%", (p) => (p.p95 / 1000).toFixed(1) + " s", { n: 1 }], ["Cache", (p) => p.cache + "%", { n: 1 }], ["Access token", (p) => (!p.token ? "Not needed" : p.set ? chip("ok", "Set") : chip("warn", "Missing"))]], providers) })
    + `<div class="cols">${sec("Why lookups fail", { body: table([["Reason", (e) => `<b>${e[2]}</b><br><code class="sub">${e[0]}</code>`, { bare: 1 }], ["Failures", (e) => meter(e[1], 21, e[1], "--s1")]], errorCodes) })}
    ${sec("Try a link", { sub: "Sample results only", body: `<form data-form="url"><label class="field"><span>Link</span><input id="url" type="text" inputmode="url" data-input="url" value="${esc(S.url)}" placeholder="https://github.com/vercel/next.js"></label><button class="btn dark">Look up</button></form><div aria-live="polite" style="margin-top:16px">${S.urlResult}</div>` })}</div>`;
};

const eventRow = ([m, l, e, t]) => `<li>${chip(l === "error" ? "revoked" : l === "warning" ? "warn" : "", cap(l))}<span class="grow"><b>${t}</b><br><code class="sub">${e}</code></span><small>${ago(new Date(+NOW - m * 6e4))}</small></li>`;
V.health = () => {
  const bad = services.filter((s) => s.state !== "ok");
  const logs = telemetry.filter((t) => !S.logLevel || t[1] === S.logLevel);
  const stores = [["avatars", 71, 100, "Public"], ["feedback-attachments", feedback.reduce((a, f) => a + f.shots, 0), 0, "Private"]];
  return head(bad.length ? `${bad[0].name} needs a look` : "Everything is running", `${services.length - bad.length} of ${services.length} services are healthy.`)
    + sec("System map", { s: "services", sub: "Pick a box to open its section", tools: motionBtn(), body: flow([
      { id: "ppl", t: "People", d: num(users.length) + " accounts", ic: "users", go: "users", at: [0, 2], nat: [0.5, 0] },
      ...services.map((x, i) => ({ id: x.name, t: x.name, d: `${num(x.ms)} ms`, ic: ["home", "list", "lock", "image", "link", "alert"][i], tone: x.state === "ok" ? "good" : "warn", go: ["release", "library", "team", "feedback", "metadata", "audit"][i], at: i ? [2, i - 1] : [1, 2], nat: i ? [(i - 1) % 2, 2 + Math.floor((i - 1) / 2)] : [0.5, 1] })),
      { id: "web", t: "Other providers", d: "Answering", ic: "check", tone: "good", go: "metadata", at: [3, 2.6], nat: [0, 5.1] }, { id: "ig", t: "Instagram", d: "Failing often", ic: "block", tone: "bad", go: "metadata", at: [3, 3.6], nat: [1, 5.1] }
    ], [["ppl", "Web app", 100], ["Web app", "Database", 80], ["Web app", "Sign-in", 20], ["Web app", "File storage", 12], ["Web app", "Link metadata", 40], ["Web app", "Error reporting", 6], ["Link metadata", "web", 34], ["Link metadata", "ig", 6, "s1"]], 4, 5, 6, "How the parts of DevVault connect") })
    + `<section class="sec">${table([["Service", (s) => `<b>${s.name}</b><br><span class="sub">${s.note}</span>`, { bare: 1 }], ["Now", (s) => chip(s.state, s.state === "ok" ? "Healthy" : "Degraded")], ["Response", (s) => num(s.ms) + " ms", { n: 1 }], ["Last 30 days", (s) => { const w = Object.values(s.bad).filter((x) => x === 1).length, x = Object.values(s.bad).filter((y) => y === 2).length; return `<span class="strip" role="img" aria-label="${w} slow days, ${x} days with an outage">${Array.from({ length: 30 }, (_, i) => { const b = s.bad[29 - i]; return `<i class="${b === 2 ? "x" : b ? "w" : ""}" data-tip="${dayLabels(30)[i]}: ${b === 2 ? "outage" : b ? "slow" : "healthy"}"></i>`; }).join("")}</span>`; }]], services)}</section>`
    + `<div class="cols wide-l">${sec("Events", { s: "telemetry", sub: "Simulated live", tools: seg("logLevel", S.logLevel, [["", "All"], ["error", "Errors"], ["warning", "Warnings"]], "Level"), body: `<ul class="rows" id="events">${logs.map(eventRow).join("")}</ul>` })}
    <div>${sec("Offline sync", { body: `<dl class="kv"><div><dt>Waiting to sync</dt><dd>14 saves</dd></div><div><dt>Retrying</dt><dd>2 saves</dd></div><div><dt>Lost this week</dt><dd>${deadLetters} saves</dd></div><div><dt>Accounts with errors</dt><dd>${users.filter((u) => u.sync === "Sync error").length}</dd></div></dl>` })}
    ${sec("Storage", { s: "storage", body: `<ul class="rows">${stores.map(([n, c, , v]) => `<li><span class="grow"><code>${n}</code><br><small>${plural(c, "file")}</small></span>${v}</li>`).join("")}</ul>` })}
    ${sec("Deployments", { s: "deploys", body: `<ul class="rows">${deploys.map(([v, d, t, s]) => `<li><span class="grow"><b>${v}</b><br><small>${t}, ${ago(daysAgo(d))}</small></span>${s === "Replaced" ? `<button class="link" data-act="rollback" data-v="${v}" aria-label="Roll back to ${v}">Roll back</button>` : chip(s)}</li>`).join("")}</ul>` })}</div></div>`;
};

V.release = () => {
  return head("Release", "What must be true before version 1, and which features are switched on.") + `<div>${lock(true)}</div>`
    + sec("The road to version 1", { body: road() })
    + sec("Smoke tests", { sub: "Run these on Production before every big release", s: "smokes", body: smokeGrid() })
    + sec("Feature flags", { sub: "Changes reach people on their next page load", s: "flags", body: flags.map((f) => `<div class="set-row"><div><b>${f.name}</b> <code class="sub">${f.id}</code><p>${f.note}</p></div>${select("flag-who-" + f.id, f.who, ["Admins", "Beta testers", "Everyone"].map((x) => [x, x]), "Audience for " + f.name)}<label class="acts"><input type="range" min="0" max="100" step="5" value="${f.pct}" data-change="flag-pct" data-v="${f.id}" aria-label="Rollout for ${f.name}" ${f.on ? "" : "disabled"}>${ring(f.pct, 44)}</label><input type="checkbox" role="switch" class="sw" data-change="flag" data-v="${f.id}" aria-label="${f.name}" ${f.on ? "checked" : ""}></div>`).join("") });
};

const D = { title: "Version 0.9.5 is on its way", body: "We fixed the lost offline saves. Update the app to get it.", audience: "Beta testers", kind: "Update" };
const annPreview = () => `<div><div class="meta" style="margin-bottom:6px">${chip(D.kind === "Issue" ? "warn" : "ok", D.kind)}<span>Shown to: ${D.audience.toLowerCase()}</span></div><b>${esc(D.title) || "Title"}</b><p>${esc(D.body) || "Message"}</p></div>`;
V.announcements = () => head("Announcements", "Short messages shown at the top of the app.")
  + `<div>${src("announce")}</div><div class="cols"><section><form data-form="announce"><label class="field"><span>Title</span><input id="ann-title" data-ann="title" maxlength="60" value="${esc(D.title)}" required></label><label class="field"><span>Message</span><textarea id="ann-body" data-ann="body" maxlength="200" required>${esc(D.body)}</textarea><small>Up to 200 characters</small></label><div class="bar"><label class="field"><span>Show to</span><select id="ann-aud" data-ann="audience">${["Beta testers", "Everyone"].map((x) => `<option ${x === D.audience ? "selected" : ""}>${x}</option>`).join("")}</select></label><label class="field"><span>Type</span><select id="ann-kind" data-ann="kind">${["Update", "Issue"].map((x) => `<option ${x === D.kind ? "selected" : ""}>${x}</option>`).join("")}</select></label></div><div class="acts"><button class="btn main">Publish</button><button type="button" class="btn" data-act="ann-draft">Save as draft</button></div></form></section><section><p class="lbl" style="margin-bottom:6px">Preview</p><div class="preview" id="ann-preview">${annPreview()}</div></section></div>`
  + sec("Sent and saved", { body: table([["Message", (a) => `<b>${esc(a.title)}</b><br><span class="sub">${esc(a.body)}</span>`, { bare: 1 }], ["State", (a) => chip(a.state)], ["Shown to", (a) => a.audience], ["Seen by", (a) => { const of = a.audience === "Everyone" ? users.length : active().length; return a.state === "Draft" ? "Not sent" : meter(Math.min(a.seen, of), of, `${a.seen} of ${of}`); }], ["Date", (a) => day(a.at)], [`<span class="sr">Action</span>`, (a) => (a.state === "Live" ? `<button class="link" data-act="ann-end" data-v="${announcements.indexOf(a)}">End</button>` : a.state === "Draft" ? `<button class="link" data-act="ann-pub" data-v="${announcements.indexOf(a)}">Publish</button> <button class="link" data-act="ann-edit" data-v="${announcements.indexOf(a)}" style="margin-left:12px">Edit</button>` : ""), { bare: 1 }]], announcements) });

V.team = () => {
  const P = [["Read and triage feedback", 1, 1, 0], ["See user accounts and counts", 1, 1, 0], ["Invite and revoke testers", 1, 1, 0], ["See insights and health", 1, 1, 1], ["Suspend or delete accounts", 1, 0, 0], ["Change flags and settings", 1, 0, 0], ["Release and announce", 1, 0, 0], ["Manage admins", 1, 0, 0]];
  const cell = (i) => (r) => (r[i] ? `<span style="color:var(--good)">${icon("check", 16)}</span><span class="sr">Yes</span>` : `<span class="sub">No</span>`);
  return head("Admin access", "Who can open this console and what they can do.", `<button class="btn main" data-act="grant">${icon("plus", 16)}Add admin</button>`)
    + `<div>${src("roles")}${table([["Person", (u) => person(u.name, u.email), { bare: 1 }], ["Role", (u) => u.role], ["Given by", (u) => u.by || "Alex Lin"], ["Last seen", (u) => ago(u.last)], [`<span class="sr">Action</span>`, (u) => (u.id === "u0" ? `<span class="sub">You</span>` : `<button class="link" data-act="ungrant" data-v="${u.id}">Remove access</button>`), { bare: 1 }]], users.filter((u) => u.role === "Admin"))}</div>`
    + sec("What each role can do", { sub: "Support and Analyst are proposals", s: "matrix", body: table([["Permission", (r) => `<b>${r[0]}</b>`, { bare: 1 }], ["Admin", cell(1)], ["Support", cell(2)], ["Analyst", cell(3)]], P) });
};

V.audit = () => {
  const rows = audit.filter((a) => (!S.auArea || a.area === S.auArea) && (a.what + a.who).toLowerCase().includes(S.auQ.toLowerCase()));
  return head("Audit log", "Every admin action, newest first. Entries cannot be edited. Actions you take in this demo appear here too.", exportBtn("audit"))
    + sec("Last 7 days", { s: "audit", body: lanes(audit) }) + `<section class="sec"><div class="bar"><input type="search" id="auQ" data-input="auQ" placeholder="Search actions or people" aria-label="Search audit log" value="${esc(S.auQ)}">${select("auArea", S.auArea, [["", "All areas"], ...[...new Set(audit.map((a) => a.area))].sort().map((x) => [x, x])], "Area")}</div>${rows.length ? table([["Action", (a) => `<b>${esc(a.what)}</b>`, { bare: 1 }], ["Area", (a) => a.area], ["Person", (a) => a.who], ["When", (a) => `${day(a.at)}, ${clock(a.at)}`]], rows) : empty("No actions match", "Try another area or search.")}</section>`;
};

V.preferences = () => {
  const sw = (k, t, d) => `<div class="set-row"><div><b>${t}</b><p>${d}</p></div><input type="checkbox" role="switch" class="sw" data-change="cfg" data-v="${k}" aria-label="${t}" ${config[k] ? "checked" : ""}></div>`;
  const nm = (k, t, d, u, min, max) => `<div class="set-row"><div><b>${t}</b><p>${d}</p></div><label class="acts"><input type="number" id="cfg-${k}" data-change="cfgn" data-v="${k}" min="${min}" max="${max}" value="${config[k]}" aria-label="${t}">${u}</label></div>`;
  return head("Console settings", "Limits and switches for the whole product. Changes are saved as you make them.") + `<div>${src("config")}</div>`
    + `<div class="cols">${sec("Access", { body: sw("signups", "Allow new accounts", "Turn off to stop sign-ups. Existing users are not affected.") + sw("betaOnly", "Beta testers only", "Only active testers and admins can sign in.") + sw("maintenance", "Maintenance mode", "Everyone except admins sees a maintenance page.") })}
    ${sec("Alerts", { body: sw("critEmail", "Email on critical reports", "Admins get an email as soon as one arrives.") + sw("digest", "Weekly summary", "New reports, testers and failures, every Monday.") + nm("inviteDays", "Invites expire after", "Unanswered invites stop working.", "days", 1, 90) })}
    ${sec("Feedback limits", { body: nm("shots", "Screenshots per report", "Testers can attach up to this many.", "files", 0, 5) + nm("shotMb", "Largest screenshot", "Vercel refuses requests above 4.5 MB.", "MB", 1, 4) + nm("fbLimit", "Reports per person", "Counted over 10 minutes.", "reports", 1, 60) })}
    ${sec("Link metadata", { body: nm("metaLimit", "Lookups per person", "Counted over one minute.", "lookups", 1, 120) + nm("deadline", "Give up after", "How long to wait for a page.", "seconds", 1, 25) + nm("retention", "Keep the audit log for", "Older entries are deleted.", "days", 30, 3650) })}</div>`;
};
