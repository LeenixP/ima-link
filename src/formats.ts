// ima-skills 1.1.11, knowledge-base/scripts/preflight-check.cjs and references/api.md.
// A media type returned by a read endpoint need not be a legal file upload.
const names = new Map<number, string>([
  [0, "未知媒体"],
  [1, "PDF"],
  [2, "网页"],
  [3, "Word"],
  [4, "PPT"],
  [5, "Excel"],
  [6, "微信文章"],
  [7, "Markdown"],
  [9, "图片"],
  [11, "笔记"],
  [12, "AI 会话"],
  [13, "TXT"],
  [14, "XMind"],
  [15, "录音"],
  [16, "视频解析"],
  [17, "对话"],
  [18, "视频"],
  [19, "播客"],
  [20, "HTML"],
  [21, "EPUB"],
  [98, "代码"],
  [99, "文件夹"],
]);

export function typeName(type: number): string {
  return names.get(type) ?? "其他媒体";
}

const office = "application/vnd.openxmlformats-officedocument.";
const entries = [
  // media_type, extension, canonical create_media MIME, MiB, preflight signature
  [1, "pdf", "application/pdf", 200, "PDF"],
  [3, "doc", "application/msword", 200, "CFB"],
  [3, "docx", office + "wordprocessingml.document", 200, "OOXML"],
  [4, "ppt", "application/vnd.ms-powerpoint", 200, "CFB"],
  [4, "pptx", office + "presentationml.presentation", 200, "OOXML"],
  [5, "xls", "application/vnd.ms-excel", 10, "CFB"],
  [5, "xlsx", office + "spreadsheetml.sheet", 10, "OOXML"],
  [5, "csv", "text/csv", 10, "text"],
  [7, "md", "text/markdown", 10, "text"],
  [7, "markdown", "text/markdown", 10, "text"],
  [9, "png", "image/png", 30, "PNG"],
  [9, "jpg", "image/jpeg", 30, "JPEG"],
  [9, "jpeg", "image/jpeg", 30, "JPEG"],
  [9, "webp", "image/webp", 30, "WebP"],
  [13, "txt", "text/plain", 10, "text"],
  [14, "xmind", "application/x-xmind", 10, "XMind"],
  [15, "mp3", "audio/mpeg", 200, "MP3"],
  [15, "m4a", "audio/x-m4a", 200, "M4A"],
  [15, "wav", "audio/wav", 200, "WAVE"],
  [15, "aac", "audio/aac", 200, "ADTS"],
  [20, "html", "text/html", 10, "HTML"],
  [21, "epub", "application/epub+zip", 50, "EPUB"],
] as const;

export const formats = Object.freeze(
  entries.map(([media_type, extension, mime, mib, signature]) =>
    Object.freeze({
      media_type,
      name: typeName(media_type),
      extension,
      mime,
      maxBytes: mib * 1024 * 1024,
      signature,
      ...(media_type === 15 ? { maxDurationSeconds: 7200 } : {}),
    }),
  ),
);

export function formatFor(name: string) {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return undefined;
  const extension = name.slice(dot + 1).toLowerCase();
  return formats.find((format) => format.extension === extension);
}
