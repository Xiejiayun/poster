"""Check opaque raster replacements without treating Canvas as a PDF sampler.

These export fixtures contain an opaque solid page background and final-scene
raster replacements at 96 DPI. First reconstruct every source-page RGBA pixel
from independently decoded PDF streams and the declared background. Only after
that exact Canvas comparison, build a separate pypdf page with the verified
images and no production paths or hole clips. Its complete Poppler rendering
must match the exported page exactly. Canvas-versus-Poppler differences remain
diagnostic; no tolerance, excluded edge band or selected pixel can hide a defect.
"""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

import PIL
from PIL import Image, ImageChops
import pypdf
from pypdf import PdfReader, PdfWriter
from pypdf.generic import (
    ArrayObject, BooleanObject, DecodedStreamObject, DictionaryObject,
    IndirectObject, NameObject, NumberObject,
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def identity(path):
    data = path.read_bytes()
    return {"path": str(path), "byteLength": len(data), "sha256": sha(data)}


def pixels(path):
    with Image.open(path) as image:
        require(image.format == "PNG", f"Expected a PNG: {path}")
        return image.convert("RGBA")


def difference(actual, expected):
    require(actual.mode == expected.mode == "RGBA" and actual.size == expected.size,
            "Compared pages must have identical RGBA dimensions")
    diff = ImageChops.difference(actual, expected)
    raw = diff.tobytes()
    count = actual.width * actual.height
    histogram = diff.convert("RGB").histogram()
    return {
        "pixels": count,
        "changedPixels": sum(raw[index:index + 4] != b"\x00\x00\x00\x00" for index in range(0, len(raw), 4)),
        "maxChannelDelta": max(high for _, high in diff.getextrema()),
        "meanRgbDelta": sum((index % 256) * value for index, value in enumerate(histogram)) / (count * 3),
    }, diff


def reference_object(reader, name):
    fields = name.split()
    require(len(fields) == 3 and fields[2] == "R" and all(value.isdecimal() for value in fields[:2]),
            f"Invalid inspected indirect-object reference: {name}")
    return reader.get_object(IndirectObject(int(fields[0]), int(fields[1]), reader))


def object_name(value):
    require(isinstance(value, IndirectObject), "Expected an indirect image/SMask reference")
    return f"{value.idnum} {value.generation} R"


def decode_image(reader, name, inspected, color_space, size=None):
    obj = reference_object(reader, name)
    width, height = int(obj["/Width"]), int(obj["/Height"])
    require(width > 0 and height > 0 and (size is None or size == (width, height)), "Invalid image dimensions")
    require(obj["/Subtype"] == "/Image" and obj["/ColorSpace"] == color_space
            and int(obj["/BitsPerComponent"]) == 8, "Expected an 8-bit RGB image or gray SMask")
    filters = obj["/Filter"]
    if not isinstance(filters, list):
        filters = [filters]
    require(filters == ["/FlateDecode"], "Only lossless Flate image streams are supported by this oracle")
    interpolate = obj.get("/Interpolate")
    require((interpolate is None or isinstance(interpolate, BooleanObject) and interpolate.value is False)
            and "/Mask" not in obj and "/Matte" not in obj
            and "/DecodeParms" not in obj, "Unexpected image sampling, masking or decode parameters")
    channels = 3 if color_space == "/DeviceRGB" else 1
    require([float(value) for value in obj.get("/Decode", [0, 1] * channels)] == [0, 1] * channels,
            "Nonidentity image Decode is outside this oracle")
    raw = obj.get_data()
    require(len(raw) == width * height * channels, "Decoded image length is inconsistent with its dimensions")
    require(inspected["object"] == name and inspected["fullyDecoded"] is True
            and inspected["width"] == width and inspected["height"] == height
            and inspected["bitsPerComponent"] == 8 and inspected["colorSpace"] == color_space
            and inspected["filters"] == ["/FlateDecode"] and inspected["decodedPixelBytes"] == len(raw)
            and inspected["decodedPixelsSha256"] == sha(raw), "Decoded image does not match the bound strict inspection")
    return obj, Image.frombytes("RGB" if channels == 3 else "L", (width, height), raw)


def independent_pdf(output, page_size_pt, background, replacements, dpi):
    writer = PdfWriter()
    writer.pdf_header = "%PDF-1.4"
    page = writer.add_blank_page(*page_size_pt)
    resources = DictionaryObject()
    commands = ["q " + " ".join(f"{channel / 255:.10f}" for channel in background)
                + f" rg 0 0 {page_size_pt[0]:.10f} {page_size_pt[1]:.10f} re f Q"]
    step = 72 / dpi
    for index, (image, left, top) in enumerate(replacements):
        def stream(data, gray):
            value = DecodedStreamObject()
            value.set_data(data)
            value.update({
                NameObject("/Type"): NameObject("/XObject"), NameObject("/Subtype"): NameObject("/Image"),
                NameObject("/Width"): NumberObject(image.width), NameObject("/Height"): NumberObject(image.height),
                NameObject("/ColorSpace"): NameObject("/DeviceGray" if gray else "/DeviceRGB"),
                NameObject("/BitsPerComponent"): NumberObject(8), NameObject("/Interpolate"): BooleanObject(False),
                NameObject("/Decode"): ArrayObject([NumberObject(value) for value in ([0, 1] if gray else [0, 1] * 3)]),
            })
            return value.flate_encode()

        alpha = stream(image.getchannel("A").tobytes(), True)
        color = stream(image.convert("RGB").tobytes(), False)
        color[NameObject("/SMask")] = writer._add_object(alpha)
        name = f"/VerifiedImage{index}"
        resources[NameObject(name)] = writer._add_object(color)
        # Derive the PDF matrix from the exact Canvas pixel rectangle, rather
        # than copying the production content stream or its clip geometry.
        x, y = left * step, page_size_pt[1] - (top + image.height) * step
        commands.append(f"q {image.width * step:.10f} 0 0 {image.height * step:.10f} {x:.10f} {y:.10f} cm {name} Do Q")
    page[NameObject("/Resources")] = DictionaryObject({NameObject("/XObject"): resources})
    content = DecodedStreamObject()
    content.set_data(("\n".join(commands) + "\n").encode("ascii"))
    page[NameObject("/Contents")] = writer._add_object(content)
    path = output / "raster-independent.pdf"
    writer.write(path)
    require(len(PdfReader(path, strict=True).pages) == 1, "Independent PDF page count is invalid")
    prefix = output / "raster-independent"
    command = [os.environ.get("POSTER_PDFTOPPM", "pdftoppm"), "-png", "-r", str(dpi), str(path), str(prefix)]
    completed = subprocess.run(command, capture_output=True, check=True, timeout=30)
    require(not completed.stderr.strip(), f"Independent PDF renderer reported diagnostics: {completed.stderr!r}")
    rendered = output / "raster-independent-1.png"
    return pixels(rendered), {"pdf": identity(path), "renderedPng": identity(rendered)}


def compare(manifest_path):
    output = manifest_path.parent
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    require(pypdf.__version__ == "6.10.0" and PIL.__version__ == "12.3.0", "Use the pinned tests/pdf/requirements.txt dependencies")
    require(manifest["dpi"] == 96, "This exact source-pixel oracle requires 96 DPI")
    dpi, page_number = manifest["dpi"], manifest["page"]
    require(type(page_number) is int and page_number >= 1, "Expected a positive PDF page number")
    background = manifest["backgroundRgb"]
    require(len(background) == 3 and all(type(value) is int and 0 <= value <= 255 for value in background), "Invalid background RGB")
    paths = {key: Path(manifest[key]) for key in ("pdfPath", "inspectionPath", "renderedPngPath", "referencePngPath")}
    require(all(path.is_absolute() for path in paths.values()), "Comparison manifest paths must be absolute")
    report = json.loads(paths["inspectionPath"].read_text(encoding="utf-8"))
    pdf_bytes = paths["pdfPath"].read_bytes()
    require(report["status"] == "passed" and report["profile"] == "poster-pdf-1.4"
            and all(report[key] is True for key in ("strictParse", "allXrefObjectsResolved", "allStreamsDecoded")),
            "A successful frozen strict inspection is required")
    require(report["input"] == {"name": paths["pdfPath"].name, "byteLength": len(pdf_bytes), "sha256": sha(pdf_bytes)},
            "Strict inspection is not bound to the supplied PDF bytes")
    require(report["tools"]["pypdf"] == pypdf.__version__ and report["tools"]["Pillow"] == PIL.__version__, "Inspection runtime differs")
    reader = PdfReader(paths["pdfPath"], strict=True)
    require(len(reader.pages) == len(report["pages"]) and page_number <= len(reader.pages), "Invalid inspected page sequence")
    inspected_page = report["pages"][page_number - 1]
    page = reader.pages[page_number - 1]
    require(inspected_page["page"] == page_number and inspected_page["rotate"] == 0
            and inspected_page["userUnit"] == 1 and page.get("/Rotate", 0) == 0 and page.get("/UserUnit", 1) == 1,
            "Rotated or scaled user-space pages are outside this oracle")
    box = [float(value) for value in page.mediabox]
    require(box[:2] == [0, 0] and all(value == box for value in inspected_page["boxesPt"].values())
            and [float(value) for value in page.cropbox] == box, "Expected matching zero-origin page boxes")
    reference, actual = pixels(paths["referencePngPath"]), pixels(paths["renderedPngPath"])
    step = 72 / dpi
    require(reference.size == actual.size and box[2:] == [reference.width * step, reference.height * step],
            "PDF, Canvas and Poppler page dimensions differ")
    require(reference.getchannel("A").getextrema() == (255, 255), "This fixture requires an opaque Canvas page")
    placements = inspected_page["imagePlacements"]
    require(placements and not inspected_page["formPlacements"] and not inspected_page["shadingPlacements"],
            "Expected raster replacements without form or shading placements")
    images = {item["object"]: item for item in report["images"]}
    reconstructed = Image.new("RGBA", reference.size, tuple(background) + (255,))
    replacements, details, rectangles = [], [], []
    for placement in placements:
        name = placement["image"]
        obj, image = decode_image(reader, name, images[name], "/DeviceRGB")
        require("/SMask" in obj, "Expected an explicit replacement SMask")
        mask_name = object_name(obj.raw_get("/SMask"))
        require(mask_name == placement["softMask"] == images[name]["softMask"], "Replacement SMask identity differs")
        mask_obj, mask = decode_image(reader, mask_name, images[mask_name], "/DeviceGray", image.size)
        require("/SMask" not in mask_obj and images[mask_name]["softMask"] is None, "Nested SMask is outside this oracle")
        require(mask.getextrema() == (255, 255), "Expected final-scene replacements with an opaque solid background")
        image = image.convert("RGBA")
        image.putalpha(mask)
        require(placement["fillAlpha"] == 1 and placement["blend"] == "/Normal" and placement["minimumDpi"] == dpi,
                "Unexpected image opacity, blend or effective DPI")
        matrix = placement["pixelToPdfPt"]
        require(len(matrix) == 6 and matrix[:4] == [step, 0, 0, -step], "Expected axis-aligned one-to-one source pixels")
        left, top = matrix[4] / step, (box[3] - matrix[5]) / step
        require(left.is_integer() and top.is_integer(), "Replacement must map to integer Canvas pixels")
        left, top = int(left), int(top)
        require(placement["ctm"] == [image.width * step, 0, 0, image.height * step, left * step, box[3] - (top + image.height) * step],
                "Inspected CTM and pixel matrix disagree")
        right, bottom = left + image.width, top + image.height
        require(0 <= left < right <= reference.width and 0 <= top < bottom <= reference.height, "Replacement lies outside the source page")
        require(all(right <= x0 or x1 <= left or bottom <= y0 or y1 <= top for x0, y0, x1, y1 in rectangles),
                "Overlapping replacements are outside this oracle")
        rectangles.append((left, top, right, bottom))
        crop_stats, _ = difference(image, reference.crop((left, top, right, bottom)))
        require(crop_stats["maxChannelDelta"] == 0, f"Decoded replacement {name} differs from its original Canvas crop: {crop_stats}")
        reconstructed.paste(image, (left, top))
        replacements.append((image, left, top))
        details.append({"image": name, "softMask": mask_name, "outputPixelRect": [left, top, image.width, image.height],
                        "rgbSha256": images[name]["decodedPixelsSha256"], "alphaSha256": images[mask_name]["decodedPixelsSha256"],
                        "rawCropVsCanvas": crop_stats})
    raw_stats, raw_diff = difference(reconstructed, reference)
    reconstructed.save(output / "raster-decoded-page.png")
    if raw_stats["maxChannelDelta"]:
        raw_diff.save(output / "raster-decoded-page-difference.png")
    require(raw_stats["maxChannelDelta"] == 0, f"Complete decoded PDF scene differs from its original Canvas page: {raw_stats}")
    baseline, baseline_identity = independent_pdf(output, box[2:], background, replacements, dpi)
    independent_stats, independent_diff = difference(actual, baseline)
    diagnostic, diagnostic_diff = difference(actual, reference)
    diagnostic_diff.save(output / "raster-canvas-difference-diagnostic.png")
    if independent_stats["maxChannelDelta"]:
        independent_diff.save(output / "raster-independent-difference.png")
    return {
        "status": "passed" if independent_stats["maxChannelDelta"] == 0 else "failed",
        "manifestSha256": sha(manifest_path.read_bytes()), "inputs": {key: identity(path) for key, path in paths.items()},
        "tools": {"python": sys.version.split()[0], "pypdf": pypdf.__version__, "Pillow": PIL.__version__},
        "page": page_number, "dpi": dpi, "pagePixels": list(reference.size), "placements": details,
        "rawPageVsCanvas": raw_stats, "popplerVsIndependentPdf": independent_stats,
        "popplerVsCanvasDiagnostic": diagnostic, "independent": baseline_identity,
    }


if __name__ == "__main__":
    manifest_file = Path(sys.argv[1]).resolve()
    try:
        result = compare(manifest_file)
    except Exception as error:
        result = {"status": "failed", "error": f"{type(error).__name__}: {error}"}
    (manifest_file.parent / "raster-comparison.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result))
    sys.exit(0 if result["status"] == "passed" else 1)
