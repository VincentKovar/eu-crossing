import { TRACKS, PATHWAYS, FLAGS, PRESETS, COUNTRIES, RESOURCES, PORTALS, INTEGRATIONS, VAULT_FIELDS, DATA_REVIEWED, CHECKS } from './data.js';
import { buildPlan, toICS, toHandoff, addDays, iso, daysBetween, parseDate } from './engine.js';
import { factsFor, routeKey } from './facts.js';
import { vault } from './vault.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const fmt = d => d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
const money = n => Math.round(n).toLocaleString('en-US');

// ── State: plan choices and progress are stored in plain localStorage; personal details only in the vault.
const SKEY = 'crossing.state.v1';
const fresh = () => ({ profile: { country: 'PT', pathway: 'retire', moveDate: iso(addDays(new Date(), 270)), apptDate: '', flags: ['partner'] },
  done: {}, notes: {}, options: [], final: '', verified: {}, printVault: false, view: 'plan', layout: 'timeline', track: '', status: '', sel: '', setup: true });
let S = fresh();
try { Object.assign(S, JSON.parse(localStorage.getItem(SKEY)) || {}); } catch { /* start fresh */ }
const save = () => localStorage.setItem(SKEY, JSON.stringify(S));
const live = { api: null, verifying: '', verifyErr: '', rate: null, rateDate: '', fx: 'loading', hol: {}, holState: 'loading', holKey: '', q: '', vaultErr: '', palIdx: 0 };
let plan;

const FIELD = {};
for (const [group, fields] of Object.entries(VAULT_FIELDS))
  for (const [id, label] of Object.entries(fields)) FIELD[id] = { group, label: label.replace('*', ''), secret: label.endsWith('*'), date: /dob|Dob|Expiry|rabiesDate/.test(id) };

const LABEL = { now: 'Do now', later: 'Any time', wait: 'Too early', blocked: 'Waiting', late: 'Late', done: 'Done', expired: 'Expired' };
const STAGES = { prepare: 'Prepare and apply', depart: 'Wind down and travel', settle: 'Arrive and settle' };
const STATUS_FILTERS = { now: ['Do now', ['now', 'late', 'expired']], wait: ['Too early', ['wait']], blocked: ['Waiting', ['blocked']], later: ['Any time', ['later']], done: ['Done', ['done']] };
const VIEWS = { plan: 'Plan', decide: 'Compare & verify', vault: 'Vault', sources: 'Sources', connect: 'Connect', pro: 'Pro help' };
const MAX_OPTIONS = 3, STALE_DAYS = 30;
const ovFor = p => S.verified[routeKey(p)]?.accepted || null;
const planFor = p => buildPlan(p, S.done, vault.data(), new Date(), ovFor(p));

function resource(id, pl = plan) {
  if (id !== 'portal') return RESOURCES[id];
  const p = PORTALS[pl.p.country];
  return { t: p.t, url: p.url, kind: 'official', tr: 'gov', what: `The authoritative source for ${pl.c.name}: ${p.b}.`,
    why: 'Its requirement list overrides anything written in this app, on a forum or by a relocation agency.',
    how: 'Find the page for your permit type (and your consulate, where relevant), download the checklist and work through it line by line.' };
}
const usd = eur => live.rate ? ` ≈ $${money(eur * live.rate)}` : '';

// ───────────────────────── Rendering
function render() {
  plan = planFor(S.profile);
  document.body.classList.toggle('printing', S.view === 'print');
  $('#top').innerHTML = `
    <div class="brand">Crossing <span>US → EU</span></div>
    <nav>${Object.entries(VIEWS).map(([k, n]) => `<button data-act="view" data-v="${k}" ${S.view === k ? 'aria-current="page"' : ''}>${n}</button>`).join('')}</nav>
    <button class="find" data-act="palette">Jump to anything <kbd>⌘K</kbd></button>
    <button class="lock ${vault.unlocked() ? 'open' : ''}" data-act="${vault.unlocked() ? 'lock' : 'view'}" data-v="vault">${vault.unlocked() ? 'Vault open · lock' : 'Vault locked'}</button>`;
  $('#main').innerHTML = ({ plan: viewPlan, decide: viewDecide, print: viewPrint, vault: viewVault, sources: viewSources, connect: viewConnect, pro: viewPro })[S.view]() +
    `<footer class="noprint">Planning aid, not legal, tax or veterinary advice. Durations and thresholds are typical values reviewed ${DATA_REVIEWED}; consulates differ and rules change, so confirm each step against the official source linked inside it. Your plan and vault are stored only in this browser.</footer>`;
  renderDrawer();
  loadHolidays();
}

function setup() {
  const p = S.profile, c = plan.c, v = plan.v;
  const flagNames = p.flags.map(f => Object.values(FLAGS).find(g => g[f])?.[f]).filter(Boolean);
  const chip = (act, key, label, on, cls = '') => `<button class="chip ${cls}" data-act="${act}" data-k="${key}" aria-pressed="${on}">${label}</button>`;
  const sum = `<div class="setup-sum"><b>${c.flag} ${c.name}</b><span>${PATHWAYS[p.pathway]}</span>
    <span class="grow">Move ${fmt(plan.anchors.move)} · ${plan.ancestry ? 'File' : 'Apply'} ${fmt(plan.anchors.appt)}${p.apptDate ? '' : ' (estimated)'}${flagNames.length ? ' · ' + flagNames.join(', ') : ''}</span>
    <button class="btn" data-act="setup">${S.setup ? 'Hide options' : 'Change options'}</button></div>`;
  if (!S.setup) return `<section class="setup">${sum}</section>`;
  return `<section class="setup">${sum}<div class="setup-body">
    <span class="lbl">Quick start</span><div class="chips">${PRESETS.map((x, i) => `<button class="chip preset" data-act="preset" data-k="${i}">${x.n}</button>`).join('')}</div>
    <span class="lbl">Destination</span><div class="chips">${Object.entries(COUNTRIES).map(([k, x]) => chip('country', k, `${x.flag} ${x.name}`, p.country === k)).join('')}</div>
    <span class="lbl">Pathway</span><div class="chips">${Object.entries(PATHWAYS).map(([k, n]) => chip('pathway', k, n, p.pathway === k)).join('')}</div>
    <span class="lbl">Situation</span><div class="chips">${Object.entries(FLAGS).map(([g, fs]) => `<em>${g}</em>` + Object.entries(fs).map(([k, n]) => chip('flag', k, n, p.flags.includes(k))).join('')).join('')}</div>
    <span class="lbl">Dates</span><div class="chips">
      <label>Move <input type="date" data-date="moveDate" value="${p.moveDate}"></label>
      <label>${plan.inCountry ? 'Permit appointment' : 'Application date'} <input type="date" data-date="apptDate" value="${p.apptDate}"></label>
      ${p.apptDate ? `<button class="chip" data-act="clearappt">Use estimate</button>` : `<small>estimated ${fmt(plan.autoAppt)} — enter the real date once booked</small>`}</div>
    <div class="route"><span class="lbl">Your route</span><br><b>${esc(v.n)}</b> · typical decision ${plan.proc >= 120 ? `${Math.round(plan.proc / 30)} months` : `${plan.proc} days`}
      · ${plan.inCountry ? 'filed after arrival' : plan.ancestry ? 'filed from the US' : 'filed at the consulate for your US state'}
      ${v.inc ? `· income about €${money(v.inc)}/month${usd(v.inc)}` : ''}${v.note ? `<br><small>${esc(v.note)}</small>` : ''}
      <br>${verifyBadge(p)} <button class="chip" data-act="saveopt">Save as option for comparison</button></div>
  </div></section>`;
}

