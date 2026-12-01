import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const verifiedLicenseOverrides = new Map([
  ["input-otp@1.4.2", {
    file: "scripts/verified-license-overrides/input-otp-81ccdb48c010d800b24942aa231909f0c971b1ca-LICENSE.txt",
    source: "https://github.com/guilhermerodz/input-otp/blob/81ccdb48c010d800b24942aa231909f0c971b1ca/LICENSE",
  }],
  ["react-resizable-panels@3.0.6", {
    file: "scripts/verified-license-overrides/react-resizable-panels-43a071df6bb96d54e8b81a6be0e2d453af45cc4b-LICENSE.txt",
    source: "https://github.com/bvaughn/react-resizable-panels/blob/43a071df6bb96d54e8b81a6be0e2d453af45cc4b/LICENSE",
  }],
  ["rehype-katex@7.0.1", {
    file: "scripts/verified-license-overrides/rehype-katex-88a9497e1ede93b958237c85edbf5651faeca7af-license.txt",
    source: "https://github.com/remarkjs/remark-math/blob/88a9497e1ede93b958237c85edbf5651faeca7af/license",
  }],
  ["remark-math@6.0.0", {
    file: "scripts/verified-license-overrides/remark-math-d5d0660b150810a535bbb07eac6cc96a4510aa24-license.txt",
    source: "https://github.com/remarkjs/remark-math/blob/d5d0660b150810a535bbb07eac6cc96a4510aa24/license",
  }],
  ["@radix-ui/number@1.1.1", {
    file: "scripts/verified-license-overrides/radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt",
    source: "https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE",
  }],
  ["@radix-ui/react-compose-refs@1.1.2", {
    file: "scripts/verified-license-overrides/radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt",
    source: "https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE",
  }],
  ["@radix-ui/react-context@1.1.2", {
    file: "scripts/verified-license-overrides/radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt",
    source: "https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE",
  }],
  ["@radix-ui/react-direction@1.1.1", {
    file: "scripts/verified-license-overrides/radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt",
    source: "https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE",
  }],
  ["@radix-ui/react-id@1.1.1", {
    file: "scripts/verified-license-overrides/radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt",
    source: "https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE",
  }],
  ["@radix-ui/react-use-callback-ref@1.1.1", {
    file: "scripts/verified-license-overrides/radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt",
    source: "https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE",
  }],
  ["@radix-ui/react-use-layout-effect@1.1.1", {
    file: "scripts/verified-license-overrides/radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt",
    source: "https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE",
  }],
  ["@radix-ui/react-use-previous@1.1.1", {
    file: "scripts/verified-license-overrides/radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt",
    source: "https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE",
  }],
  ["@radix-ui/react-use-size@1.1.1", {
    file: "scripts/verified-license-overrides/radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt",
    source: "https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE",
  }],
  ["@radix-ui/react-use-escape-keydown@1.1.1", {
    file: "scripts/verified-license-overrides/radix-primitives-fcef0668a5c827e5a4baac405474d75680f9a4eb-LICENSE.txt",
    source: "https://github.com/radix-ui/primitives/blob/fcef0668a5c827e5a4baac405474d75680f9a4eb/LICENSE",
  }],
  ["embla-carousel@8.6.0", {
    file: "scripts/verified-license-overrides/embla-carousel-8.6.0-LICENSE.txt",
    source: "https://raw.githubusercontent.com/davidjerleke/embla-carousel/v8.6.0/LICENSE",
  }],
  ["embla-carousel-react@8.6.0", {
    file: "scripts/verified-license-overrides/embla-carousel-8.6.0-LICENSE.txt",
    source: "https://raw.githubusercontent.com/davidjerleke/embla-carousel/v8.6.0/LICENSE",
  }],
  ["embla-carousel-reactive-utils@8.6.0", {
    file: "scripts/verified-license-overrides/embla-carousel-8.6.0-LICENSE.txt",
    source: "https://raw.githubusercontent.com/davidjerleke/embla-carousel/v8.6.0/LICENSE",
  }],
  ["drizzle-orm@0.45.4", {
    file: "scripts/verified-license-overrides/drizzle-orm-0.45.4-LICENSE.txt",
    source: "https://github.com/drizzle-team/drizzle-orm/blob/0.45.4/LICENSE",
  }],
  ["agent-base@6.0.2", {
    file: "scripts/verified-license-overrides/agent-base-6.0.2-README-MIT.txt",
    source: "https://registry.npmjs.org/agent-base/-/agent-base-6.0.2.tgz (README.md)",
  }],
  ["cookie-signature@1.0.6", {
    file: "scripts/verified-license-overrides/cookie-signature-1.0.6-README-MIT.txt",
    source: "https://registry.npmjs.org/cookie-signature/-/cookie-signature-1.0.6.tgz (Readme.md)",
  }],
  ["https-proxy-agent@5.0.1", {
    file: "scripts/verified-license-overrides/https-proxy-agent-5.0.1-README-MIT.txt",
    source: "https://registry.npmjs.org/https-proxy-agent/-/https-proxy-agent-5.0.1.tgz (README.md)",
  }],
  ["wouter@3.7.1", {
    file: "scripts/verified-license-overrides/wouter-3.7.1-UNLICENSE.txt",
    source: "https://raw.githubusercontent.com/molefrog/wouter/v3.7.1/LICENSE",
  }],
]);
const tree = JSON.parse(execFileSync("pnpm", ["list", "--prod", "--depth", "Infinity", "--json"], {
  cwd: root,
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
}))[0];
const packages = new Map();

