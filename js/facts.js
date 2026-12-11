// Verifiable facts: the figures the timing engine actually reads for one route (country + pathway),
// each tied to the official pages that should state it. Shared by the browser and server.mjs.
import { COUNTRIES, PORTALS } from './data.js';

// Official pages per country and fact. A fact with no entry falls back to the country portal.
const SRC = {
  PT: {
    inc: ['https://vistos.mne.gov.pt/en/national-visas/necessary-documentation', 'https://www.portugal.gov.pt/'],
    fbi: ['https://vistos.mne.gov.pt/en/national-visas/necessary-documentation'],
    'reg.d': ['https://aima.gov.pt/'],
    'license.d': ['https://www.imt-ip.pt/'],
  },
  ES: {
    inc: ['https://www.exteriores.gob.es/Consulados/nuevayork/en/ServiciosConsulares/Paginas/Consular/Visado-de-residencia-no-lucrativa.aspx', 'https://sepe.es/HomeSepe/en/prestaciones-desempleo/Cuantias-anuales.html'],
    fbi: ['https://www.exteriores.gob.es/Consulados/nuevayork/en/ServiciosConsulares/Paginas/Consular/Visado-de-residencia-no-lucrativa.aspx'],
    'reg.d': ['https://www.exteriores.gob.es/Embajadas/ottawa/es/ServiciosConsulares/Paginas/Tarjeta-de-Identidad-de-Extranjero-%28TIE%29.aspx'],
    'license.d': ['https://www.dgt.es/'],
  },
  FR: {
    inc: ['https://www.info.gouv.fr/actualite/le-smic-revalorise-le-1er-juin-2026', 'https://france-visas.gouv.fr/en/'],
    'reg.d': ['https://administration-etrangers-en-france.interieur.gouv.fr/'],
    'license.d': ['https://www.service-public.gouv.fr/particuliers/vosdroits/F1460?lang=en'],
  },
  DE: {
    inc: ['https://www.make-it-in-germany.com/en/study-training/studies-in-germany/visa'],
    'reg.d': ['https://www.germany.info/us-en/service/visa/2806284-2806284'],
    'license.d': ['https://www.germany.info/us-en/service/driving-licence'],
  },
  NL: {
    'reg.d': ['https://ind.nl/en'],
    'license.d': ['https://www.rdw.nl/en/driving-licence/foreign-driving-licence/driving-with-a-foreign-driving-licence'],
  },
  IT: {
    inc: ['https://vistoperitalia.esteri.it/home/en'],
    'reg.d': ['https://integrazionemigranti.gov.it/'],
  },
  IE: {
    inc: ['https://www.irishimmigration.ie/coming-to-live-in-ireland/i-want-to-retire-to-ireland/'],
    fbi: ['https://www.irishimmigration.ie/coming-to-live-in-ireland/i-want-to-retire-to-ireland/'],
    'reg.d': ['https://www.irishimmigration.ie/registering-your-immigration-permission/'],
    'license.d': ['https://www.ndls.ie/'],
  },
};

export const routeKey = p => `${p.country}.${p.pathway}`;

// Facts for a route. `value` is the figure the app currently uses.
export function factsFor(country, pathway) {
  const c = COUNTRIES[country], v = c.paths[pathway], s = SRC[country] || {};
  const portal = PORTALS[country].url;
  const ancestry = pathway === 'ancestry', inCountry = v.inCountry ?? !!c.inCountry;
  const out = [];
  const add = (key, label, value, unit, ask) => out.push({ key, label, value, unit, ask, sources: s[key] || [portal] });
  if (v.inc) add('inc', `Minimum income for ${v.n}`, v.inc, 'EUR/month', `the minimum monthly income or means required for the ${v.n} (convert an annual figure to monthly)`);
  add('proc', ancestry ? 'Typical time to recognition' : 'Typical time from application to decision', v.proc ?? c.proc, 'days', `the typical or maximum processing time for the ${v.n}`);
  if (!ancestry && c.fbi) add('fbi', 'Maximum age of the FBI background check at application', c.fbi, 'days', 'how recently a US FBI criminal-record certificate must have been issued when the application is submitted');
  if (!ancestry && !inCountry) add('maxAdvance', 'Earliest an application is accepted before travel', c.maxAdvance, 'days', 'how far ahead of the planned travel date a long-stay visa application may be submitted');
  if (!ancestry) add('reg.d', `Deadline after arrival: ${c.reg.t}`, c.reg.d, 'days', `the deadline after arrival to ${c.reg.t.toLowerCase()}`);
  add('license.d', 'How long a US driving licence stays valid after residency', c.license.d, 'days', 'how long a US driving licence may be used after becoming resident, or the deadline to exchange it');
  return out;
}

// Apply accepted verified values to copies of the country and pathway records.
export function withOverrides(c, v, ov) {
  if (!ov || !Object.keys(ov).length) return { c, v };
  const c2 = { ...c, reg: { ...c.reg }, license: { ...c.license } }, v2 = { ...v };
  for (const [k, val] of Object.entries(ov)) {
    if (k === 'inc') v2.inc = val;
    else if (k === 'proc') v2.proc = val;
    else if (k === 'reg.d') c2.reg.d = val;
    else if (k === 'license.d') c2.license.d = val;
    else if (k === 'fbi' || k === 'maxAdvance') c2[k] = val;
  }
  return { c: c2, v: v2 };
}