function visible() {
  const st = S.status && STATUS_FILTERS[S.status][1];
  return plan.tasks.filter(t => (!S.track || t.tr === S.track) && (!st || st.includes(t.status)));
}
function when(t) {
  if (t.status === 'done' || t.status === 'expired') return `Done${t.doneDate ? ' ' + fmt(t.doneDate) : ''}${t.expires ? `<small>valid until ${fmt(t.expires)}</small>` : ''}`;
  if (t.status === 'wait') return `Opens ${fmt(t.opens)}<small>start by ${fmt(t.startBy)}</small>`;
  return `Start by ${fmt(t.startBy)}<small>finish by ${fmt(t.finishBy)}</small>`;
}
function bar(t, t0, span) {
  const pc = d => Math.max(0, Math.min(100, (d - t0) / span * 100));
  const a = pc(t.startBy), b = pc(t.finishBy);
  return `<div class="bar" aria-hidden="true">${t.opens ? `<i class="win" style="left:${pc(t.opens)}%;width:${Math.max(a - pc(t.opens), 0)}%"></i>` : ''}
    <i style="left:${a}%;width:${Math.max(b - a, 1.2)}%;background:var(--t-${t.tr})"></i><i class="today" style="left:${pc(plan.today)}%"></i></div>`;
}
const meta = t => `<span class="pill p-${t.status}">${LABEL[t.status]}</span><span class="tr"><i class="dot" style="background:var(--t-${t.tr})"></i>${TRACKS[t.tr]}</span>
  ${t.pro && t.pro.level === 'needed' ? '<span class="probadge">Professional needed</span>' : ''}${live.hol[iso(t.finishBy)] && t.status !== 'done' ? `<span title="Offices closed">Deadline on ${esc(live.hol[iso(t.finishBy)])}</span>` : ''}`;

function viewPlan() {
  const all = plan.tasks, list = visible();
  const n = s => all.filter(t => s.includes(t.status)).length;
  const t0 = Math.min(plan.today, all[0].startBy) - 7 * 864e5, span = Math.max(...all.map(t => +t.finishBy)) + 7 * 864e5 - t0;
  const next = all.find(t => ['now', 'late', 'later'].includes(t.status));
  const rail = `<aside class="rail">
    <div><span class="lbl">Tracks</span><ul>
      <li><button data-act="track" data-k="" aria-pressed="${!S.track}">Everything<span>${n(['done'])}/${all.length}</span></button></li>
      ${Object.entries(TRACKS).map(([k, name]) => { const ts = all.filter(t => t.tr === k); return ts.length ? `<li><button data-act="track" data-k="${k}" aria-pressed="${S.track === k}"><i class="dot" style="background:var(--t-${k})"></i>${name}<span>${ts.filter(t => t.status === 'done').length}/${ts.length}</span></button></li>` : ''; }).join('')}
    </ul></div>
    <div><span class="lbl">Show</span><ul>
      <li><button data-act="status" data-k="" aria-pressed="${!S.status}">All steps</button></li>
      ${Object.entries(STATUS_FILTERS).map(([k, [name, sts]]) => `<li><button data-act="status" data-k="${k}" aria-pressed="${S.status === k}">${name}<span>${n(sts)}</span></button></li>`).join('')}
    </ul></div>
    <div><button class="btn" data-act="ics">Export calendar</button></div></aside>`;

  let body;
  if (!list.length) body = `<div class="card empty">No steps match these filters.</div>`;
  else if (S.layout === 'timeline') {
    body = Object.entries(STAGES).map(([k, name]) => {
      const ts = list.filter(t => t.stage === k);
      return ts.length ? `<div class="stage"><h3>${name}</h3><small>${ts.filter(t => t.status === 'done').length} of ${ts.length} done</small></div>
        <ul class="rows">${ts.map(t => `<li class="row s-${t.status} ${S.sel === t.id ? 'sel' : ''}" data-act="open" data-id="${t.id}">
          <button class="chk" data-act="done" data-id="${t.id}" aria-pressed="${t.status === 'done' || t.status === 'expired'}" aria-label="Mark done: ${esc(t.title)}">✓</button>
          <div><div class="rt">${esc(t.title)}</div><div class="rmeta">${meta(t)}</div></div>
          <div class="rwhen">${when(t)}</div>${bar(t, t0, span)}</li>`).join('')}</ul>` : '';
    }).join('') + `<div class="legend"><span><i style="background:var(--t-gov)"></i>working time</span><span><i style="background:repeating-linear-gradient(135deg,var(--gold) 0 3px,transparent 3px 6px)"></i>safe window for results that expire</span><span><i style="width:2px;height:12px;background:var(--ink)"></i>today</span></div>`;
  } else {
    body = `<div class="cols">${Object.entries(TRACKS).map(([k, name]) => {
      const ts = list.filter(t => t.tr === k);
      return ts.length ? `<div class="card col"><h3><i class="dot" style="background:var(--t-${k})"></i>${name}</h3>${ts.map(t => `<button class="mini s-${t.status}" data-act="open" data-id="${t.id}"><div>${esc(t.title)}</div><span class="pill p-${t.status}">${LABEL[t.status]}</span> <small>${t.status === 'wait' ? 'opens ' + fmt(t.opens) : t.status === 'done' ? '' : 'by ' + fmt(t.startBy)}</small></button>`).join('')}</div>` : '';
    }).join('')}</div>`;
  }
  return setup() +
    (plan.alerts.length ? `<div class="alerts">${plan.alerts.map(a => `<button class="alert ${a.sev}" ${a.id ? `data-act="open" data-id="${a.id}"` : ''}><b>${a.sev === 'bad' ? 'Act now' : 'Check'}</b><span>${esc(a.text)}</span></button>`).join('')}</div>` : '') +
    `<div class="plan">${rail}<section>
      <div class="planhead"><div class="stats"><span><b>${n(['now'])}</b> to do now</span><span><b>${n(['wait'])}</b> too early</span><span><b>${n(['late', 'expired'])}</b> late</span><span><b>${n(['done'])}</b>/${all.length} done</span>
        ${next ? `<span>Next: <b>${esc(next.title)}</b></span>` : ''}</div>
        <div class="seg"><button data-act="layout" data-k="timeline" aria-pressed="${S.layout === 'timeline'}">Timeline</button><button data-act="layout" data-k="tracks" aria-pressed="${S.layout === 'tracks'}">By track</button></div></div>
      ${body}</section></div>`;
}

function srcCard(id) {
  const r = resource(id);
  return `<div class="src"><a href="${r.url}" target="_blank" rel="noopener noreferrer">${esc(r.t)}</a><span class="kind ${r.kind}">${r.kind}</span>
    <dl><dt>What</dt><dd>${esc(r.what)}</dd><dt>Why</dt><dd>${esc(r.why)}</dd><dt>How</dt><dd>${esc(r.how)}</dd></dl></div>`;
}
function proBox(t) {
  const p = t.pro, cost = p.cost[1] ? `$${money(p.cost[0])}–${money(p.cost[1])}${p.unit ? ' ' + p.unit : ''}` : 'no extra cost';
  return `<div class="probox ${p.level}"><b>${p.level === 'needed' ? 'Professional help needed' : 'Professional help is optional here'}: ${esc(p.who)}</b>
    <p>${esc(p.why)} Typical cost: ${cost}.</p><p><b>Keep the bill down:</b> ${esc(p.save)}</p></div>`;
}

