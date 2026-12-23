/* Routing, events and the simulated actions. Nothing here talks to a server. */
const NAV = [
  ["", [["overview", "Overview", "home"]]],
  ["Beta", [["feedback", "Feedback", "inbox", () => feedback.filter((f) => f.status === "new").length], ["testers", "Beta testers", "ticket"], ["announcements", "Announcements", "horn"]]],
  ["Product", [["users", "Users", "users"], ["library", "Library insights", "library"], ["metadata", "Link metadata", "link"]]],
  ["Operations", [["release", "Release", "lock", () => gate().filter((g) => !g.ok).length], ["incidents", "Incidents", "siren", () => live().length], ["health", "System health", "pulse"], ["recovery", "Backups and keys", "key"], ["team", "Admin access", "shield"], ["audit", "Audit log", "list"], ["preferences", "Settings", "gear"]]],
  ["For building", [["states", "Page states", "eye"], ["kit", "Design system", "swatch"]]]
];
const PAGES = NAV.flatMap((g) => g[1]);
const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } };
let page = "overview", drawerUser = null;

function render(fresh, anim = fresh) {
  const main = $("#main"), a = document.activeElement, keep = {}, top = main.scrollTop;
  const fid = a && a.id, pos = a && /search|text/.test(a.type) ? a.selectionStart : null, fk = a && a.dataset?.act ? [a.dataset.act, a.dataset.v] : null;
  document.querySelectorAll("main [data-keep]").forEach((e) => (keep[e.dataset.keep] = [e.scrollTop, e.scrollLeft]));
  const was = fresh || calm() ? null : new Map([...main.querySelectorAll("[data-flip]")].map((e) => [e.dataset.flip, e.getBoundingClientRect()]));
  draws = [];
  main.innerHTML = V[page]();
  document.querySelectorAll("main [data-keep]").forEach((e) => { const k = keep[e.dataset.keep]; if (k) [e.scrollTop, e.scrollLeft] = k; });
  main.scrollTop = fresh ? 0 : top;
  if (!fresh && fid && main.contains($("#" + CSS.escape(fid)))) { const e = $("#" + CSS.escape(fid)); e.focus({ preventScroll: true }); if (pos != null) e.setSelectionRange(pos, pos); }
  else if (!fresh && fk) [...main.querySelectorAll(`[data-act="${fk[0]}"]`)].find((e) => e.dataset.v === fk[1])?.focus({ preventScroll: true });
  $("#nav").innerHTML = NAV.map(([g, items]) => (g ? `<h2>${g}</h2>` : "") + items.map(([id, t, ic, n]) => { const c = n ? n() : 0; return `<a href="#${id}" ${id === page ? 'aria-current="page"' : ""}>${icon(ic)}${t}${c ? `<small aria-label="${c} ${{ release: "blocking", incidents: "open" }[id] || "new"}">${c}</small>` : ""}</a>`; }).join("")).join("");
  $("#bell").innerHTML = icon("bell") + (attention().length ? '<span class="dot"></span>' : "");
  document.title = PAGES.find((p) => p[0] === page)[1] + ", DevVault admin console";
  draws.forEach((d) => d());
  const cur = $("#nav [aria-current]"); $("#pill").style.transform = `translateY(${$("#nav").offsetTop + cur.offsetTop}px)`; $("#pill").style.height = cur.offsetHeight + "px";
  /* Anything that changed place slides there, so you can see where it went. */
  was?.size && main.querySelectorAll("[data-flip]").forEach((e) => { const a = was.get(e.dataset.flip), b = e.getBoundingClientRect(); if (a && (Math.abs(a.left - b.left) > 2 || Math.abs(a.top - b.top) > 2)) e.animate([{ transform: `translate(${a.left - b.left}px,${a.top - b.top}px)` }, { transform: "none" }], { duration: 360, easing: "cubic-bezier(.2,.8,.3,1)" }); });
  if (anim) animate();
}
function route() {
  const h = location.hash.slice(1);
  page = V[h] ? h : "overview";
  document.body.classList.remove("nav-open"); $("#bell-pop").hidden = $("#me-pop").hidden = true; hideTip();
  render(true);
}
const go = (p) => { closeAll(); if (page === p) render(true); else location.hash = p; };
const closeAll = () => document.querySelectorAll("dialog[open]").forEach((d) => d.close());
const log = (area, what) => audit.unshift({ at: new Date(NOW), who: "Alex Lin", area, what });
function toast(text, undo) {
  const d = document.createElement("div"), s = document.createElement("span"); s.textContent = text; d.append(s);
  if (undo) { const b = document.createElement("button"); b.textContent = "Undo"; b.onclick = () => { undo(); d.remove(); render(); }; d.append(b); }
  $("#toasts").append(d); while ($("#toasts").children.length > 2) $("#toasts").firstChild.remove(); setTimeout(() => d.remove(), 6000);
}
function modal(html) { const m = $("#modal"); m.innerHTML = html; if (!m.open) m.showModal(); }
const X = `<button type="button" class="icon-btn close" data-act="close" aria-label="Close">${icon("x")}</button>`;
let confirmFn;
function ask(title, text, cta, fn, { danger, type } = {}) {
  confirmFn = fn;
  modal(`<form data-form="confirm">${X}<h2>${esc(title)}</h2><p>${esc(text)}</p>${type ? `<label class="field"><span>Type ${esc(type)} to confirm</span><input id="confirm-type" autocomplete="off" data-type="${esc(type)}"></label>` : ""}<div class="acts"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn ${danger ? "danger solid" : "main"}" ${type ? "disabled" : ""}>${esc(cta)}</button></div></form>`);
}
function openUser(id) {
  drawerUser = id; const d = $("#drawer"), n = draws.length; d.innerHTML = userDrawer(id);
  if (!d.open) d.showModal(); d.scrollTop = 0; draws.slice(n).forEach((f) => f());
}
function setFb(f, key, val) {
  const old = f[key], was = f.resolved; if (old === val) return;
  f[key] = val;
  if (key === "status") f.resolved = open(f) ? null : new Date(NOW);
  const label = key === "status" ? FB_STATUS[val] : key === "category" ? FB_CAT[val] : cap(val), msg = `Moved ${f.id} to ${label}`, entry = key === "status" ? msg : `Set ${f.id} ${key} to ${label}`;
  log("Feedback", entry); render(); toast(entry, () => { f[key] = old; f.resolved = was; log("Feedback", `Undid: ${entry}`); });
}
const curFb = () => feedback.find((f) => f.id === S.fbSel);
const parseEmails = (s) => [...new Set(s.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
const checkEmails = (s) => { const all = parseEmails(s), bad = all.filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)), dup = all.filter((e) => testers.some((t) => t.email.toLowerCase() === e)); return { ok: all.filter((e) => !bad.includes(e) && !dup.includes(e)), bad, dup }; };

