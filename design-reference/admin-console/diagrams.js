/* Diagrams and motion. Diagrams draw at their real width, so text never scales. */
const calm = () => document.body.classList.contains("still") || matchMedia("(prefers-reduced-motion: reduce)").matches;

/* An empty box filled by fn(width, height) after layout and again on resize. */
function canvas(h, fn, label = "", cls = "") {
  const id = "c" + draws.length;
  draws.push(() => { const el = document.getElementById(id); if (!el || !el.clientWidth) return; const o = fn(el.clientWidth); el.style.height = (o.h || h) + "px"; el.innerHTML = o.html ?? o; });
  return `<div class="cv ${cls}" id="${id}" style="height:${h}px" ${label ? `role="group" aria-label="${esc(label)}"` : ""}></div>`;
}
const spark = (vals) => { const m = Math.max(1, ...vals), p = vals.map((v, i) => `${((i / (vals.length - 1)) * 100).toFixed(1)},${(30 - (v / m) * 27).toFixed(1)}`).join("L"); return `<svg class="spark" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true"><path d="M0,32L${p}L100,32Z" fill="var(--s1)" opacity=".12"/><path d="M${p}" fill="none" stroke="var(--s1)" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`; };
const ring = (v, size = 92, text = v + "%", color = "var(--s1)") => `<span class="ring" style="--v:${v};--sz:${size}px;--c:${color}"><b>${text}</b></span>`;
const meter = (v, max, text = num(v), tone = "--s2") => `<span class="meter"><i style="width:${Math.max(2, (v / max) * 100)}%;background:var(${tone})"></i></span><span class="mt">${text}</span>`;
const motionBtn = () => `<button class="btn ghost" data-act="motion">${calm() ? "Play motion" : "Pause motion"}</button>`;

/* Boxes joined by lines. Dots run along each line; closer dots mean more traffic.
   nodes: {id, t, d, ic, tone, at: [col, row], nat: [col, row] on phones, go}   edges: [from, to, volume, tone] */
function flow(nodes, edges, cols, rows, nrows, label) {
  const top = Math.max(...edges.map((e) => e[2]));
  return canvas(rows * 78, (w) => {
    const thin = w < 680, C = thin ? 2 : cols, R = thin ? nrows : rows, rh = thin ? 84 : 78, bw = Math.min(thin ? 160 : 186, w / C - (thin ? 12 : 44)), bh = 56, h = R * rh;
    const pos = Object.fromEntries(nodes.map((n) => { const [c, r] = thin ? n.nat : n.at; return [n.id, [thin ? (c + 0.5) * (w / C) : bw / 2 + 1 + (c / (C - 1)) * (w - bw - 2), (r + 0.5) * rh]]; }));
    const path = (a, b) => { const [ax, ay] = pos[a], [bx, by] = pos[b]; if (thin) { const y1 = ay + bh / 2, y2 = by - bh / 2, m = (y1 + y2) / 2; return `M${ax},${y1}C${ax},${m} ${bx},${m} ${bx},${y2}`; } const x1 = ax + bw / 2, x2 = bx - bw / 2, m = (x1 + x2) / 2; return `M${x1},${ay}C${m},${ay} ${m},${by} ${x2},${by}`; };
    const lines = edges.map(([a, b, v, tone]) => { const d = path(a, b), k = Math.sqrt(v / top), gap = Math.round(16 + (1 - k) * 44), c = `var(--${tone || "s2"})`; return `<g data-a="${a}" data-b="${b}"><path d="${d}" fill="none" stroke="${c}" stroke-width="${(2 + k * 11).toFixed(1)}" opacity=".2"/><path class="run" d="${d}" fill="none" stroke="${c}" stroke-width="5" stroke-linecap="round" stroke-dasharray="0 ${gap}" style="--gap:-${gap}px;animation-duration:${(gap / 34).toFixed(2)}s"/></g>`; }).join("");
    return { h, html: `<svg width="${w}" height="${h}" aria-hidden="true">${lines}</svg>${nodes.map((n, i) => { const [x, y] = pos[n.id], tag = n.go ? "button" : "div"; return `<${tag} class="node ${n.tone || ""}" data-node="${n.id}" ${n.go ? `data-act="go" data-v="${n.go}"` : ""} style="left:${x - bw / 2}px;top:${y - bh / 2}px;width:${bw}px;height:${bh}px;--i:${i}">${icon(n.ic, 18)}<span><b>${n.t}</b><small>${n.d}</small></span></${tag}>`; }).join("")}` };
  }, label, "flow");
}