function renderDrawer() {
  const el = $('#drawer'), t = S.view === 'plan' && plan.byId[S.sel];
  el.classList.toggle('on', !!t);
  if (!t) { el.innerHTML = ''; return; }
  const feed = t.feeds === 'move' ? 'arrival day' : 'your application date';
  const names = ids => ids.map(id => `<button data-act="open" data-id="${id}">${plan.byId[id].status === 'done' ? '✓ ' : ''}${esc(plan.byId[id].title)}</button>`).join('');
  const line = {
    now: () => t.opens ? `The window is open: start between ${fmt(t.opens)} and ${fmt(t.startBy)}.` : `Start by ${fmt(t.startBy)} so it is finished by ${fmt(t.finishBy)}.`,
    later: () => `No rush. The result does not expire, so this can be done any time before ${fmt(t.startBy)}.`,
    wait: () => `Too early. The result is valid for ${t.validity} days and must still be valid on ${feed} (${t.feedsDate && fmt(t.feedsDate)}). Start on or after ${fmt(t.opens)}, and no later than ${fmt(t.startBy)}.`,
    blocked: () => `Waiting on ${t.waitingOn.length} earlier step${t.waitingOn.length > 1 ? 's' : ''}. Safe to start until ${fmt(t.startBy)}.`,
    late: () => `The safe start date was ${fmt(t.startBy)}. Start today and ask about expedited handling, or move the date this feeds.`,
    done: () => t.expires ? `Done. Valid until ${fmt(t.expires)}, which covers ${feed}.` : 'Done.',
    expired: () => `Issued ${t.doneDate && fmt(t.doneDate)}, so it lapses ${t.expires && fmt(t.expires)} — before ${feed} on ${t.feedsDate && fmt(t.feedsDate)}. It needs to be redone inside the window.`,
  }[t.status]();
  const d = S.done[t.id];
  const hol = live.hol[iso(t.finishBy)], wk = [0, 6].includes(t.finishBy.getDay());

  let vaultHtml = '';
  if (t.vault.length) {
    const inner = !vault.supported ? `<small>This browser cannot encrypt locally, so the vault is unavailable.</small>`
      : !vault.unlocked() ? `<button class="btn" data-act="view" data-v="vault">${vault.exists() ? 'Unlock' : 'Create'} the vault to fill ${t.vault.length} details once and reuse them</button>`
      : t.vault.map(id => { const f = FIELD[id], val = vault.data()[id] || ''; return `<div class="vrow"><label for="v-${id}">${f.label}</label>
          <input id="v-${id}" data-vf="${id}" type="${f.date ? 'date' : f.secret ? 'password' : 'text'}" value="${esc(val)}" autocomplete="off">
          <button class="btn" data-act="copy" data-vf-copy="${id}">Copy</button></div>`; }).join('');
    vaultHtml = `<div class="sect"><span class="lbl">Your details for this step</span>${inner}</div>`;
  }
  el.innerHTML = `
    <div class="dhead"><h2>${esc(t.title)}</h2><button class="x" data-act="close" aria-label="Close">×</button></div>
    <div class="rmeta">${meta(t)}</div>
    <div class="statusline ${t.status}">${line}</div>
    <div class="dates">${t.opens ? `<div><span class="lbl">Not before</span><b>${fmt(t.opens)}</b></div>` : ''}
      <div><span class="lbl">Start by</span><b>${fmt(t.startBy)}</b></div><div><span class="lbl">Finish by</span><b>${fmt(t.finishBy)}</b></div>
      ${t.lead ? `<div><span class="lbl">Allow</span><b>${t.lead} days</b></div>` : ''}</div>
    ${hol || wk ? `<p class="muted">The finish-by date falls on ${hol ? esc(hol) + ', a public holiday' : 'a weekend'} in ${plan.c.name} — aim for the working day before.</p>` : ''}
    <div class="doneform"><button class="btn ${d?.done ? '' : 'pri'}" data-act="done" data-id="${t.id}">${d?.done ? 'Mark not done' : 'Mark done'}</button>
      ${d?.done ? `<label>${t.validity ? 'Issue date' : 'Completed'} <input type="date" data-donedate="${t.id}" value="${d.date || ''}"></label>` : t.validity ? '<small>You will be asked for the issue date so expiry can be checked.</small>' : ''}</div>
    <div class="sect" style="margin-top:12px"><span class="lbl">What and why</span><p>${esc(t.why)}</p>${t.timing ? `<span class="lbl">Why this timing</span><p>${esc(t.timing)}</p>` : ''}
      ${t.fx ? `<div class="fx"><label>€ <input type="number" data-eur value="${plan.v.inc || 1000}" min="0"></label><span id="fxout"></span></div>` : ''}</div>
    ${t.pro && t.pro.level !== 'skip' ? `<div class="sect">${proBox(t)}</div>` : ''}
    ${t.after.length ? `<div class="sect"><span class="lbl">Needs first</span><div class="links">${names(t.after)}</div></div>` : ''}
    ${t.unlocks.length ? `<div class="sect"><span class="lbl">Unlocks</span><div class="links">${names(t.unlocks)}</div></div>` : ''}
    ${vaultHtml}
    ${t.res.length ? `<div class="sect"><span class="lbl">Trusted sources</span>${t.res.map(srcCard).join('')}</div>` : ''}
    <div class="sect"><label class="lbl" for="note">Your notes</label><textarea id="note" data-note="${t.id}" placeholder="Reference numbers belong in the vault; use this for reminders.">${esc(S.notes[t.id])}</textarea></div>`;
  fxOut();
}
function fxOut() {
  const i = $('[data-eur]'), o = $('#fxout');
  if (i && o) o.textContent = live.rate ? `≈ $${money(i.value * live.rate)} at the ECB rate of ${live.rate.toFixed(4)} (${live.rateDate})` : live.fx === 'error' ? 'Exchange rate unavailable offline.' : 'Loading rate…';
}

function viewVault() {
  const head = `<div class="viewhead"><div><h2>Vault</h2><p>Details that appear on many forms, entered once. Encrypted in this browser with AES-256 using a key derived from your passphrase; nothing is uploaded, and the vault locks after 15 minutes idle or on reload.</p></div>`;
  if (!vault.supported) return head + `</div><div class="card">This browser does not offer local encryption here. Open the app over http://localhost or https.</div>`;
  if (!vault.unlocked()) {
    const isNew = !vault.exists();
    return head + `</div><div class="card gate"><h3>${isNew ? 'Create your vault' : 'Unlock your vault'}</h3>
      <p class="muted">${isNew ? 'Choose a passphrase of at least 10 characters. It cannot be recovered — if you forget it the vault contents are lost, so keep an encrypted backup and the passphrase in a password manager.' : 'Enter your passphrase.'}</p>
      <form id="vaultForm"><input type="password" name="pass" placeholder="Passphrase" autocomplete="${isNew ? 'new-password' : 'current-password'}" required minlength="${isNew ? 10 : 1}">
        ${isNew ? '<input type="password" name="pass2" placeholder="Repeat passphrase" autocomplete="new-password" required>' : ''}
        <button class="btn pri">${isNew ? 'Create vault' : 'Unlock'}</button>${live.vaultErr ? `<span class="err">${esc(live.vaultErr)}</span>` : ''}</form>
      <div class="chips" style="margin-top:12px"><label class="btn">Restore backup<input type="file" data-import accept="application/json" hidden></label>
        ${isNew ? '' : '<button class="btn" data-act="destroy">Delete vault</button>'}</div></div>`;
  }
  const data = vault.data(), uses = id => plan.tasks.filter(t => t.vault.includes(id)).length;
  return head + `<div class="chips"><button class="btn" data-act="export">Download encrypted backup</button><button class="btn" data-act="lock">Lock now</button></div></div>
    <div class="grid">${Object.entries(VAULT_FIELDS).map(([g, fs]) => `<div class="card vgroup"><h3>${g}</h3>${Object.keys(fs).map(id => { const f = FIELD[id], u = uses(id);
      return `<div class="vrow"><label for="v-${id}">${f.label} <span class="used">${u ? `· reused in ${u} step${u > 1 ? 's' : ''}` : '· not needed for this route'}</span></label>
        <input id="v-${id}" data-vf="${id}" type="${f.date ? 'date' : f.secret ? 'password' : 'text'}" value="${esc(data[id] || '')}" autocomplete="off">
        ${f.secret ? `<button class="btn" data-act="reveal" data-k="${id}">Show</button>` : `<button class="btn" data-act="copy" data-vf-copy="${id}">Copy</button>`}</div>`; }).join('')}</div>`).join('')}</div>`;
}

