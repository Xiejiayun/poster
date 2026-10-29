"""Independent read-only image comparison for real raster streaming PDFs.

No sampling tolerance is learned here. Full-reference differences are diagnostic;
the native-model P2 acceptance remains a separate requirement.
"""
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys

from PIL import Image, ImageChops, ImageDraw
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, BooleanObject, DecodedStreamObject, DictionaryObject, NameObject, NumberObject

manifest_path = Path(sys.argv[1])
root = manifest_path.parent
output = Path(sys.argv[2]) if len(sys.argv) > 2 else root
if output != root:
    output.mkdir(parents=True, exist_ok=False)
manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
rendered = {item["name"]: item for item in manifest["independent"]}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def rgba(path, width, height, expected_sha):
    data = path.read_bytes()
    assert len(data) == width * height * 4 and sha(data) == expected_sha
    return Image.frombytes("RGBA", (width, height), data)


def white(image):
    return Image.alpha_composite(Image.new("RGBA", image.size, (255, 255, 255, 255)), image).convert("RGB")


def independent_image_pdf(row, payload):
    """Independent standard image+SMask encoding from captured pixels.

    Poppler resamples images even at nominal 1:1 with /Interpolate false. Raw
    Canvas bytes are therefore not a pixel oracle for the PDF renderer. Keep
    raw differences visible, and require exact output against this separately
    constructed PDF. Native raster sampling has its own independent test.
    """
    width, height = payload.size
    writer = PdfWriter()
    writer.pdf_header = '%PDF-1.4'
    out, reg, q = row["output"], row["region"], 72 / row["dpi"]
    page_width, page_height = out["width"] * q, out["height"] * q
    page = writer.add_blank_page(page_width, page_height)

    def stream(data, gray):
        value = DecodedStreamObject()
        value.set_data(data)
        value.update({NameObject("/Type"): NameObject("/XObject"), NameObject("/Subtype"): NameObject("/Image"),
                      NameObject("/Width"): NumberObject(width), NameObject("/Height"): NumberObject(height),
                      NameObject("/ColorSpace"): NameObject("/DeviceGray" if gray else "/DeviceRGB"),
                      NameObject("/BitsPerComponent"): NumberObject(8), NameObject("/Interpolate"): BooleanObject(False),
                      NameObject("/Decode"): ArrayObject([NumberObject(x) for x in ([0, 1] if gray else [0, 1, 0, 1, 0, 1])])})
        return value.flate_encode()

    alpha = stream(payload.getchannel("A").tobytes(), True)
    color = stream(payload.convert("RGB").tobytes(), False)
    color[NameObject("/SMask")] = writer._add_object(alpha)
    resource = writer._add_object(color)
    page[NameObject("/Resources")] = DictionaryObject({NameObject("/XObject"): DictionaryObject({NameObject("/Image"): resource})})
    commands = []
    if row["variant"] == "edge-opaque":
        commands.append(f"q {55/255:.10f} {121/255:.10f} {192/255:.10f} rg 0 0 {page_width:.10f} {page_height:.10f} re f Q")
    x, y = (reg["x"] - out["x"]) * q, (out["y"] + out["height"] - reg["y"] - reg["height"]) * q
    commands.append(f"q {width*q:.10f} 0 0 {height*q:.10f} {x:.10f} {y:.10f} cm /Image Do Q")
    if row["variant"] in ("edge", "edge-opaque"):
        # Closure leaves only this declared fixture rectangle vector. A full
        # backdrop, positioned image and marker need no complementary hole;
        # no production writer, planner, path or clip is copied into the oracle.
        mx = ((row["shift"] + 335) * row["scale"] - out["x"]) * q
        my = (out["y"] + out["height"] - (row["shift"] + 26) * row["scale"]) * q
        commands.append(f"q 0 1 {136/255:.10f} rg {mx:.10f} {my:.10f} {15*.75:.10f} {11*.75:.10f} re f Q")
    content = DecodedStreamObject()
    content.set_data(("\n".join(commands) + "\n").encode())
    page[NameObject("/Contents")] = writer._add_object(content)
    path = output / (row["name"] + "-independent-image.pdf")
    writer.write(path)
    assert len(PdfReader(path, strict=True).pages) == 1
    prefix = output / (row["name"] + "-independent-image")
    completed = subprocess.run([os.environ.get("POSTER_PDFTOPPM", "pdftoppm"), "-png", "-r", str(row["dpi"]), str(path), str(prefix)], capture_output=True, check=True, timeout=30)
    assert not completed.stderr, completed.stderr
    image_path = Path(str(prefix) + "-1.png")
    return Image.open(image_path).convert("RGB"), {"pdfSha256": sha(path.read_bytes()), "renderSha256": sha(image_path.read_bytes())}


