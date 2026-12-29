"""Generate or verify the 22 isolated ima-link upload samples. No network calls."""
import argparse
import array
import csv
import hashlib
import json
import math
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import av
import olefile
from PIL import Image, ImageDraw
from pypdf import PdfReader

MARK = "IMALINK-3576"
DEFAULT_DIR = Path(__file__).resolve().parents[2] / ".tmp" / "full-api" / "samples"
OFFICE = {
    "doc": ("text", "MS Word 97", "WordDocument"),
    "docx": ("text", "Office Open XML Text", "word/document.xml"),
    "ppt": ("presentation", "MS PowerPoint 97", "PowerPoint Document"),
    "pptx": ("presentation", "Impress Office Open XML", "ppt/slides/slide1.xml"),
    "xls": ("spreadsheet", "MS Excel 97", "Workbook"),
    "xlsx": ("spreadsheet", "Calc Office Open XML", "xl/worksheets/sheet1.xml"),
}
IMAGES = {"png": "PNG", "jpg": "JPEG", "jpeg": "JPEG", "webp": "WEBP"}
AUDIO = {
    "mp3": ("mp3", "libmp3lame", "mp3"),
    "m4a": ("ipod", "aac", "aac"),
    "wav": ("wav", "pcm_s16le", "pcm_s16le"),
    "aac": ("adts", "aac", "aac"),
}
TEXT = {
    "txt": f"{MARK} TXT\nRK3568 双网口合成资料。\n",
    "md": f"# {MARK} MD\n\n- RK3568\n- RS485\n",
    "markdown": f"# {MARK} MARKDOWN\n\n| 接口 | 数量 |\n| --- | --- |\n| RS485 | 4 |\n",
    "csv": f"sample,board,ports\r\n{MARK},RK3568,2\r\n",
    "html": f'<!DOCTYPE html>\n<html lang="zh"><head><meta charset="utf-8" />'
            f'<title>{MARK} HTML</title></head><body><h1>{MARK}</h1><p>合成网页</p></body></html>\n',
}
EXTENSIONS = [*OFFICE, *TEXT, *IMAGES, *AUDIO, "pdf", "xmind", "epub"]
RATE = 44100
SECONDS = 2


def require(value, message):
    if not value:
        raise ValueError(message)


def filename(ext):
    return f"{MARK}.{ext}"


def flat_odf(kind, label):
    # Flat OpenDocument sources are created from scratch without user templates.
    paragraph = f"<text:p>{MARK} {label}</text:p>"
    body = {
        "text": paragraph,
        "spreadsheet": (
            '<table:table table:name="Test"><table:table-column table:style-name="wide"/>'
            '<table:table-row><table:table-cell office:value-type="string">'
            f'{paragraph}</table:table-cell></table:table-row></table:table>'
        ),
        "presentation": (
            '<draw:page draw:name="Test" draw:master-page-name="Default">'
            '<draw:frame svg:x="2cm" svg:y="2cm" svg:width="20cm" svg:height="4cm">'
            f'<draw:text-box>{paragraph}</draw:text-box></draw:frame></draw:page>'
        ),
    }[kind]
    ns = "urn:oasis:names:tc:opendocument:xmlns:"
    namespaces = " ".join(
        f'xmlns:{key}="{ns}{value}:1.0"'
        for key, value in {
            "office": "office", "table": "table", "text": "text", "style": "style",
            "draw": "drawing", "svg": "svg-compatible", "fo": "xsl-fo-compatible",
        }.items()
    )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<office:document {namespaces} office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.{kind}">
 <office:styles/>
 <office:automatic-styles>
  <style:style style:name="wide" style:family="table-column">
   <style:table-column-properties style:column-width="12cm"/>
  </style:style>
  <style:page-layout style:name="layout">
   <style:page-layout-properties fo:page-width="28cm" fo:page-height="21cm" style:print-orientation="landscape"/>
  </style:page-layout>
 </office:automatic-styles>
 <office:master-styles><style:master-page style:name="Default" style:page-layout-name="layout"/></office:master-styles>
 <office:body><office:{kind}>{body}</office:{kind}></office:body>
