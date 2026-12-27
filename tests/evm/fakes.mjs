// The real court code behind the interface that the keeper and the proof use, with the demo pages of this repository.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { COMPANIES, SCENARIOS, writeDemo } from "../../scripts/companies.mjs";
import { REGISTRY, SITES } from "../../scripts/net.mjs";

const strip = (html) => html.replace(/<(style|title)[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

export function demoPages(wallets) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "demo-"));
  const pages = {};
  for (const [file, text] of Object.entries(writeDemo(wallets, dir))) {
    if (file.startsWith("registry/")) pages[REGISTRY + file.slice(9)] = text;
    else if (file.endsWith("index.html")) pages[SITES + file.slice(6, -10)] = strip(text);
    else pages[SITES + file.slice(6)] = text;
  }
  fs.rmSync(dir, { recursive: true });
  return pages;
}

const ANSWERS = {
  [COMPANIES.aldermoor.lei]: ["SAME", `Legal name: ${COMPANIES.aldermoor.name}`, "This website is operated by Aldermoor Demo Trading Limited, trading as Aldermoor."],
  [COMPANIES.norwickGroup.lei]: ["DIFFERENT", `Legal name: ${COMPANIES.norwickGroup.name}`, "This section of the site is operated by Norwick Harbour Demo Ireland Limited"],
  [COMPANIES.norwickIreland.lei]: ["SAME", `Legal name: ${COMPANIES.norwickIreland.name}`, "This section of the site is operated by Norwick Harbour Demo Ireland Limited, formerly Quayside Demo Shipping Ltd"],
};

export function fakeCourt(w) {
  const court = { cases: {}, queue: [], outbox: [], pages: demoPages({}), looks: 0, resends: 0 };
  court.case = async (id) => court.cases[id] ?? null;
  court.look = async (id) => {
    court.looks++;
    for (let i = 0; i < 6; i++) await w.arc.test.mine({ blocks: 1 });
    const { lei } = await w.request(id);
    const out = w.court({ id, pages: court.pages, model: ANSWERS[lei], kept: court.cases[id] ?? null });
    if (out.error) throw new Error(out.error);
    court.cases[id] = out.case;
    court.queue.push(...out.sent);
    return `0x${"0".repeat(63)}${court.looks % 10}`;
  };
  court.resend = async () => { court.resends++; return "0xresend"; };
  /** Finality: only now does a message leave GenLayer. */
  court.finalize = async () => { for (const payload of court.queue.splice(0)) court.outbox.push(await w.publish(payload)); };
  return court;
}

export { SCENARIOS };
