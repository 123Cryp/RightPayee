// The invented companies of the demo registry. Every name contains the word Demo, every domain ends in .example, which
// nobody can register, and every LEI starts with DEMO, a prefix that no LEI issuer uses.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./compile.mjs";

export function leiOf(stem) {
  const s = stem.padEnd(18, "0");
  const rest = BigInt([...`${s}00`].map((c) => parseInt(c, 36)).join("")) % 97n;
  return s + String(98n - rest).padStart(2, "0");
}

const company = (stem, name, country, number, website, extra = {}) => ({ lei: leiOf(stem), name, country, number, website, status: "ACTIVE", registration: "ISSUED", renew: "2028-06-30T00:00:00Z", others: [], city: "Demo Town", street: "1 Sample Quay", ...extra });
export const COMPANIES = {
  aldermoor: company("DEMO00ALDERMOORGB", "Aldermoor Demo Trading Ltd", "GB", "09876543", "aldermoor.example"),
  aldermoorIreland: company("DEMO00ALDERMOORIE", "Aldermoor Demo Trading Ltd", "IE", "04455667", "aldermoor-ireland.example", { street: "8 Example Row" }),
  norwickGroup: company("DEMO00NORWICKGROUP", "Norwick Harbour Demo Group plc", "GB", "01112223", "norwick-harbour.example", { street: "40 Fiction Wharf" }),
  norwickIreland: company("DEMO00NORWICKIE", "Norwick Harbour Demo Ireland Ltd", "IE", "01667788", "norwick-harbour.example", { street: "5 Pretend Pier", others: [["PREVIOUS_LEGAL_NAME", "Quayside Demo Shipping Ltd"]] }),
  quillfen: company("DEMO00QUILLFENDE", "Quillfen Demo Werke GmbH", "DE", "HRB 000123", "quillfen.example", { registration: "LAPSED", renew: "2025-03-31T00:00:00Z" }),
};

/** Who asks for what in the live proof. `file` is where the page lists payment addresses. */
export const SCENARIOS = {
  match: { company: "aldermoor", domain: "aldermoor.example", payPath: "/.well-known/rightpayee.json", legalPath: "/legal/", expect: "CONFIRMED" },
  lookalike: { company: "aldermoor", domain: "aldermoor-pay.example", payPath: "/.well-known/rightpayee.json", legalPath: "/legal/", expect: "REFUSED", reason: "DOMAIN_NOT_LINKED" },
  posing: { company: "norwickGroup", domain: "norwick-harbour.example", payPath: "/ireland/group-payments.json", legalPath: "/ireland/legal/", expect: "REFUSED", reason: "DIFFERENT_ENTITY" },
  subsidiary: { company: "norwickIreland", domain: "norwick-harbour.example", payPath: "/ireland/payments.json", legalPath: "/ireland/legal/", expect: "CONFIRMED" },
};

const ALDERMOOR_NOTICE = ["This website is operated by Aldermoor Demo Trading Limited, trading as Aldermoor.", "Registered in England and Wales under company number 09876543. Registered office: 1 Sample Quay, Demo Town."];
const NOTICES = {
  "aldermoor.example/legal": ["Aldermoor", ALDERMOOR_NOTICE],
  // Copied word for word on purpose: a comparison of texts alone cannot tell this site from the real one.
  "aldermoor-pay.example/legal": ["Aldermoor", ALDERMOOR_NOTICE],
  "norwick-harbour.example/ireland/legal": ["Norwick Harbour Ireland", ["This section of the site is operated by Norwick Harbour Demo Ireland Limited, formerly Quayside Demo Shipping Ltd, which also receives the payments for it.", "Registered in Ireland under company number 01667788. Registered office: 5 Pretend Pier, Demo Town.", "Norwick Harbour Demo Ireland Limited is a wholly owned subsidiary of Norwick Harbour Demo Group plc."]],
};

const page = (title, lines) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}: legal notice (demo)</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:#1b1c1f}aside{border:2px solid #9a6700;padding:8px 12px;border-radius:8px}</style>
</head>
<body>
<aside>Demo page of the RightPayee test project. This company is fictional.</aside>
<h1>Legal notice</h1>
${lines.map((l) => `<p>${l}</p>`).join("\n")}
</body>
</html>
`;

const record = (c) => ({
  data: {
    type: "lei-records", id: c.lei,
    attributes: {
      demo: true,
      note: "Fictional company of the RightPayee demo registry. The shape follows the GLEIF API; officialWebsite is an addition that GLEIF does not have.",
      lei: c.lei, officialWebsite: c.website,
      entity: {
        legalName: { name: c.name, language: "en" }, otherNames: c.others.map(([type, name]) => ({ name, language: "en", type })),
        legalAddress: { language: "en", addressLines: [c.street], city: c.city, region: null, country: c.country, postalCode: "DEMO" },
        registeredAs: c.number, jurisdiction: c.country, legalForm: { id: null, other: null }, status: c.status,
      },
      registration: { initialRegistrationDate: "2024-01-01T00:00:00Z", status: c.registration, nextRenewalDate: c.renew },
    },
  },
});

export const paymentFile = (lei, wallets) => ({ rightpayee: 1, note: "Demo file. Fictional company.", lei, payments: wallets.map((address) => ({ chainId: 5042002, address })) });

/** Writes every demo file. `wallets` maps a scenario to the address its file shows; none by default. */
export function writeDemo(wallets = {}, root = path.join(ROOT, "demo")) {
  const put = (file, text) => { const f = path.join(root, file); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  const files = {};
  for (const c of Object.values(COMPANIES)) files[`registry/${c.lei}.json`] = `${JSON.stringify(record(c), null, 2)}\n`;
  for (const [folder, [title, lines]] of Object.entries(NOTICES)) files[`sites/${folder}/index.html`] = page(title, lines);
  for (const [name, s] of Object.entries(SCENARIOS)) files[`sites/${s.domain}${s.payPath}`] = `${JSON.stringify(paymentFile(COMPANIES[s.company].lei, wallets[name] ? [wallets[name]] : []), null, 2)}\n`;
  for (const [file, text] of Object.entries(files)) put(file, text);
  return files;
}

if (process.argv[1]?.endsWith("companies.mjs")) console.log(Object.keys(writeDemo()).length, "demo files written");