</office:document>"""


def convert(executable, workspace, sources, target, out):
    result = subprocess.run(
        [executable, "-env:UserInstallation=" + (workspace / "profile").as_uri(),
         "--headless", "--nologo", "--norestore", "--nodefault", "--nofirststartwizard",
         "--convert-to", target, "--outdir", str(out), *map(str, sources)],
        capture_output=True, timeout=90,
    )
    require(result.returncode == 0, f"LibreOffice conversion failed: {target}")
    for src in sources:
        dest = out / (src.stem + "." + target.split(":")[0])
        require(dest.is_file() and dest.stat().st_size, f"Missing {dest.name} from {target}")


def office_files(executable, work, out):
    for ext, (kind, export, _) in {**OFFICE, "pdf": ("text", "", "")}.items():
        suffix = {"text": "fodt", "spreadsheet": "fods", "presentation": "fodp"}[kind]
        source = work / f"{ext}.{suffix}"
        source.write_text(flat_odf(kind, ext.upper()), encoding="utf-8")
        convert(executable, work, [source], ext + ":" + export if export else ext, work)
        (work / f"{ext}.{ext}").rename(out / filename(ext))


def image_files(out):
    for index, (ext, fmt) in enumerate(IMAGES.items()):
        color = ["#154360", "#1b544f", "#764126", "#40376b"][index]
        image = Image.new("RGB", (320, 96), color)
        canvas = ImageDraw.Draw(image)
        canvas.text((18, 14), MARK, fill="white", font_size=28)
        canvas.text((20, 55), f"TEST IMAGE {index + 1} / {ext.upper()}", fill="white", font_size=16)
        image.save(out / filename(ext), format=fmt)


def test_tone(file, container, codec):
    # A single low-level 1 kHz calibration signal with short fades. No input audio.
    count = RATE * SECONDS
    with av.open(str(file), "w", format=container) as dest:
        stream = dest.add_stream(codec, rate=RATE)
        stream.cctx.layout = "mono"
        if codec != "pcm_s16le":
            stream.cctx.bit_rate = 64000
        for start in range(0, count, 1024):
            samples = array.array("h", (
                round(3000 * math.sin(2 * math.pi * 1000 * i / RATE) *
                      min(1, i / 441, (count - i - 1) / 441))
                for i in range(start, min(count, start + 1024))
            ))
            frame = av.AudioFrame(format="s16", layout="mono", samples=len(samples))
            frame.sample_rate = RATE
            frame.pts = start
            frame.planes[0].update(samples.tobytes())
            dest.mux(stream.encode(frame))
        dest.mux(stream.encode(None))


def archive(file, entries):
    with zipfile.ZipFile(file, "x") as z:
        for name, value in entries.items():
            meta = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
            if name != "mimetype":
                meta.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(meta, value.encode("utf-8"))


def xmind_file(file):
    sheet = {
        "id": "imalink3576sheet", "class": "sheet", "title": MARK,
        "rootTopic": {
            "id": "imalink3576root", "class": "topic", "title": MARK + " XMIND",
            "structureClass": "org.xmind.ui.logic.right",
            "children": {"attached": [
                {"id": "imalink3576board", "class": "topic", "title": "RK3568"},
                {"id": "imalink3576ports", "class": "topic", "title": "RS485"},
            ]},
        },
    }
    archive(file, {
        "content.json": json.dumps([sheet]),
        "metadata.json": json.dumps({"creator": {"name": "ima-link"}, "activeSheetId": sheet["id"]}),
        "manifest.json": json.dumps({"file-entries": {"content.json": {}, "metadata.json": {}}}),
    })


def epub_file(file):
    archive(file, {
        "mimetype": "application/epub+zip",
        "META-INF/container.xml": """<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
 <rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>""",
        "book.opf": f"""<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
 <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:identifier id="uid">urn:uuid:bd8933a0-b1b5-4d94-91ab-1c808c753576</dc:identifier>
  <dc:title>{MARK} EPUB</dc:title><dc:language>zh</dc:language>
  <meta property="dcterms:modified">2020-01-01T00:00:00Z</meta>
 </metadata>
 <manifest>
  <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
  <item id="page" href="page.xhtml" media-type="application/xhtml+xml"/>
 </manifest>
 <spine><itemref idref="page"/></spine>