function viewSources() {
  const ids = ['portal', ...Object.keys(RESOURCES)], q = live.q.toLowerCase();
  const list = ids.filter(id => { const r = resource(id); return (!S.track || r.tr === S.track) && (!q || (r.t + r.what + r.why).toLowerCase().includes(q)); });
  return `<div class="viewhead"><div><h2>Trusted sources</h2><p>Government and EU bodies first, a few non-profit and industry references where no official source exists. Each says what it holds, why you would open it and how to use it. The same cards appear inside the steps that need them.</p></div>
      <input type="search" data-q placeholder="Filter sources" value="${esc(live.q)}"></div>
    <div class="chips" style="margin-bottom:12px"><button class="chip" data-act="track" data-k="" aria-pressed="${!S.track}">All</button>${Object.entries(TRACKS).map(([k, n]) => `<button class="chip" data-act="track" data-k="${k}" aria-pressed="${S.track === k}">${n}</button>`).join('')}</div>
    <div class="grid" id="srclist">${list.map(srcCard).join('') || '<div class="empty">Nothing matches.</div>'}</div>
    <h3 style="margin:22px 0 4px">What was checked, ${DATA_REVIEWED}</h3>
    <p class="muted" style="max-width:75ch">The figures behind the plan, and how firmly each was confirmed. “Official” means a government page stated it; “Secondary” means guides agree but the official page was not seen; “Open” could not be confirmed and should be checked first.</p>
    <table class="checks">${CHECKS.map(([area, claim, lvl]) => `<tr><td>${area}</td><td>${esc(claim)}</td><td><span class="kind ${lvl}">${lvl}</span></td></tr>`).join('')}</table>`;
}

function viewConnect() {
  const state = { fx: live.fx, hol: live.holState };
  const detail = { fx: live.rate ? `€1 = $${live.rate.toFixed(4)} · ${live.rateDate}` : '', hol: live.holState === 'ok' ? `${Object.keys(live.hol).length} holidays loaded for ${plan.c.name}` : '' };
  const card = i => { const st = i.status === 'live' ? (state[i.id] === 'ok' ? 'live' : state[i.id]) : i.status;
    const label = { live: 'Connected', loading: 'Connecting…', error: 'Unreachable — plan still works', export: i.kind === 'MCP' ? 'Via Claude connector' : 'Ready', suggested: 'Suggested — not wired' }[st];
    return `<div class="card int"><span class="st ${st}">${label}</span><h3>${esc(i.n)}</h3><p>${esc(i.what)}</p><p class="muted">${esc(i.use)}</p>${detail[i.id] ? `<small>${esc(detail[i.id])}</small>` : ''}
      ${i.id === 'ics' ? '<div><button class="btn" data-act="ics">Download .ics</button></div>' : ''}${i.id === 'mcp-cal' ? '<div><button class="btn pri" data-act="handoff">Copy handoff for Claude</button></div>' : ''}</div>`; };
  const sec = (title, f) => `<h3 style="margin:18px 0 10px">${title}</h3><div class="grid">${INTEGRATIONS.filter(f).map(card).join('')}</div>`;
  return `<div class="viewhead"><div><h2>Connect</h2><p>Live data feeds run directly in this page and send nothing about you. Connectors work through Claude: the handoff contains step names and dates only — never anything from the vault.</p></div></div>
    ${sec('Live in this app', i => i.status === 'live' || i.id === 'ics')}${sec('Claude connectors (MCP)', i => i.kind === 'MCP')}${sec('Worth adding next', i => i.status === 'suggested')}`;
}

function viewPro() {
  const items = plan.tasks.filter(t => t.pro && t.pro.level !== 'skip');
  const need = items.filter(t => t.pro.level === 'needed'), opt = items.filter(t => t.pro.level === 'optional');
  const lo = need.reduce((s, t) => s + (t.pro.unit ? 0 : t.pro.cost[0]), 0), hi = need.reduce((s, t) => s + (t.pro.unit ? 0 : t.pro.cost[1]), 0);
  const card = t => `<div class="card"><div class="rmeta" style="margin-bottom:6px"><span class="tr"><i class="dot" style="background:var(--t-${t.tr})"></i>${TRACKS[t.tr]}</span><span>engage by ${fmt(t.startBy)}</span></div>
    ${proBox(t)}<div class="links" style="margin-top:8px"><button data-act="open" data-id="${t.id}">Open step: ${esc(t.title)}</button></div></div>`;
  return `<div class="viewhead"><div><h2>Professional help</h2><p>Most of this move is paperwork you can do yourself from official checklists. These are the points where a mistake is expensive or irreversible for your particular situation — and how to buy the least help that covers the risk.</p></div>
      <div><span class="lbl">Needed for your situation</span><div class="total">${need.length ? `$${money(lo)}–${money(hi)}` : 'None'}</div><small>${need.length} engagement${need.length === 1 ? '' : 's'}, rough US-dollar ranges</small></div></div>
    ${need.length ? `<h3 style="margin-bottom:10px">Needed</h3><div class="grid">${need.map(card).join('')}</div>` : ''}
    ${opt.length ? `<h3 style="margin:18px 0 10px">Optional — do it yourself unless the condition applies</h3><div class="grid">${opt.map(card).join('')}</div>` : ''}
    <h3 style="margin:18px 0 10px">Handle yourself</h3><div class="card"><p>${plan.tasks.length - items.length} of ${plan.tasks.length} steps need no paid help. Be wary of “relocation packages” that bundle them: document ordering, appointment booking, address registration and bank opening are all free or fixed-fee when done directly.</p></div>`;
}

// ───────────────────────── Options, verification, comparison
const routeName = p => `${COUNTRIES[p.country].flag} ${COUNTRIES[p.country].name} · ${PATHWAYS[p.pathway]}`;
function verState(p) {
  const r = S.verified[routeKey(p)];
  if (!r) return { k: 'none', r };
  return { k: daysBetween(new Date(r.at), new Date()) > STALE_DAYS ? 'stale' : 'ok', r };
}
const fmtUnit = (n, unit) => unit === 'EUR/month' ? `€${money(n)}/month` : `${n} days`;
function verifyBadge(p) {
  const { k, r } = verState(p);
  if (k === 'none') return `<span class="vbadge none">Figures not verified — planning defaults</span>`;
  const c = r.results.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {});
  return `<span class="vbadge ${k}">${k === 'stale' ? 'Verification over 30 days old' : 'Verified'} ${fmt(new Date(r.at))} · ${c.confirmed || 0} confirmed${c.appears ? `, ${c.appears} appear on page` : ''}${c.changed ? `, ${c.changed} changed` : ''}${(c.unconfirmed || 0) + (c.unreachable || 0) ? `, ${(c.unconfirmed || 0) + (c.unreachable || 0)} not confirmed` : ''}</span>`;
}

function optionSummary(o) {
  const pl = planFor(o.profile), t = pl.tasks;
  const need = t.filter(x => x.pro && x.pro.level === 'needed' && !x.pro.unit);
  return { pl, o, ver: verState(o.profile),
    inc: pl.v.inc || null, proc: pl.proc, steps: t.length, late: t.filter(x => x.status === 'late' || x.status === 'expired').length,
    now: t.filter(x => x.status === 'now').length, bad: pl.alerts.filter(a => a.sev === 'bad').length, warn: pl.alerts.filter(a => a.sev === 'warn').length,
    proLo: need.reduce((s, x) => s + x.pro.cost[0], 0), proHi: need.reduce((s, x) => s + x.pro.cost[1], 0), proN: need.length,
    first: t.filter(x => x.status !== 'done')[0], regDays: pl.c.reg.d };
}