def native_edge_acceptance(row, payload, oracle):
    """The frozen native gradient model, including its known backing.

    Exact hard-stop ties may take either endpoint; smooth footprint residuals
    are alpha <=1 and premultiplied channel <=2. Every other pixel is exact.
    These rules are independent of the captured PDF payload and its encoder.
    """
    def premul(pixel):
        return [pixel[c] * pixel[3] / 255 for c in range(3)] + [pixel[3]]

    def close(a, b):
        return abs(a[3] - b[3]) <= 1 + 1e-8 and all(abs(a[c] - b[c]) <= 2 + 1e-8 for c in range(3))

    def over(base, source):
        return [source[c] + base[c] * (1 - source[3] / 255) for c in range(4)]

    reg, out, scale, shift = row["region"], row["output"], row["scale"], row["shift"]
    opaque = row["variant"] == "edge-opaque"
    changed = ties = smooth = invalid = 0
    failures = []
    for y in range(payload.height):
        for x in range(payload.width):
            wx, wy = x + reg["x"], y + reg["y"]
            a, b = payload.getpixel((x, y)), oracle.getpixel((wx - out["x"], wy - out["y"]))
            ap, bp = premul(a), premul(b)
            n = round(scale * 32)
            gx = (2 * wx + 1) * 16 - n * (75 + shift)
            gy = (2 * wy + 1) * 16 - n * (35 + shift)
            exact_tie = 0 <= gx < 100 * n and 0 <= gy < 105 * n and 2 * (100 * gx + 105 * gy) == 21025 * n
            lx, ly = (wx + .5) / scale - shift, (wy + .5) / scale - shift
            if exact_tie:
                ties += 1
                base = premul([55, 121, 192, 255 if opaque else 128]) if opaque or 25 <= lx < 205 and 30 <= ly < 125 else [0, 0, 0, 0]
                candidates = [over(base, premul(p)) for p in ([51, 204, 255, 170], [255, 255, 0, 102])]
                if not any(close(ap, p) for p in candidates) or not any(close(bp, p) for p in candidates):
                    invalid += 1
                    if len(failures) < 10:
                        failures.append([wx, wy, "exact-tie", a, b])
            if a == b:
                continue
            changed += 1
            if exact_tie:
                continue
            half = .5 / scale
            if lx + half >= 75 and lx - half <= 175 and ly + half >= 35 and ly - half <= 140 and close(ap, bp):
                smooth += 1
            else:
                invalid += 1
                if len(failures) < 10:
                    failures.append([wx, wy, "outside-fixed-gradient-model", a, b])
    return {"pixels": payload.width * payload.height, "changed": changed, "exactTies": ties,
            "smooth": smooth, "invalidCount": invalid, "firstInvalid": failures}


def stats(diff, mask=None):
    histogram = diff.histogram(mask=mask)
    channels = [histogram[i * 256:(i + 1) * 256] for i in range(3)]
    count = sum(channels[0])
    assert count > 0
    return {"pixels": count,
            "maxChannelDelta": max(max(i for i, n in enumerate(channel) if n) for channel in channels),
            "meanChannelDelta": sum(i * n for channel in channels for i, n in enumerate(channel)) / (count * 3),
            "channelsOver2": sum(sum(channel[3:]) for channel in channels)}


