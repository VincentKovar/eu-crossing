// Timing engine: turns the profile into dated steps with safe start windows.
//   startBy  = latest day to begin so this step AND everything waiting on it still finishes in time
//   opens    = earliest day to begin a step whose result expires (issue it sooner and it lapses before use)
import { COUNTRIES, TASKS } from './data.js';
import { withOverrides } from './facts.js';

const DAY = 86400000;
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const parseDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const daysBetween = (a, b) => Math.round((b - a) / DAY);
const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());

// overrides: verified values the user accepted for this route (see facts.js).
export function buildPlan(profile, done, vault, now = new Date(), overrides = null) {
  const today = startOfDay(now);
  const base = COUNTRIES[profile.country];
  const { c, v } = withOverrides(base, base.paths[profile.pathway], overrides);
  const proc = v.proc ?? c.proc;
  const inCountry = v.inCountry ?? !!c.inCountry;
  const ancestry = profile.pathway === 'ancestry';
  const move = parseDate(profile.moveDate);
  const autoAppt = ancestry ? addDays(today, 150) : inCountry ? addDays(move, 21) : addDays(move, -(proc + 28));
  const appt = profile.apptDate ? parseDate(profile.apptDate) : autoAppt;
  const anchors = { move, appt, decision: addDays(appt, proc), prep: appt < move ? appt : move };
  const x = { p: profile, c, v, c2: { inCountry }, has: f => profile.flags.includes(f) };
  const val = f => (typeof f === 'function' ? f(x) : f);

  const tasks = TASKS.filter(t => !t.when || t.when(x)).map(t => {
    const validity = val(t.validity) || null;
    const due = t.date ? t.date(anchors) : addDays(anchors[val(t.anchor)], val(t.off));
    return {
      id: t.id, tr: t.tr, title: val(t.title), why: val(t.why), timing: val(t.timing), lead: t.lead || 0,
      validity, feedsDate: validity ? anchors[t.feeds] : null, feeds: t.feeds, due, fx: t.fx, jobs: t.jobs,
      vault: t.vault || [], res: t.res || [], rawAfter: val(t.after) || [],
      pro: t.pro && { who: t.pro.who, level: t.pro.level(x), cost: t.pro.cost, unit: t.pro.unit, why: t.pro.why(x), save: t.pro.save },
    };
  });
  const byId = Object.fromEntries(tasks.map(t => [t.id, t]));
  // A prerequisite only binds if it is scheduled no later than the step that needs it.
  for (const t of tasks) t.after = t.rawAfter.filter(id => byId[id] && byId[id].due <= t.due && id !== t.id);
  for (const t of tasks) t.unlocks = tasks.filter(o => o.after.includes(t.id)).map(o => o.id);

  const seen = new Set();
  const latestStart = t => {
    if (t.startBy) return t.startBy;
    if (seen.has(t.id)) return addDays(t.due, -t.lead); // cycle guard
    seen.add(t.id);
    let finish = t.due;
    for (const id of t.unlocks) { const s = latestStart(byId[id]); if (s < finish) finish = s; }
    t.finishBy = finish;
    return (t.startBy = addDays(finish, -t.lead));
  };
  tasks.forEach(latestStart);

  for (const t of tasks) {
    const d = done[t.id];
    t.opens = t.validity ? addDays(t.feedsDate, -t.validity) : null;
    t.tight = !!t.opens && t.opens > t.startBy;
    t.waitingOn = t.after.filter(id => !done[id]?.done);
    if (d?.done) {
      t.doneDate = d.date ? parseDate(d.date) : null;
      t.expires = t.validity && t.doneDate ? addDays(t.doneDate, t.validity) : null;
      t.status = t.expires && t.expires < t.feedsDate ? 'expired' : 'done';
    } else if (today > t.startBy) t.status = 'late';
    else if (t.opens && today < t.opens) t.status = 'wait';
    else if (t.waitingOn.length) t.status = 'blocked';
    else if (t.opens || daysBetween(today, t.startBy) <= 30) t.status = 'now';
    else t.status = 'later';
    t.stage = t.due > move ? 'settle' : (!inCountry && !ancestry && t.due > appt) ? 'depart' : 'prepare';
  }
  tasks.sort((a, b) => a.startBy - b.startBy || a.due - b.due);

  // ── Alerts: things that would silently break the sequence
  const alerts = [];
  const fmt = d => d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
  if (v.warn) alerts.push({ sev: 'bad', id: 'path', text: v.warn });
  if (move < today) alerts.push({ sev: 'bad', text: 'Your move date is in the past. Set a new one to recalculate the plan.' });
  if (!ancestry && !inCountry && daysBetween(appt, move) > c.maxAdvance)
    alerts.push({ sev: 'warn', id: 'apply', text: `Your application date is ${daysBetween(appt, move)} days before the move. Most ${c.name} consulates will not accept one more than ${c.maxAdvance} days ahead of travel.` });
  if (!ancestry && !inCountry && anchors.decision > addDays(move, -7))
    alerts.push({ sev: 'warn', id: 'decision', text: `With typical processing of ${proc} days the decision is expected around ${fmt(anchors.decision)} — too close to your move date. Move one of the two dates.` });
  if (ancestry && anchors.decision > move)
    alerts.push({ sev: 'warn', id: 'citapply', text: `Recognition typically takes about ${Math.round(proc / 30)} months, so citizenship is unlikely before your move date. Either move later or use another pathway to enter and switch status once recognised.` });
  for (const t of tasks) {
    if (t.status === 'expired') alerts.push({ sev: 'bad', id: t.id, text: `“${t.title}” was issued ${fmt(t.doneDate)} and lapses ${fmt(t.expires)}, before it is needed on ${fmt(t.feedsDate)}. Redo it or bring the date forward.` });
    else if (t.tight && t.status !== 'done') alerts.push({ sev: 'warn', id: t.id, text: `“${t.title}” is valid for ${t.validity} days but the steps after it need ${daysBetween(t.startBy, t.feedsDate)}. Pay for expedited handling on this chain or expect to redo it.` });
  }
  const late = tasks.filter(t => t.status === 'late');
  if (late.length) alerts.push({ sev: 'bad', id: late[0].id, text: `${late.length} step${late.length > 1 ? 's are' : ' is'} past the safe start date, beginning with “${late[0].title}”. Start now, expedite, or move the date it feeds.` });
  if (vault?.passportExpiry) {
    const exp = parseDate(vault.passportExpiry), need = addDays(move, 456);
    if (exp < need) alerts.push({ sev: 'warn', id: 'passport', text: `Your passport expires ${fmt(exp)} — less than 15 months after the move. Renew before the application.` });
  }

  return { p: profile, overrides: overrides || {}, tasks, byId, anchors, autoAppt, today, c, v, proc, inCountry, ancestry, alerts, x };
}