function verifyReport(p) {
  const key = routeKey(p), r = S.verified[key];
  if (!r) return '';
  const label = { confirmed: 'Confirmed', appears: 'Figure appears on page', changed: 'Changed', unconfirmed: 'Not stated', unreachable: 'Page unreadable' };
  return `<table class="checks vtable"><tr><th>Figure</th><th>App uses</th><th>Official page</th><th>Result</th></tr>${r.results.map(x => {
    const acc = r.accepted?.[x.key] != null;
    const action = x.status === 'changed' && x.found ? (acc ? `<button class="chip" data-act="unaccept" data-k="${key}" data-f="${x.key}">Use app value again</button>` : `<button class="chip" data-act="accept" data-k="${key}" data-f="${x.key}">Use ${fmtUnit(x.found, x.unit)}</button>`) : '';
    return `<tr><td>${esc(x.label)}</td><td>${fmtUnit(x.value, x.unit)}${acc ? `<br><b>now ${fmtUnit(r.accepted[x.key], x.unit)}</b>` : ''}</td>
      <td>${x.quote ? `“${esc(x.quote)}”<br>` : ''}<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(new URL(x.url).hostname)}</a>${x.status === 'unreachable' ? `<br><small>${esc(x.checked.map(c => c.error).filter(Boolean).join('; '))}</small>` : ''}</td>
      <td><span class="vres ${x.status}">${label[x.status]}${x.found ? ': ' + fmtUnit(x.found, x.unit) : ''}</span>${action}</td></tr>`;
  }).join('')}</table><p class="muted">Checked ${new Date(r.at).toLocaleString('en-US')} by ${r.method === 'text-match' ? 'matching the figure in the page text (no reading of context)' : 'Claude reading each official page'}. “Not stated” and “unreadable” do not mean wrong — confirm those with the office or a professional.</p>`;
}

function viewDecide() {
  const opts = S.options, sums = opts.map(optionSummary);
  const api = live.api, price = api?.price ?? 9;
  const steps = `<ol class="flow"><li class="${opts.length ? 'did' : ''}">Save up to ${MAX_OPTIONS} options from the planner</li><li class="${sums.some(s => s.ver.k === 'ok') ? 'did' : ''}">Verify each against official pages</li><li class="${opts.length > 1 ? 'did' : ''}">Compare side by side</li><li class="${S.final ? 'did' : ''}">Choose a final plan</li><li>Print the workbook</li></ol>`;
  const head = `<div class="viewhead"><div><h2>Compare and verify</h2><p>When the plan is close to final, check its figures against the official pages as they read today, compare up to ${MAX_OPTIONS} options, then pick one and print it.</p>${steps}</div>
    <div><button class="btn pri" data-act="saveopt" ${opts.length >= MAX_OPTIONS && !opts.some(o => routeKey(o.profile) === routeKey(S.profile)) ? 'disabled' : ''}>Save current plan as option</button><br><small>${routeName(S.profile)}</small></div></div>`;
  const apiNote = api === false ? `<div class="alert warn"><b>Check</b><span>Verification needs the Crossing server. Stop the static server and run <code>npm start</code> in the project folder.</span></div>` : '';
  if (!opts.length) return head + apiNote + `<div class="card empty">No options saved yet. Set up a plan, then use “Save current plan as option”.</div>`;

  const card = s => { const o = s.o, key = routeKey(o.profile), busy = live.verifying === key;
    return `<div class="card opt ${S.final === o.id ? 'final' : ''}"><div class="opthead"><h3>${esc(routeName(o.profile))}</h3>${S.final === o.id ? '<span class="vbadge ok">Final plan</span>' : ''}</div>
      <p class="muted">${esc(s.pl.v.n)} · move ${fmt(s.pl.anchors.move)} · ${s.pl.ancestry ? 'file' : 'apply'} ${fmt(s.pl.anchors.appt)}</p>
      <p>${verifyBadge(o.profile)}</p>
      <div class="chips">
        <button class="btn ${s.ver.k === 'ok' ? '' : 'pri'}" data-act="verify" data-id="${o.id}" ${busy || api === false ? 'disabled' : ''}>${busy ? 'Checking official pages…' : s.ver.k === 'none' ? `Update and verify — $${price}` : `Re-verify — $${price}`}</button>
        <button class="btn" data-act="loadopt" data-id="${o.id}">Open in planner</button>
        <button class="btn" data-act="final" data-id="${o.id}" ${s.ver.k === 'none' ? 'disabled title="Verify first"' : ''}>${S.final === o.id ? 'Final ✓' : 'Choose as final'}</button>
        <button class="btn" data-act="delopt" data-id="${o.id}">Remove</button></div>
      ${busy ? '' : live.verifyErr && live.verifyErr.startsWith(key) ? `<p class="err">${esc(live.verifyErr.slice(key.length + 1))}</p>` : ''}
      ${S.verified[key] ? `<details><summary>Verification report</summary>${verifyReport(o.profile)}</details>` : ''}</div>`; };

  // Comparison: one column per option. Best value per numeric row is marked.
  const best = (vals, low = true) => { const ok = vals.filter(v => v != null); if (ok.length < 2) return -1; const b = low ? Math.min(...ok) : Math.max(...ok); return vals.filter(v => v === b).length === ok.length ? -1 : vals.indexOf(b); };
  const row = (label, cells, bi = -1) => `<tr><th>${label}</th>${cells.map((c, i) => `<td class="${i === bi ? 'best' : ''}">${c}</td>`).join('')}</tr>`;
  const unver = s => s.ver.k === 'none' ? ' <small class="muted">(unverified)</small>' : '';
  const cmp = sums.length > 1 ? `<h3 style="margin:22px 0 8px">Side by side</h3><div class="cmpwrap"><table class="cmp">
    <tr><th></th>${sums.map(s => `<th>${esc(routeName(s.o.profile))}</th>`).join('')}</tr>
    ${row('Route', sums.map(s => esc(s.pl.v.n)))}
    ${row('Figures', sums.map(s => verifyBadge(s.o.profile)))}
    ${row('Move date', sums.map(s => fmt(s.pl.anchors.move)))}
    ${row(sums.some(s => s.pl.ancestry) ? 'Apply / file' : 'Apply', sums.map(s => fmt(s.pl.anchors.appt) + (s.o.profile.apptDate ? '' : ' <small class="muted">est.</small>')))}
    ${row('Decision expected', sums.map(s => fmt(s.pl.anchors.decision)))}
    ${row('Income needed', sums.map(s => s.inc ? `€${money(s.inc)}/month${usd(s.inc)}${unver(s)}` : '—'), best(sums.map(s => s.inc)))}
    ${row('Typical processing', sums.map(s => `${s.proc} days${unver(s)}`), best(sums.map(s => s.proc)))}
    ${row('Deadline after arrival', sums.map(s => s.pl.ancestry ? '—' : `${s.regDays} days`), best(sums.map(s => s.pl.ancestry ? null : s.regDays), false))}
    ${row('Steps', sums.map(s => `${s.steps} (${s.now} to do now)`), best(sums.map(s => s.steps)))}
    ${row('Already late', sums.map(s => s.late ? `<b class="bad">${s.late}</b>` : '0'), best(sums.map(s => s.late)))}
    ${row('Alerts', sums.map(s => `${s.bad} act now · ${s.warn} check`), best(sums.map(s => s.bad * 10 + s.warn)))}
    ${row('Paid help needed', sums.map(s => s.proN ? `$${money(s.proLo)}–${money(s.proHi)} (${s.proN})` : 'None'), best(sums.map(s => s.proHi)))}
    ${row('First step', sums.map(s => s.first ? `${esc(s.first.title)}<br><small>start by ${fmt(s.first.startBy)}</small>` : '—'))}
    ${row('Route warning', sums.map(s => s.pl.v.warn ? `<small>${esc(s.pl.v.warn)}</small>` : 'None'))}
  </table></div><p class="muted">Highlighted cells are the lowest-effort value in that row. Figures for unverified options are planning defaults.</p>` : `<p class="muted" style="margin-top:14px">Save a second option to compare side by side.</p>`;

  const fin = opts.find(o => o.id === S.final);
  const printBox = `<div class="card printcta"><h3>Printed workbook</h3><p class="muted">For the final plan: key dates, a month-by-month calendar, a numbered checklist with write-in issue and expiry dates, a sheet per step, a documents worksheet, professional help, sources with full addresses and the verification record.</p>
    ${fin ? `<button class="btn pri" data-act="view" data-v="print">Open printable workbook — ${esc(routeName(fin.profile))}</button>` : '<small>Verify an option and choose it as final to enable this.</small>'}</div>`;
  return head + apiNote + `<div class="grid">${sums.map(card).join('')}</div>` + cmp + printBox;
}

