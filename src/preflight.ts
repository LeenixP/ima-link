import type { FileHandle } from "node:fs/promises";
import { formatFor } from "./formats.js";
import { Failure } from "./http.js";

type Format = NonNullable<ReturnType<typeof formatFor>>;
type Result = {
  media_type: number;
  size: number;
  mime: string;
  extension: string;
  duration?: number;
};

function check(condition: unknown): asserts condition {
  if (!condition) throw new Failure("INVALID_FILE", "文件签名、结构或编码与声明的格式不符，或文件不完整。");
}

function active(signal: AbortSignal) {
  if (signal.aborted) throw new Failure("CANCELLED", "文件预检已取消。");
}

// Only positional reads on the caller's handle. Cache adjacent frame headers,
// but skip over media payloads rather than buffering a whole file.
const block = 128 * 1024;
// Concurrent positional reads can race when Windows restores a shared
// handle's seek position. Serialize only the system calls on that handle.
const pending = new WeakMap<FileHandle, Promise<void>>();
async function readAt(
  file: FileHandle,
  buffer: Buffer,
  offset: number,
  length: number,
  position: number,
  signal: AbortSignal,
) {
  const read = () => {
    active(signal);
    return file.read(buffer, offset, length, position);
  };
  if (process.platform !== "win32") return read();
  const previous = pending.get(file) ?? Promise.resolve();
  const operation = previous.then(read);
  const tail = operation.then(
    () => {},
    () => {},
  );
  pending.set(file, tail);
  try {
    return await operation;
  } finally {
    if (pending.get(file) === tail) pending.delete(file);
  }
}
class Source {
  private start = 0;
  private cache = Buffer.alloc(0);
  constructor(
    private file: FileHandle,
    readonly size: number,
    private signal: AbortSignal,
  ) {}

  async read(offset: number, length: number) {
    active(this.signal);
    check(offset >= 0 && length > 0 && length <= block && offset + length <= this.size);
    if (offset < this.start || offset + length > this.start + this.cache.length) {
      this.start = offset;
      this.cache = Buffer.allocUnsafe(Math.min(block, this.size - offset));
      let n = 0;
      while (n < this.cache.length) {
        const { bytesRead } = await readAt(
          this.file,
          this.cache,
          n,
          this.cache.length - n,
          offset + n,
          this.signal,
        );
        active(this.signal);
        check(bytesRead > 0);
        n += bytesRead;
      }
    }
    return this.cache.subarray(offset - this.start, offset - this.start + length);
  }
}

function tag(data: Buffer, offset = 0) {
  return data.toString("latin1", offset, offset + 4);
}

