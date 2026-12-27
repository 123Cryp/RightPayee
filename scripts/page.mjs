// Puts the small viem bundle and the contracts' own ABIs into index.html. Only needed after one of them changed.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ROOT, compile } from "./compile.mjs";

const require = createRequire(import.meta.url);
const esbuild = require(process.env.ESBUILD || "esbuild");
const built = compile();
const file = path.join(ROOT, "index.html");
const { outputFiles: [lib] } = await esbuild.build({
  entryPoints: [path.join(ROOT, "web", "lib.mjs")], bundle: true, minify: true, format: "iife", globalName: "RP", platform: "browser",
  target: "es2020", write: false, legalComments: "none",
});
const pick = (abi, names) => abi.filter((f) => f.type === "error" || names.includes(f.name));
const abis = {
  issuer: pick(built.issuer.abi, ["DEMO", "registrySource", "court", "accounting", "listRequests", "listClaims", "getRequest", "getClaim", "check", "request", "recheck", "withdraw", "nonces", "openRequest", "currentClaim", "claimArguments", "Settled", "ClaimIssued"]),
  pay: pick(built.pay.abi, ["pay", "MAX_PAYMENT", "MIN_PAYMENT", "listPayments", "volume", "paid", "invoiceKey"]),
  usdc: pick(built.testUsdc.abi, ["decimals", "balanceOf", "allowance", "approve"]),
  identity: [...built.identity.abi.filter((f) => f.type === "constructor"), ...pick(built.identity.abi, ["addClaim", "keyHasPurpose"])],
  registrar: pick(built.registrar.abi, ["join"]),
  registry: pick(built.identityRegistry.abi, ["isVerified"]),
  mailbox: pick(built.mailbox.abi, ["delivered", "Dispatch"]),
};
const put = (html, mark, body) => html.replace(new RegExp(`(<!-- ${mark} -->)[\\s\\S]*?(<!-- /${mark} -->)`), (_, a, b) => `${a}\n${body}\n${b}`);
let html = fs.readFileSync(file, "utf8");
html = put(html, "lib", `<script>${lib.text.trim().replaceAll("</script", "<\\/script")}</script>`);
html = put(html, "abi", `<script>const ABI=${JSON.stringify(abis)};</script>`);
fs.writeFileSync(file, html);
// Creation code of the unmodified ONCHAINID Identity, GPL-3.0, kept apart from the page. See vendor/licenses.
fs.writeFileSync(path.join(ROOT, "identity.json"), `${JSON.stringify({ source: "onchain-id/solidity@1f3577cf5109a15e647fc58b0a89643d2b81282f contracts/Identity.sol", license: "GPL-3.0", bytecode: built.identity.bytecode })}\n`);
console.log("index.html", (html.length / 1024).toFixed(0), "KB");