async function runVerify(o) {
  const key = routeKey(o.profile), price = live.api?.price ?? 9;
  if (!confirm(`Update and verify ${routeName(o.profile)} for $${price}?\n\nPAYMENT PLACEHOLDER — no charge is made in this version.`)) return;
  live.verifying = key; live.verifyErr = ''; render();
  try {
    const post = async (u, b) => { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j; };
    const { country, pathway } = o.profile;
    const { token } = await post('/api/checkout', { country, pathway });
    const res = await post('/api/verify', { country, pathway, token });
    const prev = S.verified[key]?.accepted || {};
    // Keep earlier accepted values only where the new check still reports the same change.
    const accepted = Object.fromEntries(Object.entries(prev).filter(([k, v]) => res.results.some(x => x.key === k && x.status === 'changed' && x.found === v)));
    S.verified[key] = { ...res, accepted };
    save(); toast('Verification finished');
  } catch (e) { live.verifyErr = `${key}:Verification failed — ${e.message}. Nothing was charged.`; }
  live.verifying = ''; render();
}

// ───────────────────────── Printable workbook
function viewPrint() {
  const o = S.options.find(x => x.id === S.final);
  if (!o) return `<div class="card">Choose a verified final plan under Compare & verify first. <button class="btn" data-act="view" data-v="decide">Go there</button></div>`;
  const pl = planFor(o.profile), ts = pl.tasks, num = Object.fromEntries(ts.map((t, i) => [t.id, i + 1]));
  const ver = S.verified[routeKey(o.profile)], vd = vault.unlocked() ? vault.data() : null, showV = S.printVault && vd;
  const nums = ids => ids.map(id => `#${num[id]}`).join(', ');
  const box = t => t.status === 'done' ? '☑' : '☐';
  const blank = (w = 14) => `<span class="blank" style="min-width:${w}em"></span>`;
  const vval = id => FIELD[id].secret ? '<i>kept in your vault</i>' : showV && vd[id] ? esc(vd[id]) : blank();
  const resIds = [...new Set(ts.flatMap(t => t.res))], letter = Object.fromEntries(resIds.map((id, i) => [id, i < 26 ? String.fromCharCode(65 + i) : `A${String.fromCharCode(65 + i - 26)}`]));

  // Month-by-month calendar of every dated event.
  const ev = [];
  for (const t of ts) if (t.status !== 'done') {
    if (t.opens) ev.push([t.opens, `Window opens — ${t.title}`, t.id]);
    ev.push([t.startBy, `Start by — ${t.title}`, t.id]);
    if (+t.finishBy !== +t.startBy) ev.push([t.finishBy, `Finish by — ${t.title}`, t.id]);
  }
  ev.push([pl.anchors.appt, pl.ancestry ? 'Filing date' : 'Application date', null], [pl.anchors.move, 'Move day', null]);
  if (!pl.ancestry && !pl.inCountry) ev.push([pl.anchors.decision, 'Decision expected', null]);
  ev.sort((a, b) => a[0] - b[0]);
  const months = {};
  for (const e of ev) { const k = e[0].toLocaleDateString('en-US', { month: 'long', year: 'numeric' }); (months[k] ||= []).push(e); }

  const proItems = ts.filter(t => t.pro && t.pro.level !== 'skip');
  const usedFields = Object.keys(FIELD).filter(id => ts.some(t => t.vault.includes(id)));

  return `<div class="ptools noprint"><button class="btn" data-act="view" data-v="decide">← Back</button><button class="btn pri" data-act="doprint">Print</button>
      <label class="chip"><input type="checkbox" data-printvault ${S.printVault ? 'checked' : ''} ${vd ? '' : 'disabled'}> Fill in my vault details (never secret ones)${vd ? '' : ' — unlock the vault first'}</label>
      <small>Use your browser's print dialog; “Save as PDF” works too. Turn off headers and footers for a cleaner page.</small></div>
  <article class="sheet">
    <section class="cover"><p class="kicker">Relocation workbook</p><h1>${esc(routeName(o.profile))}</h1><p class="sub">${esc(pl.v.n)}</p>
      <table class="kv"><tr><th>Move date</th><td>${fmt(pl.anchors.move)}</td></tr><tr><th>${pl.ancestry ? 'Filing date' : 'Application date'}</th><td>${fmt(pl.anchors.appt)}${o.profile.apptDate ? '' : ' (estimate — write the booked date here: ' + blank(8) + ')'}</td></tr>
        ${pl.ancestry || pl.inCountry ? '' : `<tr><th>Decision expected</th><td>${fmt(pl.anchors.decision)}</td></tr>`}
        ${pl.v.inc ? `<tr><th>Income needed</th><td>€${money(pl.v.inc)} a month${usd(pl.v.inc)}</td></tr>` : ''}
        <tr><th>Figures</th><td>${ver ? `Verified against official pages ${fmt(new Date(ver.at))} (record on the last pages)` : 'Not verified — planning defaults'}</td></tr>
        <tr><th>Printed</th><td>${fmt(new Date())} · ${ts.filter(t => t.status === 'done').length} of ${ts.length} steps done</td></tr></table>
      <h3>How to use this workbook</h3>
      <ol><li>Work from the <b>checklist</b>. Tick each step when done and write the date.</li>
        <li>For a step whose result expires, write its <b>issue date</b>. It must still be valid on the date shown; if not, redo it inside the window.</li>
        <li><b>Never start before “Not before”</b> and <b>never start after “Start by”</b>. Step numbers (#) cross-reference everything.</li>
        <li>If your move or application date changes, every date here moves: update the plan and reprint.</li></ol>
      ${pl.alerts.length ? `<h3>Needs attention now</h3><ul>${pl.alerts.map(a => `<li><b>${a.sev === 'bad' ? 'Act now' : 'Check'}:</b> ${esc(a.text)}</li>`).join('')}</ul>` : ''}
    </section>

    <section><h2>Calendar</h2><p class="muted">Every dated action in order. Copy these into your own calendar or diary.</p>
      ${Object.entries(months).map(([m, es]) => `<div class="month"><h3>${m}</h3><table class="cal">${es.map(([d, txt, id]) => `<tr${id ? '' : ' class="anchor"'}><td class="d">${d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' })}</td><td>${esc(txt)}</td><td class="n">${id ? '#' + num[id] : ''}</td></tr>`).join('')}</table></div>`).join('')}</section>

    <section><h2>Checklist</h2>
      ${Object.entries(STAGES).map(([k, name]) => { const g = ts.filter(t => t.stage === k); return g.length ? `<h3>${name}</h3><table class="chk">
        <tr><th></th><th>#</th><th>Step</th><th>Not before</th><th>Start by</th><th>Finish by</th><th>Done on</th></tr>
        ${g.map(t => `<tr><td class="bx">${box(t)}</td><td>${num[t.id]}</td><td>${esc(t.title)}<br><small>${TRACKS[t.tr]}${t.after.length ? ' · needs ' + nums(t.after) : ''}${t.pro?.level === 'needed' ? ' · <b>professional needed</b>' : ''}</small></td>
          <td>${t.opens ? fmt(t.opens) : '—'}</td><td>${fmt(t.startBy)}</td><td>${fmt(t.finishBy)}</td><td>${t.doneDate ? fmt(t.doneDate) : blank(6)}</td></tr>`).join('')}</table>` : ''; }).join('')}</section>

    <section><h2>Step sheets</h2>
      ${ts.map(t => `<div class="step"><h3><span class="bx">${box(t)}</span> #${num[t.id]} ${esc(t.title)}</h3>
        <p class="meta">${TRACKS[t.tr]} · ${STAGES[t.stage]}${t.lead ? ` · allow ${t.lead} days` : ''}${t.after.length ? ` · needs ${nums(t.after)} first` : ''}${t.unlocks.length ? ` · unlocks ${nums(t.unlocks)}` : ''}</p>
        <p class="pdates">${t.opens ? `<b>Not before</b> ${fmt(t.opens)} · ` : ''}<b>Start by</b> ${fmt(t.startBy)} · <b>Finish by</b> ${fmt(t.finishBy)}</p>
        <p>${esc(t.why)}</p>${t.timing ? `<p><i>Timing:</i> ${esc(t.timing)}</p>` : ''}
        ${t.validity ? `<p class="fill">Issued on ${t.doneDate ? fmt(t.doneDate) : blank(8)} → valid ${t.validity} days, until ${t.expires ? fmt(t.expires) : blank(8)}. Must still be valid on ${fmt(t.feedsDate)}.</p>` : ''}
        ${t.pro && t.pro.level !== 'skip' ? `<p class="pro"><b>${t.pro.level === 'needed' ? 'Professional needed' : 'Professional optional'} — ${esc(t.pro.who)}</b> (${t.pro.cost[1] ? `$${money(t.pro.cost[0])}–${money(t.pro.cost[1])}${t.pro.unit ? ' ' + t.pro.unit : ''}` : 'no extra cost'}). ${esc(t.pro.why)} <i>Save:</i> ${esc(t.pro.save)}</p>` : ''}
        ${t.vault.length ? `<div class="fields">${t.vault.map(id => `<div><span>${FIELD[id].label}</span> ${vval(id)}</div>`).join('')}</div>` : ''}
        ${t.res.length ? `<p class="refs">Sources: ${t.res.map(id => `[${letter[id]}] ${esc(resource(id, pl).t)}`).join(' · ')}</p>` : ''}
        <p class="notes">Notes: ${S.notes[t.id] ? esc(S.notes[t.id]) : ''}</p></div>`).join('')}</section>

    <section><h2>Documents and details</h2><p class="muted">Details that recur across forms. Fill in once; copy from here.${showV ? '' : ' Secret values (passport and account numbers) are never printed.'}</p>
      <table class="docs">${usedFields.map(id => `<tr><th>${FIELD[id].label}</th><td>${vval(id)}</td><td class="n">used in ${nums(ts.filter(t => t.vault.includes(id)).map(t => t.id))}</td></tr>`).join('')}</table></section>

    ${proItems.length ? `<section><h2>Professional help</h2><table class="docs"><tr><th>Step</th><th>Who</th><th>Level</th><th>Typical cost</th><th>Engage by</th></tr>
      ${proItems.map(t => `<tr><td>#${num[t.id]} ${esc(t.title)}</td><td>${esc(t.pro.who)}</td><td>${t.pro.level}</td><td>${t.pro.cost[1] ? `$${money(t.pro.cost[0])}–${money(t.pro.cost[1])}${t.pro.unit ? ' ' + t.pro.unit : ''}` : '—'}</td><td>${fmt(t.startBy)}</td></tr>`).join('')}</table></section>` : ''}

    <section><h2>Sources</h2>${resIds.map(id => { const r = resource(id, pl); return `<div class="srcp"><b>[${letter[id]}] ${esc(r.t)}</b> <span class="muted">(${r.kind})</span><div class="url">${esc(r.url)}</div><p><i>What:</i> ${esc(r.what)} <i>Why:</i> ${esc(r.why)} <i>How:</i> ${esc(r.how)}</p></div>`; }).join('')}</section>

    <section><h2>Verification record</h2>${ver ? `<p>Checked ${new Date(ver.at).toLocaleString('en-US')} (${ver.method === 'text-match' ? 'text match' : 'read by Claude'}).</p>
      <table class="docs"><tr><th>Figure</th><th>Planned with</th><th>Result</th><th>Page</th></tr>${ver.results.map(x => `<tr><td>${esc(x.label)}</td><td>${fmtUnit(ver.accepted?.[x.key] ?? x.value, x.unit)}</td><td>${x.status}${x.found ? ' (' + fmtUnit(x.found, x.unit) + ')' : ''}${x.quote ? `<br><small>“${esc(x.quote)}”</small>` : ''}</td><td class="url">${esc(x.url)}</td></tr>`).join('')}</table>` : '<p>Not verified.</p>'}
      <p class="muted">Planning aid, not legal, tax or veterinary advice. Rules change; the official source overrides this workbook.</p></section>

    <section class="notespage"><h2>Notes</h2>${'<div class="line"></div>'.repeat(28)}</section>
  </article>`;
}

