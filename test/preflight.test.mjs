import assert from "node:assert/strict";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { crc32 } from "node:zlib";
import { formatFor, formats, typeName } from "../dist/formats.js";
import { Failure } from "../dist/http.js";
import { preflight } from "../dist/preflight.js";

const signal = new AbortController().signal;
const hex = (s) => Buffer.from(s, "hex");
const cat = (...parts) => Buffer.concat(parts.map((v) => (Buffer.isBuffer(v) ? v : Buffer.from(v))));
const zero = (n) => Buffer.alloc(n);

async function sample(data, run) {
  const dir = await mkdtemp(join(tmpdir(), "ima-预检 "));
  try {
    const file = await open(join(dir, "合成 样本"), "wx+");
    try {
      await file.writeFile(data);
      return await run(file);
    } finally {
      await file.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function inspect(ext, data) {
  return sample(data, (file) => preflight(file, "样本." + ext, signal));
}

function failure(code) {
  return (error) => error instanceof Failure && error.code === code;
}

// Minimal synthetic container records for structural tests, not full documents.
function archive(files) {
  const local = [],
    directory = [];
  let offset = 0;
  for (const [name, source] of Object.entries(files)) {
    const bytes = Buffer.from(source);
    const header = zero(30);
    header.write("PK\x03\x04");
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    const entry = zero(46);
    entry.write("PK\x01\x02");
    header.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    local.push(cat(header, name, bytes));
    directory.push(cat(entry, name));
    offset += 30 + name.length + bytes.length;
  }
  const end = zero(22);
  end.write("PK\x05\x06");
  end.writeUInt16LE(local.length, 8);
  end.writeUInt16LE(local.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return cat(...local, ...directory, end);
}

function compound(name) {
  const file = zero(512 * 11);
  hex("d0cf11e0a1b11ae1").copy(file);
  file.writeUInt16LE(3, 26);
  file.writeUInt16LE(0xfffe, 28);
  file.writeUInt16LE(9, 30);
  file.writeUInt16LE(6, 32);
  file.writeUInt32LE(1, 44);
  file.writeUInt32LE(1, 48);
  file.writeUInt32LE(4096, 56);
  file.fill(0xff, 80, 1024);
  file.writeUInt32LE(0xfffffffd, 512);
  file.writeUInt32LE(0xfffffffe, 516);
  for (let i = 2; i < 10; i++) file.writeUInt32LE(i === 9 ? 0xfffffffe : i + 1, 512 + i * 4);
  file.write("Root Entry", 1024, "utf16le");
  file.writeUInt16LE(22, 1024 + 64);
  file[1024 + 66] = 5;
  file.writeUInt32LE(1, 1024 + 76);
  file.write(name, 1152, "utf16le");
  file.writeUInt16LE((name.length + 1) * 2, 1152 + 64);
  file[1152 + 66] = 2;
  file.fill(0xff, 1152 + 68, 1152 + 80);
  file.writeUInt32LE(2, 1152 + 116);
  file.writeUInt32LE(4096, 1152 + 120);
  return file;
}

function wav() {
  const head = cat("RIFF", zero(4), "WAVEJUNK", hex("010000000000"), "fmt ", zero(20), "data", zero(4));
  const data = zero(16000);
  head.writeUInt32LE(head.length + data.length - 8, 4);
  head.writeUInt32LE(16, 26);
  head.writeUInt16LE(1, 30);
  head.writeUInt16LE(1, 32);
  head.writeUInt32LE(8000, 34);
  head.writeUInt32LE(16000, 38);
  head.writeUInt16LE(2, 42);
  head.writeUInt16LE(16, 44);
  head.writeUInt32LE(data.length, 50);
  return cat(head, data);
}

function box(name, ...parts) {
  const bytes = cat(zero(4), name, ...parts);
  bytes.writeUInt32BE(bytes.length);
  return bytes;
}

function m4a(ticks, kind = "soun", version = 0) {
  const mdhd = zero(version ? 36 : 24);
  mdhd[0] = version;
  mdhd.writeUInt32BE(48000, version ? 20 : 12);
  if (version) mdhd.writeBigUInt64BE(BigInt(ticks), 24);
  else mdhd.writeUInt32BE(ticks, 16);
  const mdia = box("mdia", box("mdhd", mdhd), box("hdlr", zero(8), kind, zero(12)));
  return cat(box("ftyp", "M4A ", zero(4), "isom"), box("mdat", zero(12)), box("moov", box("trak", mdia)));
}

const aac = hex("fff1508001bffc211004608c1c");
const mp3 = cat(hex("fffb9000"), zero(413));
const id3 = cat("ID3", hex("04000000000003"), "abc");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const jpg = hex("ffd8ffc0000b080001000101011100ffda0008010100003f002bffd9");
const webp = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
const pdf = "%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n";
const office = (name) => archive({ "[Content_Types].xml": "<Types/>", [name]: "<root/>" });

const samples = {
  pdf: [1, 200, pdf],
  doc: [3, 200, compound("WordDocument")],
  docx: [3, 200, office("word/document.xml")],
  ppt: [4, 200, compound("PowerPoint Document")],
  pptx: [4, 200, office("ppt/presentation.xml")],
  xls: [5, 10, compound("Workbook")],
  xlsx: [5, 10, office("xl/workbook.xml")],
  csv: [5, 10, "\ufeff名称,值\r\n测试,1\r\n"],
  md: [7, 10, "# 标题\n\n测试"],
  markdown: [7, 10, "中文\n"],
  png: [9, 30, png],
  jpg: [9, 30, jpg],
  jpeg: [9, 30, jpg],
  webp: [9, 30, webp],
  txt: [13, 10, "文本 😀"],
  xmind: [14, 10, archive({ "content.json": "[]", "manifest.json": "{}" })],
  mp3: [15, 200, cat(id3, mp3, mp3, "TAG", zero(125)), 2304 / 44100],
  m4a: [15, 200, m4a(96000), 2],
  wav: [15, 200, wav(), 1],
  aac: [15, 200, cat(aac, aac), 2048 / 44100],
  html: [20, 10, "<!doctype html><html><body>内容</body></html>"],
  epub: [21, 50, archive({ mimetype: "application/epub+zip", "META-INF/container.xml": "<container/>" })],
};

test("注册表可序列化，读取枚举与允许上传的格式分开", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(formats)), formats);
  assert.deepEqual(formats.map((f) => f.extension).sort(), Object.keys(samples).sort());
  assert.equal(new Set(formats.map((f) => f.media_type)).size, 11);
  for (const id of [0, 2, 6, 11, 12, 16, 17, 18, 19, 98, 99]) {
    assert.notEqual(typeName(id), typeName(123456));
    assert.equal(
      formats.some((f) => f.media_type === id),
      false,
    );
  }
  assert.equal(typeName(11), "笔记");
  assert.equal(typeName(15), "录音");
  assert.equal(typeName(123456), "其他媒体");
  assert.equal(formatFor("音频.M4A").mime, "audio/x-m4a");
  assert.equal(formatFor("x.xmind").mime, "application/x-xmind");
  assert.equal(formatFor("表.csv").mime, "text/csv");
  for (const name of ["a.mp4", "a.mhtml", "a.zip", "x.pdf.exe", "x.txt ", "txt", "", "a.constructor"]) {
    assert.equal(formatFor(name), undefined);
  }
});

for (const [ext, [media_type, mib, data, duration]] of Object.entries(samples)) {
  test("按签名和结构预检 ." + ext, async () => {
    const info = formatFor("多.级.路径/检测." + ext.toUpperCase());
    assert.equal(info.maxBytes, mib * 1024 ** 2);
    assert.equal(info.maxDurationSeconds, media_type === 15 ? 7200 : undefined);
    assert.equal(info.name, typeName(media_type));
    assert.deepEqual(await inspect(ext.toUpperCase(), data), {
      media_type,
      size: Buffer.byteLength(data),
      mime: info.mime,
      extension: ext,
      ...(duration ? { duration } : {}),
    });
    await assert.rejects(inspect(ext, zero(128)), failure("INVALID_FILE"));
  });
}

test("拒绝空文件、未知后缀、跨格式改名和截断", async () => {
  await assert.rejects(inspect("mp4", m4a(48000)), failure("UNSUPPORTED_MEDIA"));
  await assert.rejects(inspect("md", ""), failure("INVALID_FILE"));
  for (const [ext, data] of [
    ["pdf", "%PDF-1.7"],
    ["txt", pdf],
    ["txt", jpg],
    ["html", "纯文本"],
    ["csv", cat("ok", zero(1))],
    ["png", webp],
    ["jpg", png],
    ["jpeg", jpg.subarray(0, -2)],
    ["png", png.subarray(0, -1)],
    ["webp", wav()],
    ["wav", webp],
    ["webp", webp.subarray(0, -2)],
    ["xls", compound("WordDocument")],
    ["ppt", compound("Workbook")],
    ["xlsx", office("word/document.xml")],
    ["epub", archive({ mimetype: "application/epub+zip" })],
    ["xmind", archive({ "other.txt": "content.json" })],
    ["docx", archive({ "word/document.xml": "x" })],
    ["mp3", id3],
    ["aac", mp3],
    ["mp3", aac],
    ["m4a", m4a(48000, "vide")],
    ["m4a", box("ftyp", "isom", zero(4))],
    ["wav", wav().subarray(0, -1)],
    ["aac", aac.subarray(0, -1)],
    ["mp3", mp3.subarray(0, -1)],
  ])
    await assert.rejects(inspect(ext, data), failure("INVALID_FILE"), ext);
});

test("不能用伪造的 ZIP 中央目录替换缺失的本地条目，不能进入循环 FAT", async () => {
  const badZip = office("word/document.xml");
  badZip[badZip.indexOf("word/document.xml")] = 0x61;
  await assert.rejects(inspect("docx", badZip), failure("INVALID_FILE"));
  const loop = compound("Other");
  loop.writeUInt32LE(4, 1152 + 68);
  loop.writeUInt32LE(1, 516);
  await assert.rejects(inspect("doc", loop), failure("INVALID_FILE"));
  assert.equal((await inspect("xls", compound("Book"))).media_type, 5);
  const legacy = archive({ "content.xml": "<root/>", "META-INF/manifest.xml": "<manifest/>" });
  assert.equal((await inspect("xmind", legacy)).media_type, 14);
});

test("旧版 Word 中嵌入的 Excel 流不能被识别为独立工作簿", async () => {
  const nested = compound("WordDocument");
  nested.writeUInt32LE(2, 1152 + 72);
  nested[1280 + 66] = 1;
  nested.fill(0xff, 1280 + 68, 1280 + 76);
  nested.writeUInt32LE(3, 1280 + 76);
  compound("Workbook").copy(nested, 1408, 1152, 1280);
  assert.equal((await inspect("doc", nested)).media_type, 3);
  await assert.rejects(inspect("xls", nested), failure("INVALID_FILE"));
});

test("兼容 UTF-16 BOM、GBK 和连续块之间的 UTF-8，多块尾部二进制仍拒绝", async () => {
  const text = "a".repeat(128 * 1024 - 1) + "中文";
  for (const data of [text, Buffer.from("\ufeff表格,内容", "utf16le"), hex("d6d0cec4")])
    assert.equal((await inspect("csv", data)).media_type, 5);
  await assert.rejects(inspect("md", cat(text, zero(1))), failure("INVALID_FILE"));
});

test("变码率 MP3 和跨缓存 ADTS 根据每帧采样计算，非按文件大小推算", async () => {
  const vbr = cat(mp3, hex("fffba000"), zero(518));
  assert.equal((await inspect("mp3", vbr)).duration, 2304 / 44100);
  const frames = Buffer.alloc(12000 * aac.length, aac);
  assert.equal((await inspect("aac", cat(id3, frames))).duration, (12000 * 1024) / 44100);
  const damaged = wav();
  damaged.writeUInt32LE(16001, 38);
  await assert.rejects(inspect("wav", damaged), failure("INVALID_FILE"));
  const compressed = wav();
  compressed.writeUInt16LE(17, 30);
  await assert.rejects(inspect("wav", compressed), failure("UNKNOWN_DURATION"));
});

test("M4A 支持 32/64 位时长，2 小时可通过，多一个采样拒绝", async () => {
  for (const version of [0, 1]) {
    assert.equal((await inspect("m4a", m4a(7200 * 48000, "soun", version))).duration, 7200);
    await assert.rejects(inspect("m4a", m4a(7200 * 48000 + 1, "soun", version)), failure("AUDIO_TOO_LONG"));
  }
  await assert.rejects(inspect("m4a", cat(m4a(100), box("moof"))), failure("UNKNOWN_DURATION"));
});

test("大小限制包含上界，超限先于实际内容读取", async () => {
  const max = 10 * 1024 ** 2;
  await sample(Buffer.alloc(max, 0x61), async (file) => {
    assert.equal((await preflight(file, "边界.txt", signal)).size, max);
    await file.truncate(max + 1);
    await assert.rejects(preflight(file, "边界.txt", signal), failure("FILE_TOO_LARGE"));
  });
});

test("定位读取保留原始文件位置，不按名称重新打开文件，也不关闭调用者的句柄", async () => {
  await sample("测试", async (file) => {
    const pos = (await file.stat()).size;
    await file.write("abc", pos);
    let outstanding = 0;
    let peak = 0;
    const read = file.read.bind(file);
    file.read = async (...args) => {
      outstanding++;
      peak = Math.max(peak, outstanding);
      await new Promise((resolve) => setImmediate(resolve));
      try {
        return await read(...args);
      } finally {
        outstanding--;
      }
    };
    const results = await Promise.all(
      ["未创建的名字.txt", "未创建的名字.md"].map((name) => preflight(file, name, signal)),
    );
    assert.deepEqual(
      results.map((r) => r.media_type),
      [13, 7],
    );
    const next = await file.read(zero(3), 0, 3, null);
    assert.equal(outstanding, 0);
    if (process.platform === "win32") assert.equal(peak, 1, "同一 Windows 文件句柄不能交错恢复读位置");
    assert.equal(next.bytesRead, 3);
    assert.equal(next.buffer.toString(), "abc");
  });
});

test("预检前及读取中取消，无路径、异常原文或取消原因泄漏", async () => {
  const controller = new AbortController();
  const reason = "synthetic-sensitive-marker";
  const safe = (code) => (error) =>
    failure(code)(error) && !error.message.includes(reason) && !JSON.stringify(error).includes(reason);
  await sample("text", async (file) => {
    await assert.rejects(preflight(file, reason + ".txt", AbortSignal.abort(reason)), safe("CANCELLED"));
    const read = file.read.bind(file);
    file.read = async (...args) => {
      const result = await read(...args);
      controller.abort(reason);
      return result;
    };
    await assert.rejects(preflight(file, reason + ".txt", controller.signal), safe("CANCELLED"));
    file.read = async () => {
      throw new Error(reason);
    };
    await assert.rejects(preflight(file, reason + ".txt", signal), safe("FILE_READ_FAILED"));
  });
});

test("检测预检过程中的文件变化和短读", async () => {
  await sample("123456", async (file) => {
    const read = file.read.bind(file);
    file.read = async (buffer, offset, _length, position) => {
      const result = await read(buffer, offset, 1, position);
      if (position === 5) await file.truncate(3);
      return result;
    };
    await assert.rejects(preflight(file, "a.txt", signal), failure("FILE_CHANGED"));
  });
});