const ACT = {
  go: (v) => go(v), close: () => closeAll(), user: (v) => openUser(v),
  skip: () => $("#main").focus(),
  "nav-open": () => { document.body.classList.add("nav-open"); $("#nav a").focus(); }, "nav-close": () => document.body.classList.remove("nav-open"),
  theme: () => { const dark = getComputedStyle(document.documentElement).getPropertyValue("color-scheme") === "dark" || (!document.documentElement.dataset.theme && !document.documentElement.dataset.mode && matchMedia("(prefers-color-scheme: dark)").matches), t = dark ? "light" : "dark", set = () => { document.documentElement.dataset.mode = t; store("dv-admin-theme", t); };
    if (!document.startViewTransition || calm()) return set();
    const r = $("#theme-btn").getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    document.startViewTransition(set).ready.then(() => document.documentElement.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${Math.hypot(innerWidth, innerHeight)}px at ${x}px ${y}px)`] }, { duration: 480, easing: "ease-in-out", pseudoElement: "::view-transition-new(root)" })).catch(() => {}); },
  "set-theme": (v) => { if (v === "system") delete document.documentElement.dataset.mode; else document.documentElement.dataset.mode = v; store("dv-admin-theme", v === "system" ? "" : v); $("#me-pop").hidden = true; ACT.me(); },
  motion: () => { const on = document.body.classList.toggle("still"); store("dv-admin-still", on ? "1" : ""); render(); },
  "fb-tab": (v) => { Object.assign(S, { fbView: "list", fbTab: v }); render(true); },
  "t-find": (v) => { Object.assign(S, { tTab: "all", tQ: v, tPage: 0 }); render(); $("#tQ").scrollIntoView({ block: "center" }); },
  notes: () => { const on = document.body.classList.toggle("notes-on"); $("#notes-btn").setAttribute("aria-pressed", on); store("dv-admin-notes", on ? "1" : ""); toast(on ? "Each section now shows where its data comes from" : "Build notes hidden"); },
  bell: () => { const p = $("#bell-pop"), a = attention(); p.innerHTML = `<b>Needs you</b>${a.length ? attList(a) : '<p class="sub">Nothing is waiting.</p>'}`; p.hidden = !p.hidden; $("#bell").setAttribute("aria-expanded", !p.hidden); },
  palette: () => openPalette(),
  range: (v) => { S.range = +v; render(false, true); },
  fb: (v) => { S.fbSel = v; S.fbOpen = true; if (!fbFilter().some((f) => f.id === v)) S.fbTab = "all"; render(); },
  "fb-go": (v) => { Object.assign(S, { fbSel: v, fbOpen: true, fbView: "list", fbCat: "", fbSev: "", fbQ: "", fbTab: open(feedback.find((f) => f.id === v)) ? "open" : "all" }); go("feedback"); },
  "fb-back": () => { S.fbOpen = false; render(); }, "fb-clear": () => { Object.assign(S, { fbTab: "open", fbCat: "", fbSev: "", fbQ: "" }); render(); },
  "fb-save": () => { const f = curFb(), old = f.admin_notes; f.admin_notes = $("#fb-note").value; delete S.notes[f.id]; log("Feedback", `Edited notes on ${f.id}`); toast("Notes saved", () => (f.admin_notes = old)); },
  "fb-issue": () => { const f = curFb(), md = `## ${f.title}\n\n${f.description}\n\n- Report: ${f.id}\n- Type: ${FB_CAT[f.category]}, ${f.severity} severity\n- Page: ${f.route_context}\n- App version: ${f.app_version}\n- Browser: ${f.browser_info}, ${f.viewport}\n- Sync: ${f.sync_status}\n`; const p = navigator.clipboard?.writeText(md); (p || Promise.reject()).then(() => toast("Issue text copied, without the reporter's name")).catch(() => modal(`<form>${X}<h2>Copy this text</h2><textarea rows="12" readonly>${esc(md)}</textarea></form>`)); },
  shot: (v) => modal(`<form>${X}<h2>Screenshot ${+v + 1}</h2><p>Placeholder image. Real files come from the private storage bucket.</p>${shot(+v).replace("<svg", '<svg style="width:100%;border:1px solid var(--rule);border-radius:6px"')}</form>`),
  "t-none": () => { S.tSel.clear(); render(); },
  "t-remind": (v) => { const t = testers.filter((x) => (v ? x.id === v : S.tSel.has(x.id)) && x.status === "invited"); if (!t.length) return toast("Only open invites can get a reminder"); log("Beta", `Sent ${plural(t.length, "reminder")}`); S.tSel.clear(); render(); toast(`${plural(t.length, "reminder")} sent in this demo`); },
  "t-revoke": () => { const t = testers.filter((x) => S.tSel.has(x.id) && x.status !== "revoked"); if (!t.length) return toast("These testers are already revoked"); ask(`Revoke beta access for ${plural(t.length, "person", "people")}?`, "They keep their account and links, but can no longer send feedback or use beta features.", "Revoke access", () => { const old = t.map((x) => x.status); t.forEach((x) => (x.status = "revoked")); S.tSel.clear(); log("Beta", `Revoked access for ${plural(t.length, "tester")}`); toast(`Access revoked for ${plural(t.length, "tester")}`, () => { t.forEach((x, i) => (x.status = old[i])); log("Beta", "Undid the last revoke"); }); }, { danger: true }); },
  "t-restore": (v) => { const t = testers.find((x) => x.id === v); t.status = t.user ? "active" : "invited"; log("Beta", `Restored access for ${t.name || t.email}`); render(); toast("Access restored", () => (t.status = "revoked")); },
  stale: () => { S.tTab = "invited"; S.tQ = ""; go("testers"); },
  invite: () => modal(`<form data-form="invite">${X}<h2>Invite testers</h2><p>They join the beta when they sign in with the invited email.</p><label class="field"><span>Email addresses</span><textarea id="inv-emails" required placeholder="one@example.com, two@example.com"></textarea><small id="inv-check" aria-live="polite">Separate addresses with commas, spaces or new lines.</small></label><label class="field"><span>Cohort</span><select id="inv-cohort" style="width:100%"><option>Cohort 4</option><option>Cohort 3</option><option>Cohort 2</option><option>Cohort 1</option></select></label><label class="field"><span>Private note</span><input id="inv-note" placeholder="Optional"></label><div class="acts"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn main" disabled>Send invites</button></div></form>`),
  sort: (v) => { S.uSort = { k: v, d: S.uSort.k === v ? -S.uSort.d : v === "name" ? 1 : -1 }; S.uPage = 0; render(); },
  uPage: (v) => { S.uPage += +v; render(); }, tPage: (v) => { S.tPage += +v; render(); },
  "u-beta": (v) => { const u = userOf(v); testers.push({ id: "t" + testers.length + v, user: v, name: u.name, email: u.email, cohort: "Cohort 4", status: "active", invited: new Date(NOW), activated: new Date(NOW), notes: "" }); log("Beta", `Added ${u.name} to the beta`); render(); openUser(v); toast(`${u.name} added to the beta`); },
  "u-suspend": (v) => { const u = userOf(v), on = u.state !== "Suspended"; ask(on ? `Suspend ${u.name}?` : `Lift the suspension for ${u.name}?`, on ? "They are signed out and cannot sign in. Their links are kept." : "They can sign in again right away.", on ? "Suspend" : "Lift suspension", () => { u.state = on ? "Suspended" : "Active"; log("Users", `${on ? "Suspended" : "Lifted the suspension for"} ${u.name}`); openUser(v); toast(on ? `${u.name} suspended` : "Suspension lifted"); }, { danger: on, stay: true }); },
  "u-delete": (v) => { const u = userOf(v); ask(`Delete ${u.name}'s account?`, `This removes ${plural(u.count, "link")}, all collections, tags and reports. It cannot be undone.`, "Delete account", () => { users.splice(users.indexOf(u), 1); for (let i = resources.length; i--;) if ("u" + resources[i].u === v) resources.splice(i, 1); for (let i = feedback.length; i--;) if (feedback[i].user === v) feedback.splice(i, 1); const t = testers.findIndex((x) => x.user === v); if (t > -1) testers.splice(t, 1); log("Users", "Deleted an account"); $("#drawer").close(); toast("Account deleted in this demo. Reload to bring it back"); }, { danger: true, type: u.email }); },
  sign: (v) => { const s = signoffs.find((x) => x.id === v), old = { ...s }; if (!s.done && v === "smoke" && smokes.some((x) => x.state !== "pass")) return toast("Every smoke test must pass first"); if (!s.done && v === "restore" && drill.some((x) => !x.done)) return toast("Finish the drill steps first"); if (s.done) s.done = false; else Object.assign(s, { done: true, by: "Alex Lin", at: new Date(NOW) }); const m = s.done ? `Signed off ${s.name}` : `Removed the sign-off for ${s.name}`; log("Release", m); setPin(m, () => Object.assign(s, old)); },
  ship: () => ask("Release version 1?", "This opens the app to everyone and ends the beta period.", "Release version 1", () => { log("Release", "Released version 1"); vaultOpen(); toast("Version 1 released in this demo"); }),
  "ann-draft": () => { announcements.unshift({ ...D, state: "Draft", at: new Date(NOW), seen: 0 }); log("Announcement", `Saved draft “${D.title}”`); render(); toast("Draft saved"); },
  "ann-end": (v) => { const a = announcements[v]; a.state = "Ended"; log("Announcement", `Ended “${a.title}”`); render(); toast("Announcement ended", () => (a.state = "Live")); },
  "ann-pub": (v) => { const a = announcements[v]; a.state = "Live"; log("Announcement", `Published “${a.title}”`); render(); toast("Announcement published", () => (a.state = "Draft")); },
  grant: () => modal(`<form data-form="grant">${X}<h2>Add an admin</h2><p>Admins can see every account and change settings. The person needs a DevVault account first.</p><label class="field"><span>Account email</span><input id="grant-email" type="email" required placeholder="name@example.com"><small class="err" id="grant-err" role="alert"></small></label><div class="acts"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn main">Add admin</button></div></form>`),
  ungrant: (v) => { const u = userOf(v); ask(`Remove ${u.name}'s admin access?`, "They keep their normal account.", "Remove access", () => { u.role = "Member"; log("Access", `Removed admin access for ${u.name}`); toast("Admin access removed", () => { u.role = "Admin"; log("Access", `Gave ${u.name} the Admin role`); }); }, { danger: true }); }
};
Object.assign(ACT, ACT_EXTRA);
["fbTab", "fbView", "tTab", "uTab", "logLevel"].forEach((k) => (ACT[k] = (v) => { S[k] = v; if (k === "uTab") S.uPage = 0; if (k === "tTab") { S.tSel.clear(); S.tPage = 0; } if (k === "fbTab") S.fbOpen = false; render(false, k === "fbView"); }));
/* Re-render, then show what changed: the ring segment fills or empties, and the requirement lights up. */
function setPin(msg, undo) {
  const read = () => Object.fromEntries([...document.querySelectorAll(".req")].map((r) => [r.dataset.req, r.classList.contains("no")]));
  const was = read(), segs = [...document.querySelectorAll(".gring path")].map((p) => p.classList.contains("ok")); render();
  document.querySelectorAll(".req").forEach((r) => { const k = r.dataset.req; if (k in was && was[k] !== r.classList.contains("no")) r.classList.add("moved"); });
  document.querySelectorAll(".gring path").forEach((p, i) => { const now = p.classList.contains("ok"); if (segs[i] !== undefined && segs[i] !== now) { p.classList.toggle("ok", segs[i]); p.getBoundingClientRect(); requestAnimationFrame(() => p.classList.toggle("ok", now)); } });
  toast(msg, undo);
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (b && !b.disabled) { if (b.tagName === "A") e.preventDefault(); const stay = b.closest(".me-wrap") && /^(me|set-theme)$/.test(b.dataset.act); ACT[b.dataset.act]?.(b.dataset.v); if (!stay) { $("#me-pop").hidden = true; $("#me").setAttribute("aria-expanded", "false"); } if (b.closest("#bell-pop")) $("#bell-pop").hidden = true; return; }
  if (!e.target.closest("#bell-pop")) $("#bell-pop").hidden = true;
  if (!e.target.closest("#me-pop")) { $("#me-pop").hidden = true; $("#me").setAttribute("aria-expanded", "false"); }
  if (e.target.matches("dialog")) { const r = e.target.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) e.target.close(); }
});
document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.dataset.input) { S[t.dataset.input] = t.value; if (t.dataset.input === "uQ") S.uPage = 0; if (t.dataset.input === "tQ") S.tPage = 0; if (t.dataset.input !== "url") render(); }
  if (t.dataset.ann) { D[t.dataset.ann] = t.value; $("#ann-preview").innerHTML = annPreview(); }
  if (t.dataset.type) t.form.querySelector(".danger").disabled = t.value.trim() !== t.dataset.type;
  if (t.type === "range") { const r = t.nextElementSibling; r.style.setProperty("--v", t.value); r.firstElementChild.textContent = t.value + "%"; };
  if (t.id === "inv-emails") { const c = checkEmails(t.value); $("#inv-check").innerHTML = [c.ok.length ? `${plural(c.ok.length, "address", "addresses")} ready.` : "", c.dup.length ? `Already invited: ${esc(c.dup.join(", "))}.` : "", c.bad.length ? `<span class="err">Not a valid address: ${esc(c.bad.join(", "))}.</span>` : ""].join(" ") || "Separate addresses with commas, spaces or new lines."; t.form.querySelector(".main").disabled = !c.ok.length || c.bad.length > 0; }
  if (t.id === "fb-note") S.notes[S.fbSel] = t.value;
  if (t.id === "fb-reply") S.reply[S.fbSel] = t.value;
  if (t.id === "pal-q") drawPalette(t.value);
});
document.addEventListener("change", (e) => {
  const t = e.target, k = t.dataset.change, v = t.dataset.v; if (!k) return;
  if (CHANGES[k]) return CHANGES[k](t);
  if (["fbCat", "fbSev", "auArea"].includes(k)) { S[k] = t.value; render(); }
  else if (/^fb-/.test(k)) setFb(curFb(), k.slice(3), t.value);
  else if (k === "tSel") { t.checked ? S.tSel.add(v) : S.tSel.delete(v); render(); [...document.querySelectorAll('[data-change="tSel"]')].find((x) => x.dataset.v === v)?.focus({ preventScroll: true }); }
  else if (k === "flag" || k === "flag-pct") { const f = flags.find((x) => x.id === v), old = { ...f }; if (k === "flag") { f.on = t.checked; f.pct = f.on ? f.pct || 5 : 0; } else { f.pct = +t.value; } const m = k === "flag" ? `Turned ${f.on ? "on" : "off"} ${f.name}` : `Set ${f.name} to ${f.pct}%`; log("Flags", m); render(); toast(m, () => Object.assign(f, old)); }
  else if (/^flag-who-/.test(k)) { const f = flags.find((x) => x.id === k.slice(9)), old = f.who; f.who = t.value; const m = `${f.name} now goes to ${f.who.toLowerCase()}`; log("Flags", m); toast(m, () => (f.who = old)); }
  else if (k === "cfg") { const set = () => { config[v] = t.checked; const m = `${t.checked ? "Turned on" : "Turned off"}: ${t.getAttribute("aria-label")}`; log("Settings", m); toast(m, () => (config[v] = !config[v])); }; if ((v === "maintenance" || v === "betaOnly") && t.checked) { t.checked = false; ask(v === "maintenance" ? "Turn on maintenance mode?" : "Limit sign-in to beta testers?", v === "maintenance" ? "Everyone except admins will lose access until you turn it off." : "People who are not in the beta will be signed out.", "Turn on", () => { t.checked = true; set(); }, { danger: true }); } else set(); }
  else if (k === "cfgn") { const n = Math.min(+t.max, Math.max(+t.min, Math.round(+t.value) || +t.min)), old = config[v]; t.value = n; if (n !== old) { config[v] = n; const m = `${t.getAttribute("aria-label")}: ${n}`; log("Settings", m); toast(m, () => (config[v] = old)); } }
});
document.addEventListener("submit", (e) => {
  e.preventDefault(); const k = e.target.dataset.form; if (FORMS[k]) return FORMS[k](e.target);
  if (k === "confirm") { const f = confirmFn; $("#modal").close(); f?.(); render(); }
  if (k === "invite") { const c = checkEmails($("#inv-emails").value), co = $("#inv-cohort").value, note = $("#inv-note").value; c.ok.forEach((em, i) => testers.push({ id: "n" + testers.length + i, user: null, name: "", email: em, cohort: co, status: "invited", invited: new Date(NOW), activated: null, notes: note })); log("Beta", `Invited ${plural(c.ok.length, "tester")} to ${co}`); closeAll(); S.tTab = "invited"; S.tQ = ""; go("testers"); toast(`${plural(c.ok.length, "invite")} sent in this demo`); }
  if (k === "grant") { const u = users.find((x) => x.email === $("#grant-email").value.trim().toLowerCase()); if (!u) return ($("#grant-err").textContent = "No account uses this email. Check it, or ask them to sign up first."); if (u.role === "Admin") return ($("#grant-err").textContent = "This person is already an admin."); u.role = "Admin"; u.by = "Alex Lin"; log("Access", `Gave ${u.name} the Admin role`); closeAll(); render(); toast(`${u.name} is now an admin`, () => (u.role = "Member")); }
  if (k === "announce") { announcements.unshift({ ...D, state: "Live", at: new Date(NOW), seen: 0 }); log("Announcement", `Published “${D.title}”`); render(); toast("Announcement published"); }
  if (k === "url") { lookup($("#url").value.trim()); render(); }
});
function lookup(raw) {
  let u; try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : "https://" + raw); } catch { S.urlResult = `<p class="err">That is not a complete link. Start with https://</p>`; return; }
  if (!/^https?:$/.test(u.protocol) || !raw) S.urlResult = `<p class="err">Only http and https links can be looked up.</p><code>INVALID_URL</code>`;
  else if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/.test(u.hostname)) S.urlResult = `<p class="err">Refused. This link points to a private network.</p><code>SSRF_DETECTED</code>`;
  else { const h = u.hostname.replace("www.", ""), p = /(^|\.)github\.com$/.test(h) ? "GitHub" : /(^|\.)(youtube\.com|youtu\.be)$/.test(h) ? "YouTube" : /(^|\.)instagram\.com$/.test(h) ? "Instagram" : "Website"; S.urlResult = p === "Instagram" ? `<p class="err">Instagram gave no title or image. The link would be saved without a preview.</p><code>PROVIDER_ERROR</code>` : `<dl class="kv"><div><dt>Provider</dt><dd>${p}</dd></div><div><dt>Site</dt><dd>${esc(h)}</dd></div><div><dt>Typical time</dt><dd>${{ GitHub: "0.6 s", YouTube: "0.7 s", Website: "2.2 s" }[p]} or less</dd></div><div><dt>Result</dt><dd>${chip("ok", "Title and image found")}</dd></div></dl>`; }
}