// ───────────────────────── Command palette
function palItems() {
  const q = ($('#palq')?.value || '').toLowerCase();
  const items = [
    ...Object.entries(VIEWS).map(([k, n]) => ({ label: `Go to ${n}`, hint: 'View', run: () => { S.view = k; } })),
    { label: 'Save current plan as option', hint: 'Compare', run: () => ACT.saveopt() },
    { label: 'Open printable workbook', hint: 'Final plan', run: () => { S.view = 'print'; } },
    ...plan.tasks.map(t => ({ label: t.title, hint: `${LABEL[t.status]} · ${TRACKS[t.tr]}`, run: () => { S.view = 'plan'; S.sel = t.id; } })),
    ...Object.entries(COUNTRIES).map(([k, c]) => ({ label: `Destination: ${c.flag} ${c.name}`, hint: 'Switch', run: () => { S.profile.country = k; S.profile.apptDate = ''; } })),
    ...Object.entries(PATHWAYS).map(([k, n]) => ({ label: `Pathway: ${n}`, hint: 'Switch', run: () => { S.profile.pathway = k; S.profile.apptDate = ''; } })),
    ...['portal', ...Object.keys(RESOURCES)].map(id => { const r = resource(id); return { label: r.t, hint: 'Open source ↗', run: () => window.open(r.url, '_blank', 'noopener') }; }),
  ];
  return q ? items.filter(i => (i.label + i.hint).toLowerCase().includes(q)) : items.slice(0, 5).concat(items.filter(i => /Do now|Late/.test(i.hint)).slice(0, 6));
}
function palList() {
  const items = palItems(); live.palIdx = Math.min(live.palIdx, Math.max(items.length - 1, 0));
  $('#pallist').innerHTML = items.slice(0, 40).map((i, n) => `<li data-pal="${n}" aria-selected="${n === live.palIdx}">${esc(i.label)}<span>${esc(i.hint)}</span></li>`).join('') || '<li>No matches</li>';
  $('#pallist [aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
}
function palOpen(on) {
  const el = $('#palette'); el.hidden = !on;
  if (on) { el.innerHTML = `<div class="pal"><input id="palq" placeholder="Search steps, sources, countries, views…" aria-label="Search"><ul id="pallist"></ul></div>`; live.palIdx = 0; palList(); $('#palq').focus(); }
}
function palRun(n) { const it = palItems()[n]; if (!it) return; it.run(); palOpen(false); save(); render(); }

// ───────────────────────── Actions
const toast = msg => { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 2200); };
const download = (name, blob) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
const copy = async (text, msg) => { try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('Copy was blocked by the browser'); } };