/* The invite river: its width is the number of people still taking part. */
function river(steps, lost) {
  const pic = canvas(190, (w) => {
    const n = steps.length, max = steps[0][1], H = 112, x = (i) => (i / n) * w, y = (v) => (v / max) * H, seg = w / n;
    let g = "";
    steps.forEach(([, v], i) => {
      const nx = steps[i + 1]?.[1] ?? v, x0 = x(i), x1 = x(i) + seg * 0.5, x2 = x(i + 1), m = (x1 + x2) / 2;
      g += `<path class="wave" style="--i:${i}" d="M${x0},0H${x2}V${y(nx)}C${m},${y(nx)} ${m},${y(v)} ${x1},${y(v)}H${x0}Z" fill="var(--s1)" opacity="${1 - i * 0.14}"/>`;
      if (i < n - 1 && v > nx) { const a = y(nx), b = y(v), ex = x2 - seg * 0.12; g += `<path d="M${x1},${b}C${m},${b} ${m},${a} ${x2},${a}" fill="none"/><path class="run" d="M${x1 + 4},${b + 4}C${ex},${b + 4} ${ex},${b + 12} ${ex},158" fill="none" stroke="var(--rule-strong)" stroke-width="4" stroke-linecap="round" stroke-dasharray="0 12" style="--gap:-12px;animation-duration:.8s"/><text x="${Math.min(ex, w - 4)}" y="180" text-anchor="middle">${v - nx} ${lost[i]}</text>`; }
    });
    [14, 34].forEach((yy, k) => (g += `<path class="run" d="M0,${yy}H${w}" stroke="#fff" opacity=".45" stroke-width="3" stroke-linecap="round" stroke-dasharray="0 ${34 + k * 18}" style="--gap:-${34 + k * 18}px;animation-duration:${1.6 + k}s"/>`));
    return `<svg width="${w}" height="190" aria-hidden="true">${g}</svg>`;
  });
  return `<div class="river">${pic}<ol class="funnel">${steps.map(([l, v]) => `<li><p><strong>${v}</strong>${l}</p></li>`).join("")}</ol></div>`;
}

/* Every tester as a coin. The rim fills as they get to 10 saved links. */
const coins = (list) => `<div class="legend"><span><i class="k on"></i>Rim fills up to 10 saved links</span><span><i class="k wait"></i>Invited</span><span><i class="k off"></i>Revoked</span><span><i class="k rep"></i>Sent a report</span></div>${[...new Set(list.map((t) => t.cohort))].sort().map((c) => `<div class="coins"><b>${c}</b><div>${list.filter((t) => t.cohort === c).map((t, i) => { const u = t.user && userOf(t.user), r = u ? reportsBy(u.id) : 0; return `<button class="coin ${t.status}" style="--v:${u ? Math.min(100, u.count * 10) : 0};--i:${i}" ${u ? `data-act="user" data-v="${u.id}"` : `data-act="t-find" data-v="${esc(t.email)}"`} data-tip="${esc(t.name || t.email)}: ${u ? `${plural(u.count, "link")}, ${plural(r, "report")}` : "not joined yet"}" aria-label="${esc(t.name || t.email)}, ${t.status}${u ? `, ${plural(u.count, "link")}, ${plural(r, "report")}` : ""}"><span>${esc(initials(t.name || t.email))}</span>${r ? "<i></i>" : ""}</button>`; }).join("")}</div></div>`).join("")}`;