function visit(node) {
  for (const dependency of Object.values(node.dependencies ?? {})) {
    const packageRoot = dependency.path;
    if (!packageRoot || packages.has(packageRoot)) continue;
    packages.set(packageRoot, dependency);
    visit(dependency);
  }
}
visit(tree);

const clientPackageClosurePath = path.resolve(root, ".client-package-closure.json");
let clientPackageRoots = [];
try {
  clientPackageRoots = JSON.parse(readFileSync(clientPackageClosurePath, "utf8"));
  unlinkSync(clientPackageClosurePath);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

function packageLicenseFiles(packageRoot) {
  const realRoot = realpathSync(packageRoot);
  const files = [];
  const licenseName = /^(license|licence|copying|notice|copyright|unlicense)([-_.].*)?$/i;

  function walk(directory, relativeDirectory = "") {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relativeName = path.join(relativeDirectory, entry.name);
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== ".git") walk(file, relativeName);
        continue;
      }
      if (!entry.isFile() || !licenseName.test(entry.name)) continue;
      try {
        const realFile = realpathSync(file);
        if (!realFile.startsWith(realRoot + path.sep) || !statSync(realFile).isFile()) continue;
        const contents = readFileSync(realFile, "utf8").trim();
        if (contents) files.push({ name: relativeName, contents });
      } catch {
        // Missing, unreadable, or non-text candidates are not license evidence.
      }
    }
  }

  walk(packageRoot);
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

const packageRootsByIdentity = new Map();
for (const packageRoot of [...packages.keys(), ...clientPackageRoots]) {
  const manifest = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8"));
  const identity = `${manifest.name}@${manifest.version}`;
  if (packageRootsByIdentity.has(identity)) continue;
  packageRootsByIdentity.set(identity, packageRoot);
}

const records = [...packageRootsByIdentity.values()].map(packageRoot => {
  const manifest = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8"));
  const files = packageLicenseFiles(packageRoot);
  const override = verifiedLicenseOverrides.get(`${manifest.name}@${manifest.version}`);
  if (override && !files.length) {
    const contents = readFileSync(path.resolve(root, override.file), "utf8").trim();
    if (!contents) throw new Error(`Verified upstream license file is empty: ${override.file}`);
    files.push({ name: path.posix.join("verified-upstream", path.posix.basename(override.file)), contents, source: override.source });
  }
  return {
    name: manifest.name,
    version: manifest.version,
    license: typeof manifest.license === "string" ? manifest.license : manifest.license ? JSON.stringify(manifest.license) : "Não declarado no package.json",
    files,
  };
}).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const recordIdentities = new Set(records.map(record => `${record.name}@${record.version}`));
const clientPackageIdentities = clientPackageRoots.map(packageRoot => {
  const manifest = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8"));
  return `${manifest.name}@${manifest.version}`;
});
const missingClientPackages = [...new Set(clientPackageIdentities)].filter(identity => !recordIdentities.has(identity));
if (missingClientPackages.length) {
  throw new Error(`Client bundle packages missing from notices: ${missingClientPackages.join(", ")}`);
}

const sections = [
  "AGROHUB — AVISOS DE LICENÇAS DE TERCEIROS",
  "",
  "Inventário gerado localmente a partir do fechamento de dependências de produção informado pelo pnpm e dos pacotes presentes nos chunks Web produzidos pelo Vite. Inclui pacotes de runtime do servidor e da interface; os itens Web aparecem no bundle client. Não substitui uma análise jurídica nem comprova cobertura de artefatos antigos ou diferentes deste build.",
  "Para cada pacote, o identificador de licença é transcrito do package.json local. Arquivos LICENSE/COPYING/NOTICE/COPYRIGHT/UNLICENSE encontrados dentro do pacote são reproduzidos integralmente abaixo; links simbólicos, node_modules aninhado e .git não são percorridos. Exceções verificadas e restritas a nome/versão são identificadas pela fonte versionada. Sem arquivo ou exceção verificada, o item é marcado como pendente.",
  "",
  "Pacotes no inventário: " + records.length,
  "",
];

for (const record of records) {
  sections.push(
    record.name + "@" + record.version,
    "Licença declarada: " + record.license,
  );
  if (!record.files.length) {
    sections.push("Texto de licença/notices: nenhum arquivo encontrado no pacote; verificação pendente.", "");
    continue;
  }
  for (const file of record.files) {
    sections.push("--- " + file.name + " ---", file.contents, "--- Fim de " + file.name + " ---");
    if (file.source) sections.push("Fonte verificada: " + file.source);
  }
  sections.push("");
}

sections.push(
  "LICENÇA PRÓPRIA DO AGROHUB",
  "O package.json raiz declara MIT, mas o titular do copyright ainda não foi identificado e não existe LICENSE raiz. Não foi criada uma licença própria nem inferido o titular.",
  "",
);

const output = path.resolve(root, process.argv[2] ?? "client/public/THIRD_PARTY_NOTICES.txt");
mkdirSync(path.dirname(output), { recursive: true });
writeFileSync(output, sections.join("\n") + "\n", "utf8");
console.log("Gerado " + path.relative(root, output) + " com " + records.length + " pacotes, incluindo " + new Set(clientPackageIdentities).size + " pares nome/versão do bundle Web.");