const ACT = {
  view: e => { S.view = e.v; S.track = ''; },
  setup: () => { S.setup = !S.setup; },
  country: e => { S.profile.country = e.k; S.profile.apptDate = ''; },
  pathway: e => { S.profile.pathway = e.k; S.profile.apptDate = ''; },
  flag: e => { const f = S.profile.flags, i = f.indexOf(e.k); i < 0 ? f.push(e.k) : f.splice(i, 1); },
  preset: e => { const p = PRESETS[e.k].p; Object.assign(S.profile, { country: p.country, pathway: p.pathway, flags: [...p.flags], apptDate: '' }); },
  clearappt: () => { S.profile.apptDate = ''; },
  track: e => { S.track = e.k; }, status: e => { S.status = e.k; }, layout: e => { S.layout = e.k; },
  open: e => { S.view = 'plan'; S.sel = e.id; if (!plan.byId[e.id]) return; if (!visible().some(t => t.id === e.id)) { S.track = ''; S.status = ''; } },
  close: () => { S.sel = ''; },
  done: e => { if (S.done[e.id]?.done) delete S.done[e.id]; else { S.done[e.id] = { done: true, date: iso(new Date()) }; if (plan.byId[e.id].validity) S.sel = e.id; } },
  palette: () => { palOpen(true); return false; },
  lock: () => { vault.lock(); toast('Vault locked'); return false; },
  destroy: () => { if (confirm('Delete the vault and everything in it? This cannot be undone.')) vault.destroy(); return false; },
  export: () => { download('crossing-vault-backup.json', vault.exportBlob()); return false; },
  ics: () => { download('crossing-plan.ics', new Blob([toICS(plan)], { type: 'text/calendar' })); toast('Calendar file downloaded'); return false; },
  handoff: () => { copy(toHandoff(plan, S.profile, PATHWAYS[S.profile.pathway]), 'Handoff copied — paste it into Claude'); return false; },
  copy: (e, el) => { const v = vault.data()?.[el.dataset.vfCopy]; v ? copy(v, 'Copied') : toast('Nothing saved for this yet'); return false; },
  saveopt: () => {
    const key = routeKey(S.profile), i = S.options.findIndex(o => routeKey(o.profile) === key);
    const o = { id: i >= 0 ? S.options[i].id : Math.random().toString(36).slice(2, 9), profile: structuredClone(S.profile), savedAt: iso(new Date()) };
    if (i >= 0) { S.options[i] = o; toast('Option updated'); }
    else if (S.options.length >= MAX_OPTIONS) { toast(`Up to ${MAX_OPTIONS} options — remove one first`); return false; }
    else { S.options.push(o); toast(`Saved as option ${S.options.length} of ${MAX_OPTIONS}`); }
  },
  loadopt: e => { const o = S.options.find(x => x.id === e.id); S.profile = structuredClone(o.profile); S.view = 'plan'; S.sel = ''; },
  delopt: e => { S.options = S.options.filter(o => o.id !== e.id); if (S.final === e.id) S.final = ''; },
  final: e => { S.final = S.final === e.id ? '' : e.id; },
  verify: e => { runVerify(S.options.find(o => o.id === e.id)); return false; },
  accept: (e, el) => { S.verified[e.k].accepted[el.dataset.f] = S.verified[e.k].results.find(x => x.key === el.dataset.f).found; toast('Plan dates recalculated with the verified figure'); },
  unaccept: (e, el) => { delete S.verified[e.k].accepted[el.dataset.f]; },
  doprint: () => { window.print(); return false; },
  reveal: e => { const i = $(`#v-${e.k}`); i.type = i.type === 'password' ? 'text' : 'password'; return false; },
};
document.addEventListener('click', ev => {
  const pal = ev.target.closest('[data-pal]');
  if (pal) return palRun(+pal.dataset.pal);
  if (ev.target.id === 'palette') return palOpen(false);
  const el = ev.target.closest('[data-act]');
  if (!el || ev.target.closest('input, textarea, a, label')) return;
  if (ACT[el.dataset.act](el.dataset, el) !== false) { save(); render(); }
});
document.addEventListener('change', async ev => {
  const d = ev.target.dataset;
  if (d.vf) { await vault.set(d.vf, ev.target.value.trim()); toast('Saved to vault'); if (d.vf === 'passportExpiry') render(); }
  else if (d.note) { S.notes[d.note] = ev.target.value; save(); }
  else if (d.date) { if (d.date === 'moveDate' && !ev.target.value) return; S.profile[d.date] = ev.target.value; save(); render(); }
  else if ('printvault' in d) { S.printVault = ev.target.checked; save(); render(); }
  else if (d.donedate) { S.done[d.donedate].date = ev.target.value; save(); render(); }
  else if ('import' in d && ev.target.files[0]) { try { vault.importText(await ev.target.files[0].text()); toast('Backup restored — unlock with its passphrase'); } catch (e) { toast(e.message); } }
});
document.addEventListener('input', ev => {
  if ('eur' in ev.target.dataset) fxOut();
  else if ('q' in ev.target.dataset) { live.q = ev.target.value; const pos = ev.target.selectionStart; render(); const i = $('[data-q]'); i.focus(); i.setSelectionRange(pos, pos); }
  else if (ev.target.id === 'palq') { live.palIdx = 0; palList(); }
});
document.addEventListener('submit', async ev => {
  if (ev.target.id !== 'vaultForm') return;
  ev.preventDefault();
  const f = new FormData(ev.target), pass = f.get('pass');
  live.vaultErr = '';
  if (vault.exists()) { if (!(await vault.unlock(pass))) live.vaultErr = 'That passphrase does not open this vault.'; }
  else if (pass !== f.get('pass2')) live.vaultErr = 'The two passphrases do not match.';
  else await vault.create(pass);
  render();
});
document.addEventListener('keydown', ev => {
  const palOn = !$('#palette').hidden;
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') { ev.preventDefault(); palOpen(!palOn); }
  else if (palOn) {
    if (ev.key === 'Escape') palOpen(false);
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); live.palIdx = Math.max(0, live.palIdx + (ev.key === 'ArrowDown' ? 1 : -1)); palList(); }
    else if (ev.key === 'Enter') palRun(live.palIdx);
  } else if (ev.key === 'Escape' && S.sel) { S.sel = ''; save(); render(); }
  else if (ev.key === '/' && !ev.target.closest('input, textarea')) { ev.preventDefault(); palOpen(true); }
});
vault.onLock(() => render());

// ───────────────────────── Live data (no keys, no personal data sent)
async function cached(key, hours, loader) {
  try { const c = JSON.parse(localStorage.getItem(key)); if (c && Date.now() - c.ts < hours * 36e5) return c.v; } catch { /* refetch */ }
  const v = await loader();
  localStorage.setItem(key, JSON.stringify({ ts: Date.now(), v }));
  return v;
}
async function loadRate() {
  try {
    const j = await cached('crossing.fx', 12, async () => { const r = await fetch('https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD'); if (!r.ok) throw 0; return r.json(); });
    live.rate = j.rates.USD; live.rateDate = j.date; live.fx = 'ok';
  } catch { live.fx = 'error'; }
  render();
}
async function loadHolidays() {
  const cc = S.profile.country, y = plan.anchors.move.getFullYear(), key = `${cc}${y}`;
  if (live.holKey === key) return;
  live.holKey = key; live.hol = {}; live.holState = 'loading';
  try {
    const lists = await Promise.all([y, y + 1].map(yr => cached(`crossing.hol.${cc}${yr}`, 24 * 30, async () => { const r = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${yr}/${cc}`); if (!r.ok) throw 0; return (await r.json()).filter(h => h.global).map(h => [h.date, h.name]); })));
    if (live.holKey !== key) return;
    live.hol = Object.fromEntries(lists.flat()); live.holState = 'ok';
  } catch { live.holState = 'error'; }
  render();
}

render();
loadRate();
fetch('/api/status').then(r => r.ok ? r.json() : Promise.reject()).then(j => { live.api = j; }, () => { live.api = false; }).finally(render);