async function textFile(src: Source, html: boolean) {
  const head = await src.read(0, Math.min(src.size, 16));
  check(!["%PDF", "PK\x03\x04", "RIFF", "\x7fELF"].includes(tag(head)));
  const bom = head.length >= 2 ? head.readUInt16BE() : 0;
  const encodings = bom === 0xfffe ? ["utf-16le"] : bom === 0xfeff ? ["utf-16be"] : ["utf-8", "gb18030"];
  for (const encoding of encodings) {
    const decoder = new TextDecoder(encoding, { fatal: true });
    let foundTag = false,
      tail = "";
    try {
      for (let pos = 0; pos < src.size; pos += block) {
        const data = await src.read(pos, Math.min(block, src.size - pos));
        const part = decoder.decode(data, { stream: pos + data.length < src.size });
        check(!/[\p{Cc}]/u.test(part.replace(/[\t\n\r\f]/g, "")));
        if (html && !foundTag) {
          foundTag = /<(?:!doctype\s+html|[a-z][\w:-]*)(?:[\s>]|\/>)/i.test(tail + part);
          tail = part.slice(-64);
        }
      }
      check(!html || foundTag);
      return;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
  }
  check(false);
}

async function pdf(src: Source) {
  check(/^%PDF-\d\.\d/.test((await src.read(0, 8)).toString("latin1")));
  const length = Math.min(src.size, 1024);
  check((await src.read(src.size - length, length)).includes("%%EOF"));
}

// Verify the central directory and the corresponding local records for required
// parts. Never extract archive entries, decompress XML or follow internal paths.
async function zip(src: Source, format: Format) {
  check((await src.read(0, 4)).readUInt32LE() === 0x04034b50);
  const n = Math.min(src.size, 65535 + 22);
  const end = await src.read(src.size - n, n);
  const index = end.lastIndexOf("PK\x05\x06", n - 22, "latin1");
  check(index >= 0 && index + 22 + end.readUInt16LE(index + 20) === n);
  const count = end.readUInt16LE(index + 10);
  check(end.readUInt32LE(index + 4) === 0 && count === end.readUInt16LE(index + 8));
  const start = end.readUInt32LE(index + 16);
  const stop = src.size - n + index;
  check(start + end.readUInt32LE(index + 12) === stop);
  const required = {
    docx: ["[Content_Types].xml", "word/document.xml"],
    pptx: ["[Content_Types].xml", "ppt/presentation.xml"],
    xlsx: ["[Content_Types].xml", "xl/workbook.xml"],
    epub: ["mimetype", "META-INF/container.xml"],
    xmind: ["content.json", "content.xml", "manifest.json", "META-INF/manifest.xml"],
  };
  const parts = required[format.extension as keyof typeof required];
  const entries = new Map<string, Buffer>();
  let pos = start;
  for (let i = 0; i < count; i++) {
    const entry = await src.read(pos, 46);
    check(entry.readUInt32LE() === 0x02014b50);
    const length = entry.readUInt16LE(28);
    const name = (await src.read(pos + 46, length)).toString("latin1");
    if (parts.includes(name)) {
      check(!entries.has(name));
      entries.set(name, entry);
    }
    pos += 46 + length + entry.readUInt16LE(30) + entry.readUInt16LE(32);
    check(pos <= stop);
  }
  check(pos === stop);
  if (format.signature === "XMind") {
    check(
      (entries.has("content.json") && entries.has("manifest.json")) ||
        (entries.has("content.xml") && entries.has("META-INF/manifest.xml")),
    );
  } else check(entries.size === parts.length);
  for (const [name, entry] of entries) {
    const offset = entry.readUInt32LE(42);
    const length = entry.readUInt32LE(20);
    const method = entry.readUInt16LE(10);
    const local = await src.read(offset, 30);
    check(local.readUInt32LE() === 0x04034b50 && local.readUInt16LE(26) === name.length);
    check((await src.read(offset + 30, name.length)).toString("latin1") === name);
    check((method === 0 || method === 8) && local.readUInt16LE(8) === method);
    const flags = entry.readUInt16LE(8);
    check(!(flags & 1) && flags === local.readUInt16LE(6));
    check(length > 0 && entry.readUInt32LE(24) > 0 && (flags & 8 || length === local.readUInt32LE(18)));
    const data = offset + 30 + name.length + local.readUInt16LE(28);
    check(data + length <= start);
    if (name === "mimetype") {
      check(offset === 0 && method === 0 && length === 20);
      check((await src.read(data, length)).toString("latin1") === "application/epub+zip");
    }
  }
}

// Legacy Office files share the CFB magic. Follow the directory FAT chain
// and match a stream entry, not an arbitrary string in an embedded document.
async function compound(src: Source, extension: string) {
  const header = await src.read(0, 512);
  check(header.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1");
  check(header.readUInt16LE(28) === 0xfffe);
  const shift = header.readUInt16LE(30);
  check(shift === 9 || shift === 12);
  const sector = 2 ** shift;
  check(src.size % sector === 0);
  const streams =
    extension === "doc"
      ? ["WordDocument"]
      : extension === "ppt"
        ? ["PowerPoint Document"]
        : ["Workbook", "Book"];
  const fat: number[] = [];
  for (let i = 76; i < 512; i += 4) fat.push(header.readUInt32LE(i));
  let difat = header.readUInt32LE(68);
  const directory = [header.readUInt32LE(48)];
  const visited = new Set(directory);
  async function nextSector(id: number) {
    const table = Math.floor((id * 4) / sector);
    check(table < header.readUInt32LE(44));
    while (table >= fat.length) {
      const page = await src.read((difat + 1) * sector, sector);
      for (let i = 0; i < sector - 4; i += 4) fat.push(page.readUInt32LE(i));
      difat = page.readUInt32LE(sector - 4);
    }
    const page = fat[table];
    check(page !== undefined);
    return (await src.read((page + 1) * sector + ((id * 4) % sector), 4)).readUInt32LE();
  }
  async function entry(index: number) {
    const page = Math.floor((index * 128) / sector);
    check(page < Math.min(4096, src.size / sector));
    while (directory.length <= page) {
      const last = directory.at(-1);
      check(last !== undefined);
      const next = await nextSector(last);
      check(!visited.has(next) && next < src.size / sector - 1);
      visited.add(next);
      directory.push(next);
    }
    const id = directory[page];
    check(id !== undefined);
    return src.read((id + 1) * sector + ((index * 128) % sector), 128);
  }
  const root = await entry(0);
  check(root[66] === 5);
  // Traverse siblings of the root's child, never children of embedded storages.
  const pending = [root.readUInt32LE(76)];
  const seen = new Set<number>();
  while (pending.length) {
    const index = pending.pop();
    if (index === 0xffffffff) continue;
    check(index && !seen.has(index) && seen.size < 4096);
    seen.add(index);
    const item = await entry(index);
    check(item[66] === 1 || item[66] === 2);
    pending.push(item.readUInt32LE(68), item.readUInt32LE(72));
    if (item[66] !== 2) continue;
    const len = item.readUInt16LE(64);
    check(len >= 2 && len <= 64 && len % 2 === 0);
    if (streams.includes(item.toString("utf16le", 0, len - 2))) {
      const bytes = item.readBigUInt64LE(120);
      check(bytes > 0n && bytes <= BigInt(src.size));
      return;
    }
  }
  check(false);
}

async function png(src: Source) {
  const head = await src.read(0, 33);
  check(head.subarray(0, 8).toString("hex") === "89504e470d0a1a0a");
  check(head.readUInt32BE(8) === 13 && tag(head, 12) === "IHDR");
  check(head.readUInt32BE(16) && head.readUInt32BE(20));
  let data = false,
    pos = 33;
  for (let count = 0; pos < src.size; count++) {
    check(count < 65536);
    const chunk = await src.read(pos, 8);
    const size = chunk.readUInt32BE();
    pos += size + 12;
    if (tag(chunk, 4) === "IDAT" && size > 0) data = true;
    if (tag(chunk, 4) === "IEND") {
      check(data && size === 0 && pos === src.size);
      return;
    }
  }
  check(false);
}

async function jpeg(src: Source) {
  check((await src.read(0, 2)).readUInt16BE() === 0xffd8);
  check((await src.read(src.size - 2, 2)).readUInt16BE() === 0xffd9);
  let frame = false,
    pos = 2;
  for (let count = 0; pos < src.size - 2; count++) {
    check(count < 65536);
    const chunk = await src.read(pos, 4);
    check(chunk[0] === 0xff);
    const marker = chunk.readUInt8(1);
    if (marker === 0xff) {
      pos++;
      continue;
    }
    const size = chunk.readUInt16BE(2);
    check(size >= 2 && pos + size + 2 < src.size);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const info = await src.read(pos + 4, 5);
      check(size >= 8 && info.readUInt16BE(1) && info.readUInt16BE(3));
      frame = true;
    }
    pos += size + 2;
    if (marker === 0xda) {
      check(frame && size >= 6 && pos < src.size - 2);
      return;
    }
  }
  check(false);
}

async function* riff(src: Source, kind: "WEBP" | "WAVE") {
  const head = await src.read(0, 12);
  check(tag(head) === "RIFF" && tag(head, 8) === kind && head.readUInt32LE(4) + 8 === src.size);
  let pos = 12;
  for (let count = 0; pos < src.size; count++) {
    check(count < 65536);
    const chunk = await src.read(pos, 8);
    const size = chunk.readUInt32LE(4);
    pos += 8;
    check(pos + size <= src.size);
    yield { name: tag(chunk), pos, size };
    pos += size + (size % 2);
  }
}

async function webp(src: Source) {
  let image = false,
    animated = false;
  for await (const { name, pos, size } of riff(src, "WEBP")) {
    if (name === "VP8X") {
      check(size === 10);
      animated = Boolean((await src.read(pos, 1)).readUInt8() & 2);
    } else if (name === "VP8 ") {
      check(size > 10 && (await src.read(pos + 3, 3)).toString("hex") === "9d012a");
      image = true;
    } else if (name === "VP8L") {
      check(size > 5 && (await src.read(pos, 1))[0] === 0x2f);
      image = true;
    } else if (name === "ANMF") {
      check(animated && size > 24 && ["VP8 ", "VP8L", "ALPH"].includes(tag(await src.read(pos + 16, 4))));
      image = true;
    }
  }
  check(image);
}

async function wave(src: Source) {
  let rate = 0,
    alignment = 0,
    bytes = 0;
  for await (const { name, pos, size } of riff(src, "WAVE")) {
    if (name === "fmt ") {
      check(!rate && size >= 16);
      const fmt = await src.read(pos, Math.min(size, 40));
      let codec = fmt.readUInt16LE();
      if (codec === 0xfffe) {
        check(size >= 40 && fmt.readUInt16LE(16) >= 22);
        check(fmt.subarray(26).toString("hex") === "000000001000800000aa00389b71");
        codec = fmt.readUInt16LE(24);
      }
      // PCM, IEEE float, A-law and mu-law have a fixed number of bytes per sample.
      if (![1, 3, 6, 7].includes(codec))
        throw new Failure("UNKNOWN_DURATION", "此 WAV 编码无法可靠核对时长。");
      const channels = fmt.readUInt16LE(2);
      const bits = fmt.readUInt16LE(14);
      rate = fmt.readUInt32LE(4);
      alignment = fmt.readUInt16LE(12);
      check(rate && alignment && alignment === channels * Math.ceil(bits / 8));
      check(fmt.readUInt32LE(8) === rate * alignment);
    } else if (name === "data") {
      check(alignment && size % alignment === 0);
      bytes += size;
    }
  }
  check(bytes && rate);
  return bytes / alignment / rate;
}

// MPEG Layer III and ADTS carry no reliable file-level duration for VBR.
// Walk frame boundaries and count samples. An ID3 tag alone proves nothing.
const mp3Rates = [44100, 48000, 32000];
const mpeg1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const mpeg2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const aacRates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

function mp3Frame(header: Buffer) {
  const flags = header.readUInt8(1);
  const version = (flags >> 3) & 3;
  check(header[0] === 0xff && (flags & 0xe6) === 0xe2 && version !== 1);
  const index = header.readUInt8(2);
  const baseRate = mp3Rates[(index >> 2) & 3];
  const kbps = (version === 3 ? mpeg1 : mpeg2)[index >> 4];
  check(baseRate && kbps);
  const rate = baseRate / (version === 3 ? 1 : version === 2 ? 2 : 4);
  const samples = version === 3 ? 1152 : 576;
  const size = Math.floor((samples * kbps * 125) / rate) + ((index >> 1) & 1);
  return { rate, samples, size };
}

function aacFrame(header: Buffer) {
  const flags = header.readUInt8(1);
  check(header[0] === 0xff && (flags & 0xf6) === 0xf0);
  const rate = aacRates[(header.readUInt8(2) >> 2) & 15];
  const size = (header.readUIntBE(3, 3) >> 5) & 0x1fff;
  check(rate && size > (flags & 1 ? 7 : 9));
  return { rate, samples: 1024 * (1 + (header.readUInt8(6) & 3)), size };
}

async function frames(src: Source, mp3: boolean) {
  let pos = 0,
    end = src.size;
  if ((await src.read(0, 3)).toString("latin1") === "ID3") {
    const id3 = await src.read(0, 10);
    check(id3.readUInt8(3) >= 2 && id3.readUInt8(3) <= 4);
    for (const byte of id3.subarray(6)) {
      check(byte < 128);
      pos = pos * 128 + byte;
    }
    pos += id3[3] === 4 && id3.readUInt8(5) & 16 ? 20 : 10;
  }
  if (end >= 128 && (await src.read(end - 128, 3)).toString("latin1") === "TAG") end -= 128;
  if (mp3 && end >= 32) {
    const footer = await src.read(end - 32, 32);
    if (footer.toString("latin1", 0, 8) === "APETAGEX") {
      const size = footer.readUInt32LE(12);
      check(size >= 32);
      end -= size + (footer.readUInt32LE(20) >>> 31) * 32;
    }
  }
  let samples = 0,
    rate = 0;
  while (pos < end) {
    const header = await src.read(pos, mp3 ? 4 : 7);
    const frame = mp3 ? mp3Frame(header) : aacFrame(header);
    check(!rate || rate === frame.rate);
    rate = frame.rate;
    samples += frame.samples;
    pos += frame.size;
  }
  check(samples > 0 && pos === end);
  return samples / rate;
}

type Box = { start: number; end: number };
async function* boxes(src: Source, parent: Box) {
  let pos = parent.start;
  for (let count = 0; pos < parent.end; count++) {
    check(count < 8192 && pos + 8 <= parent.end);
    const header = await src.read(pos, 8);
    const size = header.readUInt32BE();
    const start = pos + (size === 1 ? 16 : 8);
    const length = size === 1 ? Number((await src.read(pos + 8, 8)).readBigUInt64BE()) : size;
    const end = size === 0 ? parent.end : pos + length;
    check(start <= end && end <= parent.end);
    yield { name: tag(header, 4), start, end };
    pos = end;
  }
}

async function mediaDuration(src: Source, mdia: Box) {
  let seconds = 0,
    handler = "";
  for await (const { name, start, end } of boxes(src, mdia)) {
    if (name === "hdlr") {
      check(end - start >= 12 && !handler);
      handler = tag(await src.read(start + 8, 4));
      check(handler !== "vide");
    }
    if (name === "mdhd") {
      check(!seconds && end - start >= 20);
      const data = await src.read(start, Math.min(end - start, 32));
      const wide = data[0] === 1;
      check(wide ? data.length >= 32 : data[0] === 0);
      const scale = data.readUInt32BE(wide ? 20 : 12);
      const ticks = wide ? Number(data.readBigUInt64BE(24)) : data.readUInt32BE(16);
      check(scale && ticks && Number.isSafeInteger(ticks) && (wide || ticks !== 0xffffffff));
      seconds = ticks / scale;
    }
  }
  check(handler && (handler !== "soun" || seconds > 0));
  return handler === "soun" ? seconds : 0;
}

async function m4a(src: Source) {
  let brand = false,
    data = false,
    duration = 0;
  for await (const box of boxes(src, { start: 0, end: src.size })) {
    if (box.name === "ftyp") {
      check(box.end - box.start >= 8);
      brand = true;
    }
    if (box.name === "mdat" && box.end > box.start) data = true;
    if (box.name === "moof") throw new Failure("UNKNOWN_DURATION", "分片 M4A 无法可靠核对时长。");
    if (box.name !== "moov") continue;
    for await (const track of boxes(src, box)) {
      if (track.name !== "trak") continue;
      for await (const media of boxes(src, track)) {
        if (media.name === "mdia") duration = Math.max(duration, await mediaDuration(src, media));
      }
    }
  }
  check(brand && data && duration);
  return duration;
}

async function inspect(src: Source, format: Format) {
  switch (format.signature) {
    case "PDF":
      return pdf(src);
    case "CFB":
      return compound(src, format.extension);
    case "XMind":
    case "OOXML":
    case "EPUB":
      return zip(src, format);
    case "text":
    case "HTML":
      return textFile(src, format.signature === "HTML");
    case "PNG":
      return png(src);
    case "JPEG":
      return jpeg(src);
    case "WebP":
      return webp(src);
    case "WAVE":
      return wave(src);
    case "MP3":
    case "ADTS":
      return frames(src, format.signature === "MP3");
    case "M4A":
      return m4a(src);
    default:
      throw new Failure("UNSUPPORTED_MEDIA", "该格式暂不支持预检。");
  }
}

export async function preflight(
  file: FileHandle,
  name: string,
  signal: AbortSignal,
  operation: "upload" | "download" = "upload",
): Promise<Result> {
  active(signal);
  const format = formatFor(name);
  if (!format) throw new Failure("UNSUPPORTED_MEDIA", "不支持该文件扩展名，请使用知识库允许的文件格式。");
  const { media_type, mime, extension, maxBytes, maxDurationSeconds } = format;
  try {
    const before = await file.stat();
    active(signal);
    const { size } = before;
    if (!before.isFile() || !size) throw new Failure("INVALID_FILE", "只能上传非空普通文件。");
    if (operation === "upload" && size > maxBytes)
      throw new Failure("FILE_TOO_LARGE", "文件超过该格式的大小限制。", { maxBytes });
    const duration = await inspect(new Source(file, size, signal), format);
    const after = await file.stat();
    active(signal);
    if (size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
      throw new Failure("FILE_CHANGED", "预检期间文件发生变化，请重新选择文件。");
    const result: Result = { media_type, size, mime, extension };
    if (maxDurationSeconds !== undefined) {
      check(typeof duration === "number" && Number.isFinite(duration) && duration > 0);
      if (operation === "upload" && duration > maxDurationSeconds)
        throw new Failure("AUDIO_TOO_LONG", "音频时长超过 2 小时。", { maxDurationSeconds });
      result.duration = duration;
    }
    return result;
  } catch (error) {
    active(signal);
    if (error instanceof Failure) throw error;
    throw new Failure("FILE_READ_FAILED", "无法读取已打开的文件。");
  }
}
