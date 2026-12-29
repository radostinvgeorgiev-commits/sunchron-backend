import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { extname } from "node:path";
import { createTwoFilesPatch } from "diff";
import {
  getCodeWorkspaceBase,
  getCodeWorkspaceTree,
  getFileContent,
} from "./githubService.js";
import { isCodeWorkspaceSourceFile } from "./codexAgentService.js";

const MAX_REVIEW_FILE_BYTES = 100_000;

export async function loadCodeWorkspaceSource(repository, accessToken) {
  const readOptions = { accessToken };
  const baseSha = await getCodeWorkspaceBase(repository, readOptions);
  const tree = await getCodeWorkspaceTree(repository, baseSha, readOptions);
  const entries = new Map(tree.map((entry) => [entry.path, entry]));
  const contents = new Map();

  async function read(path) {
    if (!contents.has(path)) {
      contents.set(
        path,
        getFileContent(path, repository, baseSha, readOptions),
      );
    }
    return (await contents.get(path)).content;
  }

  return {
    baseSha,
    sourceFiles: tree
      .filter(
        ({ path, mode, size }) =>
          ["100644", "100755"].includes(mode) &&
          isCodeWorkspaceSourceFile(path, size),
      )
      .map(({ path, size }) => ({ path, bytes: size })),
    read,
    async original(path) {
      const parts = path.split("/");
      let ancestor = "";
      for (const part of parts.slice(0, -1)) {
        ancestor = ancestor ? `${ancestor}/${part}` : part;
        if (entries.has(ancestor) && entries.get(ancestor).type !== "tree") {
          throw new Error("Пътят пресича файл или връзка.");
        }
      }

      const entry = entries.get(path);
      if (!entry) return null;
      if (entry.mode !== "100644" || entry.size > MAX_REVIEW_FILE_BYTES) {
        throw new Error("Файлът изисква преглед извън работния екран.");
      }
      const content = await read(path);
      if (content.includes("\0") || Buffer.byteLength(content) !== entry.size) {
        throw new Error("Файлът не е обикновен UTF-8 текст.");
      }
      return content;
    },
  };
}

function nodeSyntaxCheck(content, type) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--check", `--input-type=${type}`], {
      env: {},
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 5_000,
      killSignal: "SIGKILL",
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === null) reject(new Error("Проверката прекъсна."));
      else resolve(code === 0);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(content);
  });
}

async function checkSyntax({ path, content }, jsType) {
  const extension = extname(path);
  if (extension === ".json") {
    try {
      JSON.parse(content);
      return { status: "passed", name: "JSON синтаксис" };
    } catch {
      return { status: "failed", name: "JSON синтаксис" };
    }
  }
  if ([".js", ".mjs", ".cjs"].includes(extension)) {
    const type = { ".js": jsType, ".mjs": "module", ".cjs": "commonjs" }[
      extension
    ];
    const valid = await nodeSyntaxCheck(content, type);
    return {
      status: valid ? "passed" : "failed",
      name: "JavaScript синтаксис",
    };
  }
  return {
    status: "skipped",
    name: "Няма автоматична проверка за този тип файл",
  };
}

export async function reviewCodeWorkspaceChanges(changes, source, originals) {
  const packageChange = changes.find(({ path }) => path === "package.json");
  const packageContent =
    packageChange?.content ?? (await source.original("package.json"));
  let jsType = "commonjs";
  try {
    if (JSON.parse(packageContent)?.type === "module") jsType = "module";
  } catch {
    // A proposed invalid package.json has its own failed check.
  }

  const reviews = [];
  for (const { path, content, reason } of changes) {
    const original = originals.get(path);
    if (original === content) continue;
    const diff = createTwoFilesPatch(
      original === null ? "/dev/null" : `a/${path}`,
      `b/${path}`,
      original ?? "",
      content,
      undefined,
      undefined,
      { timeout: 1_000 },
    );
    if (!diff)
      throw new Error(
        "Промяната не може да бъде показана в рамките на прегледа.",
      );
    reviews.push({
      path,
      reason,
      diff,
      check: await checkSyntax({ path, content }, jsType),
    });
  }
  return reviews;
}

