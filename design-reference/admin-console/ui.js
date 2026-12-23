/* Small shared pieces: formatting, icons, labels, tables and charts. */
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (n) => n.toLocaleString("en-US");
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const plural = (n, w, p = w + "s") => `${num(n)} ${n === 1 ? w : p}`;
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const day = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const clock = (d) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const ago = (d) => {
  if (!d) return "Never";
  const m = Math.max(0, Math.round((NOW - d) / 6e4));
  if (m < 1) return "Just now";
  if (m < 60) return m + " min ago";
  if (m < 1440) return Math.round(m / 60) + " h ago";
  return m < 1440 * 14 ? plural(Math.round(m / 1440), "day") + " ago" : day(d);
};

const ICONS = {
  siren: "M7 18v-6a5 5 0 0110 0v6M4 18h16v3H4zM12 3v2M4.500 6L6 7.500M19.500 6L18 7.500", key: "M8 16a4 4 0 100-8 4 4 0 000 8zM12 12h9v3.500M17 12v2.500", eye: "M4 5h16v14H4zM4 9h16M7 7h.01", swatch: "M4 4h7v16H4zM11 8l5-3 4 7-9 6",
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z", inbox: "M4 13l3-8h10l3 8v6H4zM4 13h5l1.5 3h3L15 13h5", ticket: "M4 7h16v3.5a1.5 1.5 0 000 3V17H4v-3.5a1.5 1.5 0 000-3zM14 7v10",
  users: "M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.5a3.5 3.5 0 010 6.500M18 14.500c2.200.8 3.500 2.800 3.500 5.500", library: "M5 4h3v16H5zM10 4h3v16h-3zM15.500 5l3-.7 3 15-3 .7z", link: "M10 14a4 4 0 005.700 0l3-3a4 4 0 00-5.700-5.700l-1 1M14 10a4 4 0 00-5.700 0l-3 3a4 4 0 005.700 5.700l1-1",
  pulse: "M3 12h4l3-7 4 14 3-7h4", lock: "M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 017 0v3M12 14.500v2", horn: "M4 10v4h3l8 4V6l-8 4zM18.500 9.500a4 4 0 010 5M8 14l1 5h2.500", shield: "M12 3l8 3v5.500c0 4.500-3.200 8-8 9.500-4.800-1.500-8-5-8-9.500V6z",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01", gear: "M4 7h10M18 7h2M4 17h2M10 17h10M16 9.500a2.500 2.500 0 100-5 2.500 2.500 0 000 5zM8 19.500a2.500 2.500 0 100-5 2.500 2.500 0 000 5z",
  search: "M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l4.500 4.500", sun: "M12 16a4 4 0 100-8 4 4 0 000 8zM12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600L7 7M17 17l1.400 1.400M5.600 18.400L7 17M17 7l1.400-1.400", bell: "M6 16V11a6 6 0 0112 0v5l1.500 2h-15zM10 21h4", menu: "M4 7h16M4 12h16M4 17h16", x: "M6 6l12 12M18 6L6 18",
  check: "M5 12.500l4.500 4.500L19 7.500", alert: "M12 4l9 16H3zM12 10v4M12 17h.01", block: "M12 21a9 9 0 100-18 9 9 0 000 18zM12 7.500v5M12 16h.01", clock: "M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2", plus: "M12 5v14M5 12h14", right: "M9 6l6 6-6 6", left: "M15 6l-6 6 6 6", up: "M7 14l5-5 5 5", down: "M7 10l5 5 5-5", copy: "M9 9h11v11H9zM5 15H4V4h11v1", plan: "M4 4h16v16H4zM4 9h16M9 9v11", board: "M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v11h-4z", image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.500 9.500h.01"
};
const icon = (n, s = 18) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`;

const FB_STATUS = { new: "New", triaged: "Triaged", in_progress: "In progress", resolved: "Resolved", wont_fix: "Won't fix" };
const FB_CAT = { bug: "Bug", ux: "Usability", feature: "Feature idea", performance: "Speed", other: "Other" };
const SEV = ["low", "medium", "high", "critical"];
const sev = (s) => `<span class="sev ${s}"><i aria-hidden="true">${SEV.map((_, i) => `<s class="${i <= SEV.indexOf(s) ? "f" : ""}"></s>`).join("")}</i>${cap(s)}</span>`;
const TONE = { active: "good", Active: "good", Live: "good", Synced: "good", resolved: "good", ok: "good", invited: "warn", warn: "warn", Draft: "warn", "Local only": "warn", new: "bad", revoked: "bad", Suspended: "bad", "Sync error": "bad", "Rolled back": "bad" };
const TICON = { good: "check", warn: "clock", bad: "block" };
const chip = (key, text = cap(key)) => `<span class="chip ${TONE[key] || ""}">${TONE[key] ? icon(TICON[TONE[key]], 13) : ""}${esc(text)}</span>`;
const initials = (n) => n.split(/[ .@]/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const person = (name, email) => `<div class="person"><span class="ava">${esc(initials(name || email))}</span><span><b>${esc(name || email)}</b><small>${esc(name ? email : "No account yet")}</small></span></div>`;

const src = (k) => { const s = SOURCES[k]; return s ? `<p class="src ${s[0] ? "" : "new"}"><b>${s[0] ? "Data exists" : "Needs backend"}</b><span>${esc(s[1])}</span></p>` : ""; };
const sec = (title, { sub = "", tools = "", s = "", body = "" }) => `<section class="sec"><div class="sec-h"><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ""}${tools}</div>${src(s)}${body}</section>`;
const head = (title, sub, acts = "") => `<div class="head"><div><h1>${title}</h1><p>${sub}</p></div><div class="acts">${acts}</div></div>`;
const seg = (act, cur, opts, label) => `<div class="seg" role="group" aria-label="${label}">${opts.map(([v, t]) => `<button data-act="${act}" data-v="${v}" aria-pressed="${String(v) === String(cur)}">${t}</button>`).join("")}</div>`;
const tabs = (act, cur, opts) => `<div class="tabs" data-keep="tabs-${act}">${opts.map(([v, t, n]) => `<button data-act="${act}" data-v="${v}" aria-pressed="${v === cur}">${t}${n == null ? "" : `<span>${n}</span>`}</button>`).join("")}</div>`;
const select = (id, cur, opts, label) => `<select id="${id}" data-change="${id}" aria-label="${label}">${opts.map(([v, t]) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
const empty = (t, p, btn = "") => `<div class="empty"><b>${t}</b>${p}<br>${btn}</div>`;

/* cols: [label, cellFn, {n: right-align, k: sort key}] */
const table = (cols, rows, { row = () => "", sort, act = "sort" } = {}) => `<table class="stack"><thead><tr>${cols.map(([l, , o = {}]) => {
  const on = sort && o.k === sort.k;
  return `<th scope="col" class="${o.n ? "n" : ""}" ${o.k ? `aria-sort="${on ? (sort.d > 0 ? "ascending" : "descending") : "none"}"` : ""}>${o.k ? `<button data-act="${act}" data-v="${o.k}">${l}${on ? icon(sort.d > 0 ? "up" : "down", 14) : ""}</button>` : l}</th>`;
}).join("")}</tr></thead><tbody>${rows.map((r) => `<tr ${row(r)}>${cols.map(([l, f, o = {}]) => `<td data-l="${o.bare ? "" : l.replace(/<[^>]+>/g, "")}" class="${o.n ? "n" : ""}">${f(r)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;

/* Charts. Each call returns HTML and queues a draw function that runs once the element has a width. */
let draws = [], uid = 0;
const legend = (series) => (series.length < 2 ? "" : `<div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join("")}</div>`);
function chart(type, labels, series, small) {
  const id = "c" + uid++;
  draws.push(() => { const el = document.getElementById(id); if (el && el.clientWidth) el.innerHTML = plot(type, labels, series, el.clientWidth, el.clientHeight); });
  charts[id] = { labels, series };
  const data = `<details class="data"><summary>View as table</summary><div><table><thead><tr><th scope="col">Date</th>${series.map((s) => `<th scope="col" class="n">${s.name}</th>`).join("")}</tr></thead><tbody>${labels.map((l, i) => `<tr><td>${l}</td>${series.map((s) => `<td class="n">${s.vals[i]}</td>`).join("")}</tr>`).join("")}</tbody></table></div></details>`;
  return `${legend(series)}<div class="chart ${small ? "sm" : ""}" id="${id}" data-chart tabindex="0" role="img" aria-label="${series.map((s) => s.name).join(" and ")}, ${labels[0]} to ${labels.at(-1)}. Full values are in the table below."></div>${data}`;
}
const charts = {};
function plot(type, labels, series, w, h) {
  const max = Math.max(4, ...series.flatMap((s) => s.vals)), mag = 10 ** Math.floor(Math.log10(max / 3));
  const step = [1, 2, 5, 10].map((k) => k * mag).find((k) => k >= max / 4 && k >= 1) || 10 * mag, top = Math.ceil(max / step) * step;
  const L = 34, R = 8, T = 8, B = 24, n = labels.length, iw = w - L - R, ih = h - T - B;
  const band = iw / n, x = (i) => (type === "line" ? L + (i / (n - 1)) * iw : L + band * (i + 0.5)), y = (v) => T + ih - (v / top) * ih;
  let g = "";
  for (let v = 0; v <= top; v += step) g += `<line x1="${L}" x2="${w - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(${v ? "--rule" : "--rule-strong"})"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${num(v)}</text>`;
  const every = Math.ceil(n / Math.max(2, Math.floor(iw / 78)));
  labels.forEach((l, i) => { if ((n - 1 - i) % every === 0) g += `<text x="${x(i)}" y="${h - 5}" text-anchor="${type === "line" && i === n - 1 ? "end" : type === "line" && i === 0 ? "start" : "middle"}">${l}</text>`; });
  g += `<line class="hair" y1="${T}" y2="${T + ih}" stroke="var(--rule-strong)" visibility="hidden"/>`;
  if (type === "line") [...series].reverse().forEach((s) => {
    const p = s.vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("L");
    if (s === series[0]) g += `<path d="M${L},${y(0)}L${p}L${x(n - 1)},${y(0)}Z" class="area" fill="${s.color}" opacity=".1"/>`;
    g += `<path class="ln" pathLength="1" d="M${p}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${x(n - 1)}" cy="${y(s.vals[n - 1])}" r="4" fill="${s.color}" stroke="var(--canvas)" stroke-width="2"/>`;
  });
  else {
    const bw = Math.min(22, (band * 0.7) / series.length);
    series.forEach((s, k) => s.vals.forEach((v, i) => {
      if (!v) return;
      const bx = x(i) - (bw * series.length + 2 * (series.length - 1)) / 2 + k * (bw + 2), by = y(v), r = Math.min(4, y(0) - by);
      g += `<path class="br" style="--i:${i}" d="M${bx},${y(0)}V${by + r}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}V${y(0)}Z" fill="${s.color}"/>`;
    }));
  }
  return `<svg viewBox="0 0 ${w} ${h}" data-l="${L}" data-iw="${iw}" data-type="${type}" aria-hidden="true">${g}</svg>`;
}
function tipAt(el, i, cx, cy) {
  const { labels, series } = charts[el.id], svg = $("svg", el), hair = $(".hair", el), L = +svg.dataset.l, iw = +svg.dataset.iw, n = labels.length;
  const px = svg.dataset.type === "line" ? L + (i / (n - 1)) * iw : L + (iw / n) * (i + 0.5);
  hair.setAttribute("x1", px); hair.setAttribute("x2", px); hair.setAttribute("visibility", "visible");
  el.dataset.i = i;
  showTip(`<div>${labels[i]}</div>${series.map((s) => `<div><i style="background:${s.color}"></i><b>${num(s.vals[i])}</b>${s.name}</div>`).join("")}`, cx ?? el.getBoundingClientRect().left + px, cy ?? el.getBoundingClientRect().top + 40);
}
function showTip(html, x, y) {
  const t = $("#tip"); t.innerHTML = html; t.hidden = false;
  t.style.left = Math.max(8, Math.min(innerWidth - t.offsetWidth - 8, x + 14)) + "px"; t.style.top = Math.max(8, y - t.offsetHeight - 10) + "px";
}
const hideTip = () => { $("#tip").hidden = true; document.querySelectorAll(".hair").forEach((h) => h.setAttribute("visibility", "hidden")); };
const hbars = (rows, color = "var(--s1)", unit = "") => { const m = Math.max(...rows.map((r) => r[1])); return `<ul class="hbars">${rows.map(([l, v], i) => `<li style="--i:${i}"><span>${l}</span><u style="width:${(v / m) * 100}%;background:${color}"></u><b>${num(v)}${unit}</b></li>`).join("")}</ul>`; };
