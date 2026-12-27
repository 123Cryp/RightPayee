// Compiles the unmodified third-party sources with their own optimizer settings, and RightPayee's contracts.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, "build", "contracts.json");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

// ERC-3643 and Hyperlane use the settings of their own repositories: T-REX hardhat.config.ts and Hyperlane
// solidity/foundry.toml. The GenLayer outbox is built with solc 0.8.26, which its pragma allows, instead of 0.8.28.
const UNITS = [
  {
    solc: "0.8.17", evm: "london", runs: 200, viaIR: false, base: "vendor/erc3643",
    entries: {
      identity: ["@onchain-id/solidity/contracts/Identity.sol", "Identity"],
      identityRegistry: ["contracts/registry/implementation/IdentityRegistry.sol", "IdentityRegistry"],
      identityStorage: ["contracts/registry/implementation/IdentityRegistryStorage.sol", "IdentityRegistryStorage"],
      claimTopics: ["contracts/registry/implementation/ClaimTopicsRegistry.sol", "ClaimTopicsRegistry"],
      trustedIssuers: ["contracts/registry/implementation/TrustedIssuersRegistry.sol", "TrustedIssuersRegistry"],
      compliance: ["contracts/compliance/modular/ModularCompliance.sol", "ModularCompliance"],
      token: ["contracts/token/Token.sol", "Token"],
    },
  },
  {
    solc: "0.8.33", evm: "cancun", runs: 10000, viaIR: false, base: "vendor/hyperlane",
    entries: {
      mailbox: ["contracts/Mailbox.sol", "Mailbox"],
      merkleHook: ["contracts/hooks/MerkleTreeHook.sol", "MerkleTreeHook"],
      ismFactory: ["contracts/isms/multisig/StaticMultisigIsm.sol", "StaticMessageIdMultisigIsmFactory"],
      ism: ["contracts/isms/multisig/StaticMultisigIsm.sol", "StaticMessageIdMultisigIsm"],
      validatorAnnounce: ["contracts/isms/multisig/ValidatorAnnounce.sol", "ValidatorAnnounce"],
    },
  },
  { solc: "0.8.26", evm: "cancun", runs: 200, viaIR: false, base: "vendor/genlayer-hyperlane", entries: { outbox: ["GenLayerOutbox.sol", "GenLayerOutbox"] } },
  {
    solc: "0.8.26", evm: "cancun", runs: 200, viaIR: true, base: "contracts",
    entries: {
      issuer: ["RightPayeeIssuer.sol", "RightPayeeIssuer"],
      pay: ["PayConfirmed.sol", "PayConfirmed"],
      registrar: ["ConfirmedRegistrar.sol", "ConfirmedRegistrar"],
      testUsdc: ["test/TestUSDC.sol", "TestUSDC"],
      hostileIdentity: ["test/HostileIdentity.sol", "HostileIdentity"],
    },
  },
];

function sourcesOf(base, starts, overrides) {
  const sources = {};
  const walk = (file) => {
    if (sources[file]) return;
    const content = overrides[`${base}/${file}`] ?? read(`${base}/${file}`);
    sources[file] = { content };
    const code = content.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const m of code.matchAll(/^\s*(?:import\s+|[^;"']*?\bfrom\s+|\}\s*from\s+)["']([^"']+)["']/gm)) {
      walk(m[1].startsWith(".") ? path.posix.join(path.posix.dirname(file), m[1]) : m[1]);
    }
  };
  starts.forEach(walk);
  return sources;
}

function solc(version, input) {
  // SOLC_DIR may point at native compilers of the same version and commit. They return the same bytecode.
  if (process.env.SOLC_DIR) {
    const file = fs.readdirSync(process.env.SOLC_DIR).find((f) => f.includes(`v${version}+`));
    return execFileSync(path.join(process.env.SOLC_DIR, file), ["--standard-json"], { input, maxBuffer: 1 << 28 }).toString();
  }
  return require(`solc-${version}`).compile(input);
}

/** `overrides` maps a contract path to changed source. Only the mutation test uses it. */
export function compileUnit(unit, overrides = {}) {
  const input = {
    language: "Solidity",
    sources: sourcesOf(unit.base, Object.values(unit.entries).map(([f]) => f), overrides),
    settings: {
      optimizer: { enabled: true, runs: unit.runs },
      viaIR: unit.viaIR,
      evmVersion: unit.evm,
      metadata: { bytecodeHash: "none" },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object", "evm.deployedBytecode.immutableReferences"] } },
    },
  };
  const out = JSON.parse(solc(unit.solc, JSON.stringify(input)));
  const errors = (out.errors ?? []).filter((e) => e.severity === "error");
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join("\n"));
  return Object.fromEntries(Object.entries(unit.entries).map(([name, [file, contract]]) => {
    const c = out.contracts[file][contract];
    return [name, {
      abi: c.abi,
      bytecode: `0x${c.evm.bytecode.object}`,
      runtime: `0x${c.evm.deployedBytecode.object}`,
      holes: Object.values(c.evm.deployedBytecode.immutableReferences ?? {}).flat(),
      runtimeBytes: c.evm.deployedBytecode.object.length / 2,
    }];
  }));
}

/** Runtime code with the immutable values blanked, so deployed code can be compared with a local build. */
export function blank(code, holes) {
  let hex = code.toLowerCase().slice(2);
  for (const { start, length } of holes) hex = hex.slice(0, start * 2) + "0".repeat(length * 2) + hex.slice((start + length) * 2);
  return `0x${hex}`;
}

/** Every vendored file that goes into the build, relative to vendor/. */
export const sourcePaths = () => UNITS.filter((u) => u.base.startsWith("vendor/")).flatMap((u) =>
  Object.keys(sourcesOf(u.base, Object.values(u.entries).map(([f]) => f), {})).map((f) => path.posix.join(u.base.slice(7), f)));

export const OWN_UNIT = UNITS.at(-1);

function newest(dir) {
  return Math.max(...fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map((f) => fs.statSync(path.join(ROOT, dir, f)).mtimeMs));
}

export function compile() {
  const changed = Math.max(newest("contracts"), newest("vendor"), fs.statSync(fileURLToPath(import.meta.url)).mtimeMs);
  if (fs.existsSync(CACHE) && fs.statSync(CACHE).mtimeMs > changed) return JSON.parse(fs.readFileSync(CACHE, "utf8"));
  const built = Object.assign({}, ...UNITS.map((u) => compileUnit(u)));
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(built));
  return built;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, a] of Object.entries(compile())) {
    console.log(name.padEnd(18), String(a.runtimeBytes).padStart(6), "bytes of runtime code");
    if (a.runtimeBytes > 24576) throw new Error(`${name} is over the 24,576 byte limit`);
  }
}