// One explicit, commit-pinned syntax check using the existing parser only.
// No project execution, model, checkout, dependency install or remote write.
const SYNTAX_PATH = /^(?:(?:src|public|tests|services|scripts)\/[A-Za-z0-9_./-]+|server\.js|package\.json)$/u;
const SENSITIVE_PATH = /(?:secret|credential|password|passphrase|token|api[-_]?key|access[-_]?key|private[-_]?key|keypair|service[-_]?account|vault|\.env|\.npmrc|\.pem|\.key|\.p12|\.pfx|\.jks|\.keystore|\.ssh|\.aws)/iu;
export class CodeSyntaxError extends Error {
  constructor(code, status=400) {
    super(code === "CODE_SYNTAX_FILE_MISMATCH" ? "GitHub не върна точния файл." : code === "CODE_SYNTAX_UNAVAILABLE" ? "Проверката не е потвърдена." : "Избери разрешен текстов JS или JSON файл.");
    this.code=code; this.status=status;
  }
}
function allowedSyntaxPath(path) {
  return typeof path==="string" && path.length<=240 && SYNTAX_PATH.test(path) &&
    !path.includes("..") && !SENSITIVE_PATH.test(path) && !path.split("/").some(part=>!part||part.startsWith(".")) &&
    [".js",".mjs",".cjs",".json"].includes(extname(path)) && isCodeWorkspaceSourceFile(path,0);
}
export async function checkCodeWorkspaceSyntax({ repository, path, accessToken, authorize }, {
  getBase=getCodeWorkspaceBase, getTree=getCodeWorkspaceTree, getFile=getFileContent,
  now=()=>new Date(),
}={}) {
  if(!allowedSyntaxPath(path)||typeof authorize!=="function"||typeof accessToken!=="string"||!accessToken)throw new CodeSyntaxError("CODE_SYNTAX_FILE_NOT_ALLOWED");
  await authorize();
  const options={accessToken,requireAuthenticated:true};
  const baseSha=await getBase(repository,options);
  if(typeof baseSha!=="string"||!/^[a-f0-9]{40}$/u.test(baseSha))throw new CodeSyntaxError("CODE_SYNTAX_FILE_MISMATCH",502);
  const tree=await getTree(repository,baseSha,options);
  if(!Array.isArray(tree))throw new CodeSyntaxError("CODE_SYNTAX_FILE_MISMATCH",502);
  const entries=new Map();
  for(const entry of tree){if(!entry||typeof entry.path!=="string"||entries.has(entry.path))throw new CodeSyntaxError("CODE_SYNTAX_FILE_MISMATCH",502);entries.set(entry.path,entry);}
  async function exactFile(name) {
    let ancestor="";
    for(const part of name.split("/").slice(0,-1)){ancestor=ancestor?ancestor+"/"+part:part;if(entries.get(ancestor)?.type!=="tree")throw new CodeSyntaxError("CODE_SYNTAX_FILE_NOT_ALLOWED");}
    const e=entries.get(name);
    if(!e||e.type!=="blob"||e.mode!=="100644"||!Number.isInteger(e.size)||e.size<0||e.size>MAX_REVIEW_FILE_BYTES||typeof e.sha!=="string"||!/^[a-f0-9]{40}$/u.test(e.sha)||!isCodeWorkspaceSourceFile(name,e.size))throw new CodeSyntaxError("CODE_SYNTAX_FILE_NOT_ALLOWED");
    const f=await getFile(name,repository,baseSha,options);
    if(f.path!==name||f.sha!==e.sha||f.size!==e.size||typeof f.content!=="string"||f.content.includes("\0")||f.content.includes("\uFFFD")||Buffer.byteLength(f.content)!==e.size)throw new CodeSyntaxError("CODE_SYNTAX_FILE_MISMATCH",502);
    const bytes=Buffer.from(f.content,"utf8");
    const blobSha=createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if(blobSha!==e.sha)throw new CodeSyntaxError("CODE_SYNTAX_FILE_MISMATCH",502);
    return {content:f.content,blobSha,contentSha256:createHash("sha256").update(bytes).digest("hex")};
  }
  const f=await exactFile(path);
  let jsType="commonjs", packageBlobSha=null;
  if(extname(path)===".js"){
    // Root package determines JS module mode; don't guess nested packages.
    let ancestor="";
    for(const part of path.split("/").slice(0,-1)){ancestor=ancestor?ancestor+"/"+part:part;if(entries.has(ancestor+"/package.json"))throw new CodeSyntaxError("CODE_SYNTAX_FILE_NOT_ALLOWED");}
    if(entries.has("package.json")){
      const pkg=await exactFile("package.json");packageBlobSha=pkg.blobSha;
      try{const parsed=JSON.parse(pkg.content); if(!parsed||typeof parsed!=="object"||Array.isArray(parsed)||![undefined,"commonjs","module"].includes(parsed.type))throw Error(); jsType=parsed.type==="module"?"module":"commonjs";}catch{throw new CodeSyntaxError("CODE_SYNTAX_UNAVAILABLE",503);}
    } else throw new CodeSyntaxError("CODE_SYNTAX_UNAVAILABLE",503);
  }
  await authorize();
  let check;try{check=await checkSyntax({path,content:f.content},jsType);}catch{throw new CodeSyntaxError("CODE_SYNTAX_UNAVAILABLE",503);}
  await authorize();
  return {repository,baseSha,path,blobSha:f.blobSha,contentSha256:f.contentSha256,
    packageBlobSha,mode:extname(path)===".json"?"json":extname(path)===".mjs"?"module":extname(path)===".cjs"?"commonjs":jsType,
    verdict:check.status,validation:"syntax-only",checkedAt:now().toISOString()};
}