</package>""",
        "nav.xhtml": """<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh" xml:lang="zh">
 <head><title>目录</title></head>
 <body><nav epub:type="toc"><h1>目录</h1><ol><li><a href="page.xhtml">测试页</a></li></ol></nav></body>
</html>""",
        "page.xhtml": f"""<html xmlns="http://www.w3.org/1999/xhtml" lang="zh" xml:lang="zh">
 <head><title>测试页</title></head>
 <body><h1>{MARK} EPUB</h1><p>RK3568 合成测试资料。</p></body>
</html>""",
    })


def check_audio(file, ext):
    expected_format, _, codec = AUDIO[ext]
    expected = {"m4a": "m4a", "aac": "aac"}.get(ext, expected_format)
    with av.open(str(file)) as source:
        require(expected in source.format.name.split(","), f"{ext} container")
        require(len(source.streams) == 1, f"{ext} stream count")
        stream = source.streams.audio[0]
        require(stream.cctx.codec.name.startswith(codec), f"{ext} codec")
        require(stream.cctx.sample_rate == RATE and stream.cctx.channels == 1, f"{ext} rate/channels")
        samples = array.array("h")
        converter = av.AudioResampler(format="s16", layout="mono", rate=RATE)
        for frame in source.decode(audio=0):
            for mono in converter.resample(frame):
                samples.frombytes(bytes(mono.planes[0])[:mono.samples * 2])
        duration = len(samples) / RATE
        require(SECONDS - 0.05 <= duration <= SECONDS + 0.1, f"{ext} duration")
        middle = samples[RATE // 2:RATE + RATE // 2]
        hz = sum(a <= 0 < b for a, b in zip(middle, middle[1:]))
        require(998 <= hz <= 1002 and 2000 < max(middle) < 5000, f"{ext} signal")
        return f"{expected}/{codec}, {duration:.3f}s decoded, {hz} Hz"


def check_zip(file, ext):
    with zipfile.ZipFile(file) as z:
        require(z.testzip() is None, f"{ext} CRC")
        if ext in OFFICE:
            for name in ("[Content_Types].xml", "_rels/.rels", OFFICE[ext][2]):
                ET.fromstring(z.read(name))
            return OFFICE[ext][2]
        if ext == "epub":
            require(z.namelist()[0] == "mimetype" and z.getinfo("mimetype").compress_type == 0,
                    "EPUB mimetype order/compression")
            require(z.read("mimetype") == b"application/epub+zip", "EPUB mimetype")
            for name in ("META-INF/container.xml", "book.opf", "nav.xhtml", "page.xhtml"):
                ET.fromstring(z.read(name))
            require(MARK.encode() in z.read("page.xhtml"), "EPUB chapter")
            return "EPUB 3, OPF + nav + XHTML"
        sheet = json.loads(z.read("content.json"))[0]
        require(sheet["id"] == json.loads(z.read("metadata.json"))["activeSheetId"], "XMind sheet")
        require("content.json" in json.loads(z.read("manifest.json"))["file-entries"], "XMind manifest")
        topics = sheet["rootTopic"]["children"]["attached"]
        require(MARK in sheet["rootTopic"]["title"] and len(topics) == 2, "XMind topics")
        return "XMind JSON, 1 sheet + 2 branches"


def check_file(file, ext):
    if ext in AUDIO:
        return check_audio(file, ext)
    if ext in IMAGES:
        with Image.open(file) as image:
            image.load()
            require(image.format == IMAGES[ext] and image.size == (320, 96), f"{ext} image")
            return f"{image.format} 320x96 decoded"
    if ext in TEXT:
        require(file.read_bytes() == TEXT[ext].encode("utf-8"), f"{ext} content")
        if ext == "csv":
            with file.open(encoding="utf-8", newline="") as rows:
                require(list(csv.reader(rows))[1] == [MARK, "RK3568", "2"], "CSV row")
        if ext == "html":
            ET.parse(file)
        return f"UTF-8 {ext}, marker OK"
    if ext in ("doc", "ppt", "xls"):
        with olefile.OleFileIO(file) as ole:
            stream = OFFICE[ext][2]
            require(ole.get_size(stream) > 0, f"{ext} OLE stream")
            return f"OLE {stream}"
    if ext == "pdf":
        return "PDF"
    return check_zip(file, ext)


def verify(executable, work, folder):
    checks = {}
    render = work / "roundtrip"
    render.mkdir()
    for ext in EXTENSIONS:
        file = folder / filename(ext)
        require(file.is_file() and not file.is_symlink() and 0 < file.stat().st_size < 1024**2,
                f"Not a small regular sample: {file.name}")
        checks[ext] = check_file(file, ext)
        if ext in OFFICE:
            shutil.copyfile(file, render / f"{ext}.{ext}")
    # Reopen each exported document, including the three OLE binaries, in a fresh conversion.
    convert(executable, work, [render / f"{ext}.{ext}" for ext in OFFICE], "pdf", render)
    hashes = set()
    for ext in EXTENSIONS:
        file = folder / filename(ext)
        if ext in OFFICE or ext == "pdf":
            pdf_file = file if ext == "pdf" else render / f"{ext}.pdf"
            pdf = PdfReader(pdf_file, strict=True)
            require(len(pdf.pages) == 1, f"{ext} page count")
            extracted = " ".join(pdf.pages[0].extract_text().split())
            require(f"{MARK} {ext.upper()}" in extracted, f"{ext} round-trip marker")
            checks[ext] += ", 1 page + marker OK"
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        hashes.add(digest)
        print(f"{digest}  {file.name}  {file.stat().st_size} B  {checks[ext]}")
    require(len(hashes) == len(EXTENSIONS) == 22, "Expected 22 distinct samples")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--soffice", default=shutil.which("soffice.com") or shutil.which("soffice"),
                        help="Path to LibreOffice soffice.com (Windows) or soffice")
    parser.add_argument("--output", type=Path, default=DEFAULT_DIR)
    parser.add_argument("--check", action="store_true", help="Only verify a trusted generated set")
    args = parser.parse_args()
    if not args.soffice:
        parser.error("LibreOffice is required. Use --soffice to specify the executable.")
    folder = args.output.resolve()
    with tempfile.TemporaryDirectory(prefix="ima-fixtures-") as temporary:
        work = Path(temporary).resolve()
        if args.check:
            verify(args.soffice, work, folder)
            return
        if folder.exists() and (not folder.is_dir() or any(folder.iterdir())):
            parser.error("Output must be new or empty. Use --check or choose a fresh --output.")
        stage = work / "samples"
        stage.mkdir()
        for ext, content in TEXT.items():
            (stage / filename(ext)).write_bytes(content.encode("utf-8"))
        image_files(stage)
        for ext, (container, codec, _) in AUDIO.items():
            test_tone(stage / filename(ext), container, codec)
        xmind_file(stage / filename("xmind"))
        epub_file(stage / filename("epub"))
        office_files(args.soffice, work, stage)
        verify(args.soffice, work, stage)
        folder.mkdir(parents=True, exist_ok=True)
        for ext in EXTENSIONS:
            data = (stage / filename(ext)).read_bytes()
            dest = folder / filename(ext)
            with dest.open("xb") as handle:
                handle.write(data)
            require(dest.read_bytes() == data, f"Output changed: {dest.name}")


if __name__ == "__main__":
    main()
