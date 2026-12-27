// Carries requests from Arc to the court and rulings back to Arc. It decides nothing, holds no key that matters to an
// outcome, and anyone else can do the same work. If it stops, everything waits and nothing is lost.
const WAIT = 7200;
const STRIKE_GAP = 6 * 3600;
const SLACK = 60;
const RESEND_AFTER = 90 * 60;
const OPEN = 1;
const CLOSED = 7;
const MAX_FAILURES = 5;
const QUIET_CHECK_GAP = 6 * 3600;
const KIND = { confirm: 1, recheck: 2 };

export class Keeper {
  /**
   * @param {object} o
   * @param o.read       reads the issuer contract: read(functionName, args)
   * @param o.now        time of the latest Arc block
   * @param o.court      { case(id), look(id), resend(id) }
   * @param o.messages   async () => every message our court published, oldest first
   * @param o.relay      async (message) => delivery, or null if the signature is not there yet
   * @param o.glance     async (request) => "good" | "gone" | "bad", a free look at the pages by the keeper itself
   * @param o.state      kept between runs; losing it only costs extra work
   */
  constructor({ read, now, court, messages, relay, glance, state = {}, log = () => {}, maxLooks = 6, maxRelays = 20, maxDoubtful = 1, only = null }) {
    Object.assign(this, { read, now, court, messages, relay, glance, state, log, maxLooks, maxRelays, maxDoubtful, only });
    state.delivered ??= {};
    state.failures ??= {};
    state.ruledAt ??= {};
    state.quiet ??= {};
  }

  async open() {
    const ids = [];
    for (let offset = 0n; ; offset += 50n) {
      const [total, page] = await this.read("listOpen", [offset, 50n]);
      ids.push(...page);
      if (offset + 50n >= total) break;
    }
    const out = [];
    for (const id of ids) {
      if (this.only && !this.only.has(id)) continue;
      const [request, open] = await this.read("getRequest", [id]);
      if (open) out.push({ id, ...request });
    }
    return out;
  }

  /** One message per open request. Anyone can make the court send copies, and copies must not cost anything. */
  async deliver(report) {
    const { delivered, failures } = this.state;
    let sent;
    try {
      sent = await this.messages();
    } catch (e) {
      report.push({ step: "error", error: String(e.shortMessage ?? e.message).slice(0, 300) });
      return;
    }
    const waiting = sent.filter((m) => !delivered[m.id]);
    waiting.sort((a, b) => (failures[a.id] ?? 0) - (failures[b.id] ?? 0));
    const served = new Set();
    let left = this.maxRelays;
    let failed = 0;
    for (const message of waiting) {
      if (left <= 0 || failed >= MAX_FAILURES) break;
      if (served.has(message.requestId)) continue;
      try {
        if (message.requestId) {
          const [request] = await this.read("getRequest", [message.requestId]);
          // A closed request still takes a late ruling that a claim has ended.
          if (request.state !== OPEN && request.state !== CLOSED) { delivered[message.id] = "not needed"; continue; }
        }
        const done = await this.relay(message);
        if (!done) {
          report.push({ step: "waiting-for-signature", message: message.id });
          continue;
        }
        served.add(message.requestId);
        delivered[message.id] = done.tx ?? "delivered";
        report.push({ step: "delivered", message: message.id, request: message.requestId, sentIn: message.tx, ...done });
        left--;
      } catch (e) {
        failures[message.id] = (failures[message.id] ?? 0) + 1;
        failed++;
        report.push({ step: "error", message: message.id, error: String(e.shortMessage ?? e.message).slice(0, 300) });
      }
    }
  }

  /** Urgent work first: claims that seem gone, then second looks, then requests that pass the free look, then the rest. */
  async plan(request, now, report) {
    const kase = await this.court.case(request.id);
    if (kase?.outcome) {
      const since = (this.state.ruledAt[request.id] ??= now);
      if (now - since > RESEND_AFTER) return { rank: 1, what: "resend" };
      report.push({ step: "awaiting-finality", id: request.id });
      return null;
    }
    const due = Math.max(kase?.first_at ? kase.first_at + WAIT + SLACK : 0, kase?.strike_at ? kase.strike_at + STRIKE_GAP + SLACK : 0);
    if (now < due) {
      report.push({ step: "waiting", id: request.id, until: due });
      return null;
    }
    const seen = this.glance ? await this.glance(request) : "good";
    if (request.kind === KIND.recheck) {
      if (seen !== "good") return { rank: 0, what: "look" };
      // Checks of a healthy claim are free for whoever asks, so the keeper pays for one now and then only.
      const last = this.state.quiet[request.claimId] ?? 0;
      return now - last < QUIET_CHECK_GAP ? { rank: 9, what: "skip" } : { rank: 3, what: "look", quiet: true };
    }
    if (kase?.first_at) return { rank: 2, what: "look" };
    return seen === "good" ? { rank: 4, what: "look" } : { rank: 5, what: "look", doubtful: true };
  }

  async tick() {
    const report = [];
    await this.deliver(report);
    const now = await this.now();
    const jobs = [];
    for (const request of await this.open()) {
      try {
        const job = await this.plan(request, now, report);
        if (job) jobs.push({ ...job, request });
      } catch (e) {
        report.push({ step: "error", id: request.id, error: String(e.shortMessage ?? e.message).slice(0, 300) });
      }
    }
    jobs.sort((a, b) => a.rank - b.rank || Number(a.request.openedAt - b.request.openedAt));
    let looks = this.maxLooks;
    let doubtful = this.maxDoubtful;
    for (const { what, request, quiet, doubtful: junk } of jobs) {
      if (what === "skip" || (junk && doubtful <= 0) || looks <= 0) {
        report.push({ step: what === "skip" || junk ? "left-alone" : "queued", id: request.id });
        continue;
      }
      looks--;
      if (junk) doubtful--;
      try {
        const tx = await this.court[what](request.id);
        if (what === "resend") this.state.ruledAt[request.id] = now;
        if (quiet) this.state.quiet[request.claimId] = now;
        report.push({ step: what, id: request.id, tx });
      } catch (e) {
        report.push({ step: "error", id: request.id, error: String(e.shortMessage ?? e.message).slice(0, 300) });
      }
    }
    for (const r of report) this.log(r.step, r.id ?? r.message ?? "", r.tx ?? r.error ?? "");
    return report;
  }
}

/** The keeper's own free look, with the same addresses the court uses. It only orders the work. */
export function glancer({ registry, sites, chainId = 5042002, get = fetch }) {
  const load = async (url) => {
    const res = await get(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  };
  return async (r) => {
    try {
      const { data } = await load(`${registry}${r.lei}.json`);
      const file = await load(`${sites}${r.domain}${r.payPath}`);
      const shown = file.lei === r.lei && file.payments.some((p) => p.chainId === chainId && p.address.toLowerCase() === r.wallet.toLowerCase());
      const alive = data.attributes.entity.status === "ACTIVE" && data.attributes.registration.status === "ISSUED" && data.attributes.officialWebsite === r.domain;
      return shown && alive ? "good" : "gone";
    } catch {
      return "bad";
    }
  };
}