/* Command palette */
let palItems = [], palAt = 0;
function openPalette() { const p = $("#palette"); p.innerHTML = `<input id="pal-q" type="text" placeholder="Go to a page, person or report" aria-label="Search the console" autocomplete="off"><ul id="pal-list"></ul>`; if (!p.open) p.showModal(); drawPalette(""); $("#pal-q").focus(); }
function drawPalette(q) {
  const m = (s) => s.toLowerCase().includes(q.toLowerCase().trim());
  palItems = [...PAGES.filter((p) => m(p[1])).map((p) => [p[2], p[1], "Page", "go", p[0]]), ...[["plus", "Invite testers", "Action", "invite"], ["sun", "Switch theme", "Action", "theme"], ["pulse", "Pause or play motion", "Action", "motion"], ["siren", "Open an incident", "Action", "inc-new"], ["list", "Keyboard shortcuts", "Action", "keys"], ["plan", "Show or hide build notes", "Action", "notes"]].filter((a) => m(a[1])), ...(q ? feedback.filter((f) => m(f.title + f.id)).slice(0, 6).map((f) => ["inbox", f.title, f.id, "fb-go", f.id]) : []), ...(q ? users.filter((u) => m(u.name + u.email)).slice(0, 6).map((u) => ["users", u.name, "User", "user", u.id]) : [])];
  palAt = 0;
  $("#pal-list").innerHTML = palItems.length ? palItems.map(([ic, t, k], i) => `<li><button data-pal="${i}" class="${i ? "" : "on"}">${icon(ic)}${esc(t)}<small>${k}</small></button></li>`).join("") : empty("Nothing found", "Try a page name, an email or a report number.");
}
const runPal = (i) => { const p = palItems[i]; if (!p) return; $("#palette").close(); ACT[p[3]](p[4]); };
$("#palette").addEventListener("click", (e) => { const b = e.target.closest("[data-pal]"); if (b) runPal(+b.dataset.pal); });
$("#palette").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const n = palItems.length; if (!n) return; palAt = (palAt + (e.key === "ArrowDown" ? 1 : n - 1)) % n; document.querySelectorAll("[data-pal]").forEach((b, i) => { b.classList.toggle("on", i === palAt); if (i === palAt) b.scrollIntoView({ block: "nearest" }); }); }
  if (e.key === "Enter" && e.target.id === "pal-q") { e.preventDefault(); runPal(palAt); }
});
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); return openPalette(); }
  if (e.key === "Escape") { document.body.classList.remove("nav-open"); $("#bell-pop").hidden = $("#me-pop").hidden = true; }
  const c = e.target.closest?.("[data-chart]");
  if (c && /^Arrow(Left|Right)$/.test(e.key)) { e.preventDefault(); const n = charts[c.id].labels.length; return tipAt(c, Math.max(0, Math.min(n - 1, (+(c.dataset.i ?? n) || 0) + (e.key === "ArrowRight" ? 1 : -1)))); }
  if (e.target.matches("input,textarea,select") || document.querySelector("dialog[open]") || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "?") { e.preventDefault(); return ACT.keys(); }
  if (e.key === "/") { e.preventDefault(); return openPalette(); }
  if (page !== "feedback" || S.fbView !== "list") return;
  const l = fbFilter(), i = l.findIndex((f) => f.id === S.fbSel), k = e.key.toLowerCase();
  if ((k === "j" || k === "k") && l.length) { S.fbSel = l[Math.max(0, Math.min(l.length - 1, i + (k === "j" ? 1 : -1)))].id; render(); $(".desk [aria-current]")?.scrollIntoView({ block: "nearest" }); }
  if (/^[1-5]$/.test(k) && curFb()) setFb(curFb(), "status", Object.keys(FB_STATUS)[k - 1]);
});
/* Chart and mark tooltips */
document.addEventListener("pointermove", (e) => {
  const c = e.target.closest?.("[data-chart]"), t = e.target.closest?.("[data-tip]"), svg = c && $("svg", c);
  if (svg) { const x = e.clientX - c.getBoundingClientRect().left - svg.dataset.l, n = charts[c.id].labels.length, f = x / svg.dataset.iw, i = svg.dataset.type === "line" ? Math.round(f * (n - 1)) : Math.floor(f * n); hideTip(); tipAt(c, Math.max(0, Math.min(n - 1, i)), e.clientX, e.clientY); }
  else if (t) showTip(esc(t.dataset.tip), e.clientX, e.clientY); else if (!$("#tip").hidden) hideTip();
});
document.addEventListener("focusout", (e) => { if (e.target.matches?.("[data-chart]")) hideTip(); });
/* Board drag and drop */
let dragId;
document.addEventListener("dragstart", (e) => { const a = e.target.closest?.("article"); if (a) { dragId = a.dataset.id; e.dataTransfer.setData("text/plain", dragId); a.classList.add("drag"); } });
document.addEventListener("dragend", () => { document.querySelectorAll(".drag,.over").forEach((x) => x.classList.remove("drag", "over")); });
document.addEventListener("dragover", (e) => { const d = e.target.closest?.("[data-drop]"); document.querySelectorAll(".over").forEach((x) => x !== d && x.classList.remove("over")); if (d) { e.preventDefault(); d.classList.add("over"); } });
document.addEventListener("drop", (e) => { const d = e.target.closest?.("[data-drop]"), f = feedback.find((x) => x.id === dragId); if (d && f) { e.preventDefault(); setFb(f, "status", d.dataset.drop); } });