def boundaries(row, size):
    output = row["output"]
    xs = set()
    ys = set()
    for core in row["tileCores"]:
        xs.update([core["x"], core["x"] + core["width"]])
        ys.update([core["y"], core["y"] + core["height"]])
    region = row["region"]
    xs = [x - output["x"] for x in xs if region["x"] < x < region["x"] + region["width"]]
    ys = [y - output["y"] for y in ys if region["y"] < y < region["y"] + region["height"]]
    mask = Image.new("L", size)
    draw = ImageDraw.Draw(mask)
    for x in xs:
        draw.rectangle((x - 2, 0, x + 1, size[1] - 1), fill=255)
    for y in ys:
        draw.rectangle((0, y - 2, size[0] - 1, y + 1), fill=255)
    return mask if xs or ys else None


cases = []
failed = False
for row in manifest["cases"]:
    if not row.get("pdf"):
        assert row["status"] == "cancelled-as-requested" and row["ledger"]["finalBytes"] == 0
        cases.append({"name": row["name"], "status": "passed", "cancelledAt": row["cancelledAt"], "finalLedgerBytes": 0, "resourceUsage": row["resourceUsage"]})
        continue
    out = row["output"]
    reg = row["region"]
    size = (out["width"], out["height"])
    actual_bytes = Path(rendered[row["name"]]["renderPath"]).read_bytes()
    assert sha(actual_bytes) == rendered[row["name"]]["renderSha256"]
    actual = Image.open(rendered[row["name"]]["renderPath"]).convert("RGB")
    assert actual.size == size, (row["name"], actual.size, size)
    payload = rgba(root / (row["name"] + "-rows.rgba"), reg["width"], reg["height"], row["rowsSha256"])
    oracle = rgba(root / (row["name"] + "-reference.rgba"), out["width"], out["height"], row["referenceSha256"])
    result = {"name": row["name"], "decodedRgbAndAlphaExact": True, "ledger": row["ledger"], "resourceUsage": row["resourceUsage"], "nativeReferenceDiagnostic": row["nativeReferenceDiagnostic"]}
    if row["variant"] not in ("edge", "edge-opaque"):
        assert payload.size == size
        result["popplerVsUnresampledRowsDiagnostic"] = stats(ImageChops.difference(actual, white(payload)))
        baseline, identity = independent_image_pdf(row, payload)
        assert baseline.size == actual.size
        diff = ImageChops.difference(actual, baseline)
        result["independentImageBaseline"] = identity
        result["popplerVsIndependentImagePdf"] = stats(diff)
        seam_mask = boundaries(row, size)
        result["internalCoreBoundaryBand"] = stats(diff, seam_mask) if seam_mask else None
        passed = result["popplerVsIndependentImagePdf"]["maxChannelDelta"] == 0
    else:
        diff = ImageChops.difference(actual, white(oracle))
        left, top = reg["x"] - out["x"], reg["y"] - out["y"]
        right, bottom = left + reg["width"], top + reg["height"]
        mask = Image.new("L", size)
        draw = ImageDraw.Draw(mask)
        draw.rectangle((left - 2, top - 2, right + 1, bottom + 1), fill=255)
        draw.rectangle((left + 2, top + 2, right - 3, bottom - 3), fill=0)
        result["completeReplacementBoundaryBandDiagnostic"] = stats(diff, mask)
        stable = mask.copy()
        draw = ImageDraw.Draw(stable)
        natural = row["naturalBackingRect"]
        for x in [natural["x"] - out["x"], natural["x"] + natural["width"] - out["x"]]:
            draw.rectangle((math.floor(x - 2), 0, math.ceil(x + 2), size[1] - 1), fill=0)
        for y in [natural["y"] - out["y"], natural["y"] + natural["height"] - out["y"]]:
            draw.rectangle((0, math.floor(y - 2), size[0] - 1, math.ceil(y + 2)), fill=0)
        result["stableBackdropReplacementBoundaryBandDiagnostic"] = stats(diff, stable)
        result["completePageVsCanvasDiagnostic"] = stats(diff)
        # Preserve the original defect location after closure moves the region
        # boundary. This fixed band is wholly inside the backing and beyond the
        # gradient; its expected constant color does not come from PDF output.
        old_right = math.ceil((row["shift"] + 175) * row["scale"] + 2)
        old_top = math.ceil((row["shift"] + 50) * row["scale"])
        old_bottom = math.floor((row["shift"] + 110) * row["scale"])
        old_mask = Image.new("L", size)
        ImageDraw.Draw(old_mask).rectangle((old_right - 1 - out["x"], old_top - out["y"], old_right + 1 - out["x"], old_bottom - 1 - out["y"]), fill=255)
        expected_color = (55, 121, 192) if row["variant"] == "edge-opaque" else (155, 188, 223)
        old_diff = ImageChops.difference(actual, Image.new("RGB", size, expected_color))
        result["originalSeamStableBackingBand"] = stats(old_diff, old_mask)
        sample = (old_right - out["x"], round((row["shift"] + 60) * row["scale"]) - out["y"])
        result["originalSeamSample"] = {"pixel": sample, "actual": actual.getpixel(sample), "expected": expected_color}
        invalid_guard = 0
        guard_pixels = 0
        for y in range(payload.height):
            for x in range(payload.width):
                if x not in (0, payload.width - 1) and y not in (0, payload.height - 1):
                    continue
                guard_pixels += 1
                value = payload.getpixel((x, y))
                invalid_guard += value != (55, 121, 192, 255) if row["variant"] == "edge-opaque" else value[3] != 0
        result["rawReplacementGuard"] = {"pixels": guard_pixels, "invalidPixels": invalid_guard}
        result["nativeGradientModel"] = native_edge_acceptance(row, payload, oracle)
        baseline, identity = independent_image_pdf(row, payload)
        assert baseline.size == actual.size
        baseline_diff = ImageChops.difference(actual, baseline)
        result["independentSceneBaseline"] = identity
        result["popplerVsIndependentScenePdf"] = stats(baseline_diff)
        result["replacementBoundaryVsIndependentScenePdf"] = stats(baseline_diff, mask)
        mask.save(output / (row["name"] + "-boundary-mask.png"))
        stable.save(output / (row["name"] + "-stable-boundary-mask.png"))
        old_mask.save(output / (row["name"] + "-original-seam-mask.png"))
        diff.save(output / (row["name"] + "-canvas-difference-diagnostic.png"))
        passed = (result["popplerVsIndependentScenePdf"]["maxChannelDelta"] == 0
                  and result["originalSeamStableBackingBand"]["channelsOver2"] == 0 and invalid_guard == 0
                  and result["nativeGradientModel"]["invalidCount"] == 0)
        diff = baseline_diff
    result["status"] = "passed" if passed else "failed"
    failed |= not passed
    if not passed:
        diff.save(output / (row["name"] + "-poppler-difference.png"))
    cases.append(result)

report = {"status": "failed" if failed else "passed", "scope": manifest["scope"], "rules": manifest["fixedRules"],
          "manifestSha256": sha(manifest_path.read_bytes()), "browser": manifest["browser"], "cases": cases,
          "preparedPageCases": sum(bool(row.get("prepare")) for row in manifest["cases"]),
          "limits": ["Prepared cases cover actual capture/preflight/append; Host delivery and full export lifecycle are tested separately.",
                     "A passed PDF payload check does not replace C's independent native sampling acceptance.",
                     "Unresampled Canvas perimeter differences remain diagnostic; positioned independent PDFs must match every rendered pixel exactly.",
                     "The original artificial seam, unmasked raw perimeter and frozen native gradient model have separate acceptance checks."]}
(output / "result.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
print(json.dumps({"status": report["status"], "cases": len(cases), "failed": [case["name"] for case in cases if case["status"] != "passed"]}))
sys.exit(1 if failed else 0)
