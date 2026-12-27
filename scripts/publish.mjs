// Puts changed demo files on GitHub Pages and waits until the public address shows them. A push made with the default
// token of a workflow does not start a Pages build, so the build is asked for through the API.
import { execFileSync } from "node:child_process";
import { PAGES, log, sleep } from "./net.mjs";

const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();

export async function publishDemo(files, message) {
  if (!process.env.GITHUB_ACTIONS) throw new Error("Demo files are published by the workflow only");
  git("config", "user.name", "github-actions[bot]");
  git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
  git("add", "demo");
  try { git("diff", "--cached", "--quiet"); } catch {
    git("commit", "-m", message);
    git("pull", "--rebase", "--autostash");
    git("push");
  }
  const showing = async () => {
    for (const [file, text] of Object.entries(files)) {
      const res = await fetch(`${PAGES}demo/${file}`, { cache: "no-store" });
      if (!res.ok || (await res.text()) !== text) return file;
    }
    return "";
  };
  for (let i = 0; ; i++) {
    const missing = await showing();
    if (!missing) return log("the demo site shows the new files");
    if (i % 10 === 0) {
      const res = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/pages/builds`, { method: "POST", headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: "application/vnd.github+json" } });
      log("asked GitHub for a Pages build:", res.status);
      if (res.status === 404) throw new Error("GitHub Pages is off. Turn it on: Settings, Pages, Deploy from a branch, main, / (root)");
    }
    if (i > 60) throw new Error(`GitHub Pages does not show demo/${missing} after 20 minutes`);
    await sleep(20_000);
  }
}