$("#menu").innerHTML = icon("menu"); $("#theme-btn").innerHTML = icon("sun");
$("#search-btn").innerHTML = `${icon("search", 16)}<span>Search the console</span><kbd>${/Mac|iP/.test(navigator.platform) ? "⌘" : "Ctrl"} K</kbd>`;
$("#notes-btn").innerHTML = `${icon("plan", 16)}<span>Build notes</span>`; $("#notes-btn").setAttribute("aria-label", "Build notes: show where data comes from");
if (store("dv-admin-notes")) { document.body.classList.add("notes-on"); $("#notes-btn").setAttribute("aria-pressed", "true"); }
if (store("dv-admin-still")) document.body.classList.add("still");
/* Hovering a box in a flow diagram keeps only its own lines bright. */
const hot = (e) => { const n = e.target.closest?.("[data-node]"), f = document.querySelector(".flow.hot"); if (f && (!n || !f.contains(n))) { f.classList.remove("hot"); f.querySelectorAll(".lit").forEach((g) => g.classList.remove("lit")); } if (n) { const fl = n.closest(".flow"); fl.classList.add("hot"); fl.querySelectorAll("g[data-a]").forEach((g) => g.classList.toggle("lit", g.dataset.a === n.dataset.node || g.dataset.b === n.dataset.node)); } };
document.addEventListener("pointerover", hot); document.addEventListener("focusin", hot);
/* Sample events keep arriving while System health is open. */
const feed = telemetry.filter((t) => t[1] !== "error").slice();
let feedAt = 0;
setInterval(() => {
  const ul = $("#events"); if (!ul || calm() || document.hidden || ul.matches(":hover")) return;
  const next = [0, ...feed[feedAt++ % feed.length].slice(1)]; telemetry.forEach((t) => (t[0] += 1)); telemetry.unshift(next); telemetry.pop();
  ul.innerHTML = telemetry.filter((t) => !S.logLevel || t[1] === S.logLevel).map(eventRow).join(""); if (!S.logLevel || S.logLevel === next[1]) ul.firstElementChild?.classList.add("fresh");
}, 4500);
let lastW = 0;
new ResizeObserver(() => { const w = $("#main").clientWidth; if (w !== lastW) { lastW = w; draws.forEach((d) => d()); } }).observe($("#main"));
addEventListener("hashchange", route);
route();
