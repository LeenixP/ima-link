import { constants } from "node:fs";
import {
  lstat,
  open,
  opendir,
  realpath,
  unlink,
  link,
  mkdtemp,
  rm,
  rmdir,
  type FileHandle,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { type Api, Failure } from "./http.js";

function denied(): never {
  throw new Failure(
    "PATH_DENIED",
    "请使用已授权的独立目录和普通文件，禁止隐藏文件、链接、特殊名称和路径穿越。",
  );
}
export function fileName(name: string) {
  if (
    !name ||
    name.length > 240 ||
    /[<>:"/\\|?*\p{Cc}\u202a-\u202e\u2066-\u2069]|^[. ]|[. ]$/u.test(name) ||
    /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\.|$)/i.test(name) ||
    /(?:^|[-_. ])(?:id_rsa|id_ed25519|known_hosts|authorized_keys|passwords?|secrets?|credentials?|private[_-]?key|api[_-]?key|tokens?|cookies?)(?:$|[-_. ])/i.test(
      name,
    )
  )
    denied();
  return name;
}

async function rootPath(root: string) {
  if (!root || !isAbsolute(root) || /^[/\\]{2}/.test(root)) denied();
  const path = resolve(root);
  if (path === parse(path).root) denied();
  const actual = await realpath(path).catch(denied);
  if (relative(path, actual) !== "") {
    // Windows TEMP can contain an NTFS 8.3 alias (e.g. RUNNER~1).
    // Only allow expansion of aliases in the explicitly configured root,
    // never a junction, a changed volume, or an alias inside a user path.
    if (process.platform !== "win32") denied();
    const parts = path.split(sep);
    const expanded = actual.split(sep);
    if (parts.length !== expanded.length || parts[0] !== expanded[0]) denied();
    let prefix = parse(path).root;
    for (const [index, part] of parts.entries()) {
      if (index === 0) continue;
      if (
        part.toLowerCase() !== expanded[index]?.toLowerCase() &&
        !/^[^~.]{1,6}~\d{1,6}(?:\.[^.]{1,3})?$/u.test(part)
      )
        denied();
      prefix = join(prefix, part);
      const stat = await lstat(prefix).catch(denied);
      if (!stat.isDirectory() || stat.isSymbolicLink()) denied();
    }
  }
  if (!(await lstat(path).catch(denied)).isDirectory()) denied();
  for (const reserved of [homedir(), tmpdir()]) {
    if (
      !relative(path, resolve(reserved)) ||
      !relative(actual, await realpath(reserved).catch(() => resolve(reserved)))
    )
      denied();
  }
  return actual;
}

async function inputPath(api: Api, path: string, dir = false) {
  if (!api.cfg.writable || !api.cfg.uploadRoot)
    throw new Failure("LOCAL_READ_DISABLED", "未授权本地文件读取。");
  if (/^[/\\]{2}|(?:^|[/\\])\.\.(?:[/\\]|$)|^[A-Za-z]:(?![/\\])/.test(path)) denied();
  const root = await rootPath(api.cfg.uploadRoot);
  const configured = resolve(api.cfg.uploadRoot);
  const supplied = resolve(configured, path);
  // Directory listings return canonical paths even for an 8.3 configured root.
  const outside = (value: string) => isAbsolute(value) || value === ".." || value.startsWith(".." + sep);
  const fromConfig = relative(configured, supplied);
  const rel = outside(fromConfig) ? relative(root, supplied) : fromConfig;
  if (outside(rel) || (!rel && !dir)) denied();
  let current = root;
  if (rel)
    for (const part of rel.split(sep)) {
      current = join(current, fileName(part));
      if ((await lstat(current).catch(denied)).isSymbolicLink()) denied();
    }
  if (relative(current, await realpath(current).catch(denied)) !== "") denied();
  return current;
}

export async function openInput(api: Api, path: string) {
  const safe = await inputPath(api, path);
  const before = await lstat(safe, { bigint: true }).catch(denied);
  if (!before.isFile() || before.nlink !== 1n) denied();
  const file = await open(
    safe,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  ).catch(denied);
  try {
    const stat = await file.stat({ bigint: true });
    if (
      !stat.isFile() ||
      stat.nlink !== 1n ||
      before.ino !== stat.ino ||
      (await inputPath(api, path)) !== safe
    )
      denied();
    if (before.dev !== stat.dev) {
      // Windows Node 22 may omit the volume serial in lstat. Compare the
      // volume and file ID of a second handle after rechecking containment.
      if (process.platform !== "win32" || before.dev !== 0n) denied();
      const again = await open(safe, "r").catch(denied);
      try {
        const check = await again.stat({ bigint: true });
        if (check.dev !== stat.dev || check.ino !== stat.ino || check.nlink !== 1n) denied();
      } finally {
        await again.close();
      }
    }
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}
export async function listInputs(api: Api, directory: string) {
  const dir = await inputPath(api, directory, true);
  const files: string[] = [];
  for await (const entry of await opendir(dir)) {
    api.signal.throwIfAborted();
    if (entry.isFile() && !entry.name.startsWith(".")) files.push(join(dir, fileName(entry.name)));
    if (files.length > 100) throw new Failure("FILE_LIMIT", "单次最多列出 100 个文件，请拆分目录。");
  }
  return files.sort();
}

export async function temporary<T extends object>(run: (file: FileHandle) => Promise<T>, root = tmpdir()) {
  const dir = await mkdtemp(join(root, ".ima-link-"));
  let result: T | undefined;
  let cleanup_failed = false;
  try {
    const file = await open(join(dir, "payload"), "wx+", 0o600);
    try {
      result = await run(file);
    } finally {
      await file.close().catch(() => {
        cleanup_failed = true;
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {
      cleanup_failed = true;
    });
  }
  return cleanup_failed ? { ...result, cleanup_failed: true } : result;
}

// Stage on the destination filesystem. A hard link publishes the completed file
// atomically without ever following or replacing an existing destination.
export async function saveOutput<T>(api: Api, name: string, write: (file: FileHandle) => Promise<T>) {
  if (!api.cfg.writable || !api.cfg.downloadRoot) throw new Failure("DOWNLOAD_DISABLED", "未授权下载目录。");
  const root = await rootPath(api.cfg.downloadRoot);
  const output = join(root, fileName(name));
  if (basename(output) !== name) denied();
  const dir = await mkdtemp(join(root, ".ima-link-"));
  const stage = join(dir, "partial");
  let cleanup_failed = false;
  let result: T;
  try {
    const file = await open(stage, "wx+", 0o600);
    try {
      result = await write(file);
      await file.sync();
    } finally {
      await file.close();
    }
    api.signal.throwIfAborted();
    if ((await rootPath(api.cfg.downloadRoot)) !== root || relative(stage, await realpath(stage)) !== "")
      denied();
    await link(stage, output).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") throw new Failure("FILE_EXISTS", "同名文件已存在，未覆盖。");
      throw new Failure("SAVE_FAILED", "当前目录不支持安全保存，请检查文件系统和权限。");
    });
  } finally {
    await unlink(stage).catch(() => {
      cleanup_failed = true;
    });
    await rmdir(dir).catch(() => {
      cleanup_failed = true;
    });
  }
  return {
    path: join(resolve(api.cfg.downloadRoot), name),
    ...result,
    ...(cleanup_failed ? { cleanup_failed: true } : {}),
  };
}