/* People by how much they saved and how long they have been away. */
function peopleMap() {
  const h = 300, maxD = 45, top = Math.ceil(Math.max(...users.map((u) => u.count)) / 25) * 25;
  return `<div class="legend"><span><i style="background:var(--s1);border-radius:50%"></i>Beta testers</span><span><i style="background:var(--s2);border-radius:50%"></i>Everyone else</span></div>` + canvas(h, (w) => {
    const L = 34, B = 40, x = (d) => w - 14 - Math.sqrt(Math.min(d, maxD) / maxD) * (w - L - 26), y = (c) => 10 + (h - B - 10) * (1 - Math.sqrt(c / top));
    const ticks = [0, 10, 25, 50, top].filter((v, i, a) => a.indexOf(v) === i), cut = x(14);
    return `<svg width="${w}" height="${h}"><rect x="${L}" y="10" width="${cut - L}" height="${y(10) - 10}" fill="var(--warn-bg)" rx="4"/><text x="${L + 10}" y="28" class="big">Worth winning back</text><text x="${w - 14}" y="${h - B - 8}" text-anchor="end" class="big">Just getting started</text>
    ${ticks.map((v) => `<line x1="${L}" x2="${w - 6}" y1="${y(v)}" y2="${y(v)}" stroke="var(--rule)"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("")}
    ${[45, 30, 14, 4, 0].map((d) => `<text x="${x(d)}" y="${h - B + 20}" text-anchor="${d ? "middle" : "end"}">${d ? (d === 45 ? "45+" : d) + (w < 420 ? "" : " days ago") : "Today"}</text>`).join("")}
    ${users.map((u, i) => { const d = (NOW - u.last) / DAY, t = testers.some((z) => z.user === u.id); return `<circle class="dot" style="--i:${i % 40}" cx="${(x(d) - (i % 5) * 1.5).toFixed(1)}" cy="${y(u.count).toFixed(1)}" r="5.5" fill="var(${t ? "--s1" : "--s2"})" stroke="var(--canvas)" stroke-width="1.5" data-act="user" data-v="${u.id}" data-tip="${esc(u.name)}: ${plural(u.count, "link")}, seen ${ago(u.last).toLowerCase()}"/>`; }).join("")}</svg>`;
  }, "Map of users by links saved and last visit. The same people are in the table below.") + `<p class="hint">Up means more links saved. Right means seen recently. Pick a dot to open the account.</p>`;
}

/* Squarified treemap. */
function treemap(rows) {
  const sum = rows.reduce((a, r) => a + r[1], 0);
  return canvas(290, (w) => {
    const H = 290, out = []; let X = 0, Y = 0, W = w, h = H, left = rows.map(([l, v]) => [l, v, (v / sum) * w * H]);
    const worst = (r, s) => { const t = r.reduce((a, b) => a + b[2], 0); return Math.max(...r.map((b) => Math.max((s * s * b[2]) / (t * t), (t * t) / (s * s * b[2])))); };
    while (left.length) {
      const s = Math.min(W, h); let r = [left[0]], k = 1;
      while (k < left.length && worst([...r, left[k]], s) <= worst(r, s)) r.push(left[k++]);
      const t = r.reduce((a, b) => a + b[2], 0) / s; let p = 0;
      r.forEach(([l, v, a]) => { const q = a / t; out.push(W >= h ? [l, v, X, Y + p, t, q] : [l, v, X + p, Y, q, t]); p += q; });
      if (W >= h) { X += t; W -= t; } else { Y += t; h -= t; } left = left.slice(k);
    }
    return out.map(([l, v, x, y, a, b], i) => `<div class="tile" data-tip="${l}: ${num(v)} links, ${pct(v, sum)}%" style="left:${x}px;top:${y}px;width:${a - 3}px;height:${b - 3}px;--i:${i}">${a > Math.max(...l.replace("&amp;", "&").split(" ").map((x) => x.length)) * 7.6 + 20 && b > 26 + 20 * Math.floor((l.replace("&amp;", "&").length * 7.4) / (a - 20)) ? `<b>${l}</b>` : ""}${a > 46 && b > 50 + 18 * Math.floor((l.replace("&amp;", "&").length * 7.4) / (a - 20)) ? `<span style="font-size:${Math.max(14, Math.min(32, a / 6))}px">${pct(v, sum)}%</span>` : ""}</div>`).join("");
  }, "Categories by share: " + rows.map(([l, v]) => `${l.replace("&amp;", "and")} ${pct(v, sum)}%`).join(", "));
}

/* One square per day since the first account. */
function calendar() {
  const weeks = 11, dow = (NOW.getDay() + 6) % 7, days = perDay(weeks * 7, (hit) => resources.forEach((r) => hit(r.ago))), max = Math.max(...days);
  const cell = (w, d) => { const back = (weeks - 1 - w) * 7 + dow - d; return back < 0 || back >= days.length ? null : [back, days[days.length - 1 - back]]; };
  const month = (w) => { const m = (k) => new Date(+NOW - ((weeks - 1 - k) * 7 + dow) * DAY).toLocaleDateString("en-GB", { month: "short" }); return w === 0 || m(w) !== m(w - 1) ? m(w) : ""; };
  const best = days.indexOf(max);
  return `<div class="cal" role="img" aria-label="Links saved per day over ${weeks} weeks. Busiest day ${day(new Date(+NOW - (days.length - 1 - best) * DAY))} with ${max}"><span></span>${Array.from({ length: weeks }, (_, w) => `<small>${month(w)}</small>`).join("")}${["Mon", "", "Wed", "", "Fri", "", "Sun"].map((n, d) => `<small>${n}</small>${Array.from({ length: weeks }, (_, w) => { const c = cell(w, d); return c ? `<i style="--k:${c[1] ? Math.round(14 + (c[1] / max) * 86) : 0}%;--i:${w}" data-tip="${day(new Date(+NOW - c[0] * DAY))}: ${plural(c[1], "link")}"></i>` : "<span></span>"; }).join("")}`).join("")}</div><p class="hint" style="margin-top:10px">Stronger color means more links saved. Busiest day: ${day(new Date(+NOW - (days.length - 1 - best) * DAY))}, with ${max}.</p>`;
}

/* Each open report is a dot, placed by severity and category. */
const DOT = { new: "--s1", triaged: "--s3", in_progress: "--s2" };
const fbMap = (big) => { const list = feedback.filter(open), cats = Object.entries(FB_CAT).filter(([c]) => c !== "other" || list.some((f) => f.category === c)); return `<div class="legend">${Object.entries(DOT).map(([s, c]) => `<span><i style="background:var(${c});border-radius:50%"></i>${FB_STATUS[s]}</span>`).join("")}</div><div class="fmap ${big ? "big" : ""}" style="--n:${cats.length}"><span></span>${cats.map(([, t]) => `<small>${t}</small>`).join("")}${[...SEV].reverse().map((s, r) => `<span class="lab">${sev(s)}</span>${cats.map(([c]) => { const f = list.filter((x) => x.category === c && x.severity === s); return `<div class="cell r${r}">${f.map((x, i) => `<button data-act="fb-go" data-v="${x.id}" style="background:var(${DOT[x.status]});--i:${r + i}" data-tip="${esc(x.title)}" aria-label="${esc(x.title)}, ${s} ${FB_CAT[c]}, ${FB_STATUS[x.status]}"></button>`).join("")}</div>`; }).join("")}`).join("")}</div><p class="hint" style="margin-top:8px">One dot is one open report. Pick a dot to read it.</p>`; };

/* Reports moving through the four stages, with how many are in each. */
const stages = () => { const c = (s) => feedback.filter((f) => f.status === s).length, S4 = [["New", c("new"), "--s1", "new"], ["Triaged", c("triaged"), "--s3", "triaged"], ["In progress", c("in_progress"), "--s2", "in_progress"], ["Closed", c("resolved") + c("wont_fix"), "--rule-strong", "resolved"]]; return `<ol class="stages">${S4.map(([t, n, col, k], i) => `<li style="--c:var(${col});--i:${i}"><button data-act="fb-tab" data-v="${k}"><strong>${n}</strong>${t}</button></li>`).join("")}</ol>`; };

/* Admin actions by area across the last seven days. */
const lanes = (rows) => { const span = 7 * DAY, areas = [...new Set(rows.map((a) => a.area))].sort(); return `<div class="lanes" role="img" aria-label="Actions by area over 7 days. The same actions are listed below">${areas.map((ar, i) => `<div><span>${ar}</span><p>${rows.filter((a) => a.area === ar && NOW - a.at < span).map((a) => `<i style="left:${(1 - (NOW - a.at) / span) * 100}%;--i:${i}" data-tip="${esc(a.what)}, ${ago(a.at)}"></i>`).join("")}</p></div>`).join("")}<div class="ax"><span></span><p>${[6, 4, 2, 0].map((d) => `<small style="left:${((7 - d) / 7) * 100}%">${d ? day(new Date(+NOW - d * DAY)) : "Today"}</small>`).join("")}</p></div></div>`; };

/* The road from the first beta day to the target date. */
const TARGET = new Date(2027, 2, 1);
const road = () => { const pos = (d) => ((d - BETA_START) / (TARGET - BETA_START)) * 100, met = gate().filter((g) => g.ok).length, stops = [["Beta opens", BETA_START], ...deploys.slice(0, 3).reverse().map((d) => [d[0], daysAgo(d[1])]), ["Version 1", TARGET]]; return `<div class="road" style="--p:${pos(NOW)}%"><div class="track"><i></i></div>${stops.map(([t, d], i) => `<span class="stop ${d <= NOW ? "done" : ""} ${i % 2 ? "alt" : ""}" style="left:${pos(d)}%;--i:${i}"><b>${t}</b><small>${day(d)}</small></span>`).join("")}<span class="now" style="left:${pos(NOW)}%"><svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true"><path d="M7 2h14l5 5v14l-5 5H7l-5-5V7l5-5z" fill="var(--accent)"/><path d="M10 14l3 3 6-7" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span></div><p class="hint">${Math.ceil((TARGET - NOW) / DAY)} days to the sample target date, with ${8 - met} of 8 requirements left.</p>`; };

/* Motion helpers */
const seen = typeof IntersectionObserver === "function" ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { seen.unobserve(e.target); play(e.target); } })) : null;
function play(el) {
  if (calm()) return;
  el.classList.add("play"); setTimeout(() => el.classList.remove("play"), 2600);
  el.querySelectorAll(".figs dd, .gring strong, .funnel strong, .stages strong, .ring b").forEach(count);
}
function animate() { if (seen) { seen.disconnect(); document.querySelectorAll("main .sec, main .figs, main .gate, main .head, main .moves").forEach((e) => seen.observe(e)); } }
function count(el) {
  const full = el.textContent, m = full.match(/^([\d,]+(?:\.\d+)?)(%?)$/); if (!m) return;
  const to = +m[1].replace(/,/g, ""), dp = (m[1].split(".")[1] || "").length, t0 = performance.now();
  const tick = (t) => { const k = Math.min(1, (t - t0) / 850), v = to * (1 - (1 - k) ** 3); el.textContent = k < 1 ? v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }) + m[2] : full; if (k < 1) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}
/* The vault opens when version 1 is released. */
function vaultOpen() {
  if (calm()) return;
  const v = document.createElement("div"); v.className = "vault"; v.setAttribute("aria-hidden", "true");
  v.innerHTML = `<i></i><i></i><svg viewBox="0 0 200 200"><circle cx="100" cy="100" r="92" fill="#2f2721" stroke="#c9a25e" stroke-width="5"/>${Array.from({ length: 12 }, (_, k) => `<circle cx="${100 + 76 * Math.cos((k * Math.PI) / 6)}" cy="${100 + 76 * Math.sin((k * Math.PI) / 6)}" r="5" fill="#c9a25e"/>`).join("")}<g class="wheel" stroke="#ecc983" stroke-width="9" stroke-linecap="round" fill="none"><circle cx="100" cy="100" r="34"/>${[0, 72, 144, 216, 288].map((a) => `<path d="M100 66V42" transform="rotate(${a} 100 100)"/>`).join("")}</g><circle cx="100" cy="100" r="11" fill="#e0785e"/></svg>`;
  document.body.append(v); setTimeout(() => v.remove(), 3000);
}