// ── Calendar export (RFC 5545, all-day events)
export function toICS(plan) {
  const stamp = d => iso(d).replace(/-/g, '');
  const esc = s => String(s).replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
  const ev = (uid, date, summary, desc) => ['BEGIN:VEVENT', `UID:${uid}@crossing`, `DTSTAMP:${stamp(plan.today)}T000000Z`,
    `DTSTART;VALUE=DATE:${stamp(date)}`, `DTEND;VALUE=DATE:${stamp(addDays(date, 1))}`, `SUMMARY:${esc(summary)}`, `DESCRIPTION:${esc(desc)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Relocation step', 'TRIGGER:-P7D', 'END:VALARM', 'END:VEVENT'];
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Crossing//Relocation plan//EN', 'CALSCALE:GREGORIAN'];
  for (const t of plan.tasks) {
    if (t.status === 'done') continue;
    if (t.opens && t.opens > plan.today) out.push(...ev(t.id + '-open', t.opens, `Window opens: ${t.title}`, `Do not start earlier — the result is valid ${t.validity} days and must still be valid on ${iso(t.feedsDate)}.`));
    out.push(...ev(t.id, t.startBy, `Start by: ${t.title}`, `Must be finished by ${iso(t.finishBy)}. ${t.why}`));
  }
  return out.concat('END:VCALENDAR').join('\r\n');
}

// ── Handoff for Claude + connectors. Contains dates and step names only — never vault contents.
export function toHandoff(plan, profile, pathwayName) {
  const steps = plan.tasks.filter(t => t.status !== 'done').map(t => ({
    step: t.title, track: t.tr, status: t.status, do_not_start_before: t.opens ? iso(t.opens) : null, start_by: iso(t.startBy), finish_by: iso(t.finishBy),
  }));
  return `I am relocating from the US to ${plan.c.name} (${pathwayName} — ${plan.v.n}). Move date ${profile.moveDate}; application date ${iso(plan.anchors.appt)}.

Using my connected tools, please:
1. Google Calendar — create an all-day event on each "start_by" date titled "Start by: <step>", with a reminder 7 days before. Where "do_not_start_before" is set, add a second event on that date titled "Window opens: <step>". Show me the list and wait for my OK before creating anything.
2. Gmail — search for any visa or permit appointment confirmation and tell me the confirmed date so I can update the plan.
3. Google Drive — check my relocation folder for a scan matching each document step and list what is missing.
4. Notion (optional) — mirror these steps as a database with Status, Start by and Finish by columns.

Steps (JSON):
${JSON.stringify(steps, null, 1)}`;
}
