"""Read-only structural oracle for Poster PDF 1.4 exports; never writes PDFs.

Usage: python inspect_pdf.py INPUT.pdf REPORT.json
The JSON contains basenames, object identities, hashes and versions, not host paths.
See README.md for the deliberately explicit supported inspection profile.
"""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import io
import json
import logging
import math
from pathlib import Path
import platform
import re
import sys
import warnings
import zlib

import PIL
from PIL import Image, ImageFile
import pypdf
from pypdf import PdfReader
from pypdf.generic import (
    ArrayObject, BooleanObject, ByteStringObject, ContentStream, DictionaryObject,
    IndirectObject, NameObject, NullObject, StreamObject, TextStringObject,
)

MAX_FILE_BYTES = 16 * 1024 * 1024
MAX_OBJECTS = 65_535
MAX_DEPTH = 64
MAX_STREAM_BYTES = 64 * 1024 * 1024
MAX_DECODED_BYTES = 512 * 1024 * 1024
MAX_IMAGE_PIXELS = 16_000_000
MAX_OPERATIONS = 24_000_000
IDENTITY = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
PATH = {"m": 2, "l": 2, "c": 6, "v": 4, "y": 4, "h": 0, "re": 4}
PAINT = {"S", "s", "f", "F", "f*", "B", "B*", "b", "b*"}
ARITY = {**PATH, **dict.fromkeys(PAINT, 0), "n": 0, "W": 0, "W*": 0,
         "q": 0, "Q": 0, "cm": 6, "gs": 1, "Do": 1, "sh": 1,
         "rg": 3, "RG": 3, "g": 1, "G": 1, "k": 4, "K": 4,
         "w": 1, "J": 1, "j": 1, "M": 1, "d": 2, "ri": 1, "i": 1,
         "BT": 0, "ET": 0, "Tf": 2, "Tm": 6, "Td": 2, "TD": 2,
         "T*": 0, "Tj": 1, "TJ": 1, "'": 1, '"': 3,
         "Tr": 1, "Ts": 1, "Tc": 1, "Tw": 1, "Tz": 1, "TL": 1,
         "BMC": 1, "BDC": 2, "EMC": 0, "MP": 1, "DP": 2}
COLOR = {"/DeviceGray": (1, "L"), "/DeviceRGB": (3, "RGB"), "/DeviceCMYK": (4, "CMYK")}
BLENDS = {"/Normal", "/Multiply", "/Screen", "/Overlay", "/Darken", "/Lighten",
          "/ColorDodge", "/ColorBurn", "/HardLight", "/SoftLight", "/Difference",
          "/Exclusion", "/Hue", "/Saturation", "/Color", "/Luminosity"}


class InspectionError(ValueError):
    """An invalid PDF or a feature outside the declared inspection profile."""


def require(condition, message):
    if not condition:
        raise InspectionError(message)


def resolve(value):
    seen = set()
    while isinstance(value, IndirectObject):
        key = (value.idnum, value.generation)
        require(key not in seen and len(seen) < MAX_DEPTH, "cyclic indirect reference")
        seen.add(key)
        value = value.get_object()
        require(value is not None, "unresolved indirect reference")
    return value


def dictionary(value, context):
    value = resolve(value)
    require(isinstance(value, DictionaryObject), f"{context}: expected dictionary")
    return value


def number(value, context="number"):
    value = resolve(value)
    require(isinstance(value, (int, float)) and not isinstance(value, bool), f"{context}: expected number")
    result = float(value)
    require(math.isfinite(result), f"{context}: nonfinite number")
    return result


def integer(value, context, minimum=0, maximum=MAX_OBJECTS):
    result = number(value, context)
    require(result.is_integer() and minimum <= result <= maximum, f"{context}: integer out of range")
    return int(result)


def numbers(value, count, context):
    value = resolve(value)
    require(isinstance(value, (list, tuple, ArrayObject)) and len(value) == count, f"{context}: wrong array length")
    return [number(item, context) for item in value]


def boolean(value, context):
    if isinstance(value, BooleanObject):
        return value.value
    require(isinstance(value, bool), f"{context}: expected boolean")
    return value


def matrix_multiply(left, right):
    a, b, c, d, e, f = left
    g, h, i, j, k, l = right
    return (a*g+c*h, b*g+d*h, a*i+c*j, b*i+d*j, a*k+c*l+e, b*k+d*l+f)


def effective_dpi(pixel_to_points):
    a, b, c, d = [number(value, "image matrix") for value in pixel_to_points[:4]]
    norm = max(abs(a), abs(b), abs(c), abs(d))
    require(norm > 0, "degenerate image placement")
    a, b, c, d = (value / norm for value in (a, b, c, d))
    require(a*d-b*c != 0, "degenerate image placement")
    x, y, dot = a*a+b*b, c*c+d*d, a*c+b*d
    sigma = norm * math.sqrt((x+y+math.hypot(x-y, 2*dot))/2)
    dpi = 72 / sigma
    require(math.isfinite(dpi) and dpi > 0, "nonfinite effective image DPI")
    return dpi


def object_key(value):
    if not isinstance(value, IndirectObject):
        value = getattr(value, "indirect_reference", None) or value
    return ("ref", value.idnum, value.generation) if isinstance(value, IndirectObject) else ("direct", id(value))


def validate_xref_offsets(reader, data):
    require(not reader.xref_objStm, "object streams are outside the PDF 1.4 writer profile")
    require("/Prev" not in reader.trailer and "/XRefStm" not in reader.trailer, "incremental/hybrid xref is outside the writer profile")
    require(data[reader._startxref:reader._startxref+4] == b"xref", "startxref does not point to the xref table")
    identities = set()
    for generation, entries in reader.xref.items():
        for object_id, offset in entries.items():
            if object_id == 0:
                continue
            require(0 < object_id <= MAX_OBJECTS and 0 <= generation <= 65535, "xref identity out of range")
            require(isinstance(offset, int) and 0 <= offset < len(data), "xref offset out of file bounds")
            match = re.match(rb"([0-9]+)\s+([0-9]+)\s+obj\b", data[offset:offset+64])
            require(match is not None and (int(match[1]), int(match[2])) == (object_id, generation), f"xref offset/header mismatch for {object_id} {generation}")
            identities.add((object_id, generation))
    require(0 < len(identities) <= MAX_OBJECTS, "xref object count out of range")
    require(integer(reader.trailer["/Size"], "trailer Size", 1, MAX_OBJECTS+1) == max(row[0] for row in identities)+1, "trailer Size does not match xref")
    return identities


class Inspector:
    def __init__(self, reader=None):
        self.reader = reader
        self.streams = {}
        self.images = {}
        self.forms = {}
        self.fonts = {}
        self.shadings = {}
        self.functions = {}
        self.ext_states = {}
        self.labels = {}
        self.active_images = set()
        self.active_forms = set()
        self.active_functions = set()
        self.decoded_bytes = 0
        self.operations = 0

    def label(self, value):
        key = object_key(value)
        if key[0] == "ref":
            return f"{key[1]} {key[2]} R"
        if key not in self.labels:
            self.labels[key] = f"direct-{len(self.labels)+1}"
        return self.labels[key]

    def stream_data(self, value):
        stream = resolve(value)
        require(isinstance(stream, StreamObject), "expected a stream")
        key = object_key(stream)
        if key in self.streams:
            return stream.get_data()
        filters = resolve(stream.get("/Filter", []))
        filters = list(filters) if isinstance(filters, ArrayObject) else ([filters] if filters else [])
        require(len(filters) <= 1 and all(str(item) in ("/FlateDecode", "/DCTDecode") for item in filters), "unsupported stream filter")
        params = resolve(stream.get("/DecodeParms"))
        require(params is None or isinstance(params, NullObject), "DecodeParms/predictors are outside the writer profile")
        raw = stream._data
        if filters == ["/FlateDecode"]:
            decoder = zlib.decompressobj()
            try:
                expected = decoder.decompress(raw, MAX_STREAM_BYTES+1)
            except zlib.error as error:
                raise InspectionError("invalid Flate stream") from error
            require(len(expected) <= MAX_STREAM_BYTES and decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail, "truncated, trailing or oversized Flate stream")
            decoded = stream.get_data()
            require(decoded == expected, "pypdf Flate decoding disagrees with zlib")
        else:
            decoded = stream.get_data()
            require(len(decoded) <= MAX_STREAM_BYTES, "decoded stream exceeds inspection limit")
        self.decoded_bytes += len(decoded)
        require(self.decoded_bytes <= MAX_DECODED_BYTES, "total decoded stream bytes exceed inspection limit")
        self.streams[key] = {"object": self.label(stream), "filters": [str(item) for item in filters], "decodedByteLength": len(decoded), "decodedSha256": hashlib.sha256(decoded).hexdigest()}
        return decoded

    def group(self, value):
        if value is None:
            return None
        group = dictionary(value, "transparency group")
        require(group.get("/S") == "/Transparency", "unsupported group subtype")
        color_space = str(group["/CS"]) if "/CS" in group else None
        require(color_space is None or color_space in COLOR, "unsupported transparency group color space")
        return {"subtype": "/Transparency", "isolated": boolean(group.get("/I", False), "group I"), "knockout": boolean(group.get("/K", False), "group K"), "colorSpace": color_space}

    def scan_image(self, value, depth=0):
        image = dictionary(value, "image")
        key = object_key(image)
        require(depth <= MAX_DEPTH and key not in self.active_images, "cyclic/deep image soft mask")
        if key in self.images:
            return self.images[key]
        require(isinstance(image, StreamObject) and image.get("/Subtype") == "/Image", "image resource is not an Image stream")
        require(not boolean(image.get("/ImageMask", False), "ImageMask"), "stencil images are outside the writer profile")
        require("/Mask" not in image and "/Matte" not in image, "explicit image masks/Matte are outside the writer profile")
        self.active_images.add(key)
        try:
            width = integer(image.get("/Width"), "image Width", 1, 65536)
            height = integer(image.get("/Height"), "image Height", 1, 65536)
            require(width*height <= MAX_IMAGE_PIXELS, "image pixel count exceeds inspection limit")
            require(integer(image.get("/BitsPerComponent"), "image BitsPerComponent", 1, 16) == 8, "only 8-bit image samples are supported")
            color_space = str(resolve(image.get("/ColorSpace")))
            require(color_space in COLOR, "unsupported image color space")
            components, mode = COLOR[color_space]
            decode = numbers(image.get("/Decode", [0, 1]*components), components*2, "image Decode")
            require(all(0 <= item <= 1 for item in decode), "image Decode outside device-color range")
            data = self.stream_data(image)
            filters = self.streams[key]["filters"]
            if filters == ["/DCTDecode"]:
                require(data.endswith(b"\xff\xd9"), "JPEG image has no complete end marker")
                with Image.open(io.BytesIO(data)) as decoded:
                    require(decoded.format == "JPEG", "DCTDecode data is not JPEG")
                    require(decoded.size == (width, height) and decoded.mode == mode, "JPEG dimensions/color components differ from PDF declaration")
                    decoded.load()
                    pixels = decoded.tobytes()
            else:
                require(len(data) == width*height*components, "image decoded sample byte length mismatch")
                with Image.frombytes(mode, (width, height), data) as decoded:
                    decoded.load()
                    pixels = decoded.tobytes()
            require(len(pixels) == width*height*components, "image full decode byte length mismatch")
            mask_id = None
            if "/SMask" in image:
                mask = self.scan_image(image.raw_get("/SMask"), depth+1)
                require(mask["width"] == width and mask["height"] == height, "SMask dimensions differ from image")
                require(mask["colorSpace"] == "/DeviceGray" and mask["softMask"] is None, "SMask must be an unmasked grayscale image")
                mask_id = mask["object"]
            row = {"object": self.label(image), "width": width, "height": height, "bitsPerComponent": 8, "colorSpace": color_space, "decode": decode,
                   "filters": filters, "interpolate": boolean(image.get("/Interpolate", False), "image Interpolate"),
                   "decodedPixelBytes": len(pixels), "decodedPixelsSha256": hashlib.sha256(pixels).hexdigest(),
                   "encodedStreamSha256": hashlib.sha256(image._data).hexdigest(), "fullyDecoded": True, "softMask": mask_id}
            self.images[key] = row
            return row
        finally:
            self.active_images.remove(key)

    def scan_function(self, value, components, depth=0):
        function = dictionary(value, "shading function")
        key = object_key(function)
        require(depth <= MAX_DEPTH and key not in self.active_functions, "cyclic/deep shading function")
        if key in self.functions:
            require(self.functions[key]["components"] == components, "function reused with inconsistent color components")
            return
        self.active_functions.add(key)
        try:
            kind = integer(function.get("/FunctionType"), "FunctionType", 0, 4)
            domain = numbers(function.get("/Domain"), 2, "function Domain")
            require(domain[0] < domain[1], "function Domain must increase")
            if kind == 2:
                numbers(function.get("/C0"), components, "function C0")
                numbers(function.get("/C1"), components, "function C1")
                require(number(function.get("/N")) > 0, "function exponent must be positive")
            elif kind == 3:
                functions = resolve(function.get("/Functions"))
                require(isinstance(functions, ArrayObject) and 1 <= len(functions) <= 32, "invalid stitching function list")
                bounds = numbers(function.get("/Bounds"), len(functions)-1, "function Bounds")
                require(all(a < b for a, b in zip([domain[0]]+bounds, bounds+[domain[1]])), "stitching function bounds must increase inside Domain")
                numbers(function.get("/Encode"), len(functions)*2, "function Encode")
                for child in functions:
                    self.scan_function(child, components, depth+1)
            else:
                raise InspectionError("unsupported shading function type")
            self.functions[key] = {"object": self.label(function), "type": kind, "components": components}
        finally:
            self.active_functions.remove(key)

    def scan_shading(self, value):
        shading = dictionary(value, "shading")
        key = object_key(shading)
        if key in self.shadings:
            return
        kind = integer(shading.get("/ShadingType"), "ShadingType", 1, 7)
        require(kind in (2, 3), "unsupported shading type")
        color_space = str(resolve(shading.get("/ColorSpace")))
        require(color_space in COLOR, "unsupported shading color space")
        coords = numbers(shading.get("/Coords"), 4 if kind == 2 else 6, "shading Coords")
        if kind == 3:
            require(coords[2] >= 0 and coords[5] >= 0, "negative radial shading radius")
        self.scan_function(shading.get("/Function"), COLOR[color_space][0])
        extend = resolve(shading.get("/Extend", [False, False]))
        require(isinstance(extend, (list, ArrayObject)) and len(extend) == 2, "shading Extend must have two booleans")
        self.shadings[key] = {"object": self.label(shading), "type": kind, "colorSpace": color_space, "coords": coords, "extend": [boolean(item, "shading Extend") for item in extend]}

    def scan_font(self, value):
        font = dictionary(value, "font")
        require(font.get("/Type") == "/Font" and font.get("/Subtype") in ("/Type0", "/Type1", "/MMType1", "/TrueType", "/CIDFontType0", "/CIDFontType2"), "unsupported/invalid font resource (Type3 is outside this profile)")
        self.fonts[object_key(font)] = {"object": self.label(font), "subtype": str(font["/Subtype"]), "baseFont": str(font.get("/BaseFont", ""))}

    def scan_state(self, value):
        state = dictionary(value, "ExtGState")
        require(state.get("/Type", "/ExtGState") == "/ExtGState", "invalid graphics state type")
        require(state.get("/SMask", "/None") == "/None", "ExtGState soft masks are outside the writer profile")
        row = {"object": self.label(state)}
        for key in ("/ca", "/CA"):
            if key in state:
                row[key] = number(state[key], key)
                require(0 <= row[key] <= 1, "graphics opacity out of range")
        if "/BM" in state:
            require(state["/BM"] in BLENDS, "unsupported blend mode")
            row["/BM"] = str(state["/BM"])
        self.ext_states[object_key(state)] = row

    def scan_resources(self, value, depth=0):
        require(depth <= MAX_DEPTH, "resource nesting exceeds inspection limit")
        resources = dictionary(value, "Resources")
        require(not resources.get("/Pattern") and not resources.get("/ColorSpace"), "named color spaces/patterns are outside the writer profile")
        handlers = {"/Font": self.scan_font, "/Shading": self.scan_shading, "/ExtGState": self.scan_state}
        for category, handler in handlers.items():
            for item in dictionary(resources.get(category, DictionaryObject()), category).values():
                handler(item)
        for item in dictionary(resources.get("/XObject", DictionaryObject()), "XObject").values():
            obj = dictionary(item, "XObject entry")
            if obj.get("/Subtype") == "/Image":
                self.scan_image(item)
            elif obj.get("/Subtype") == "/Form":
                self.scan_form(item, depth+1)
            else:
                raise InspectionError("unsupported XObject subtype")
        return resources

    def scan_form(self, value, depth=0):
        form = dictionary(value, "Form")
        key = object_key(form)
        require(depth <= MAX_DEPTH and key not in self.active_forms, "cyclic/deep Form resources")
        if key in self.forms:
            return self.forms[key]
        require(isinstance(form, StreamObject) and form.get("/Subtype") == "/Form", "invalid Form stream")
        require(integer(form.get("/FormType", 1), "FormType", 1, 1) == 1, "unsupported FormType")
        self.active_forms.add(key)
        try:
            bbox = self.box(form.get("/BBox"), "Form BBox")
            transform = numbers(form.get("/Matrix", IDENTITY), 6, "Form Matrix")
            resources = self.scan_resources(form.get("/Resources", DictionaryObject()), depth+1)
            operations = Counter()
            for operands, operator in self.validated_operations(form, resources):
                operations[operator] += 1
            row = {"object": self.label(form), "bbox": bbox, "matrix": transform, "transparencyGroup": self.group(form.get("/Group")), "bodyOperatorCounts": dict(sorted(operations.items()))}
            self.forms[key] = row
            return row
        finally:
            self.active_forms.remove(key)

    def content_operations(self, value):
        value = resolve(value)
        if isinstance(value, ArrayObject):
            for stream in value:
                require(isinstance(resolve(stream), StreamObject), "Contents arrays must contain streams, not recursive/nested arrays")
                yield from self.content_operations(stream)
            return
        if value is None or isinstance(value, NullObject):
            return
        self.stream_data(value)
        for operands, raw_operator in ContentStream(value, self.reader).operations:
            self.operations += 1
            require(self.operations <= MAX_OPERATIONS, "operator count exceeds inspection limit")
            require(raw_operator != b"INLINE IMAGE", "inline images are outside the writer profile")
            try:
                operator = raw_operator.decode("ascii")
            except UnicodeDecodeError as error:
                raise InspectionError("non-ASCII content operator") from error
            yield operands, operator

    def resource(self, resources, category, name):
        require(isinstance(name, NameObject), "resource operand must be a PDF name")
        table = dictionary(resources.get(category, DictionaryObject()), category)
        require(name in table, f"missing {category} resource {name}")
        return table.raw_get(name)

    def validate_operator(self, operands, operator, resources):
        require(operator in ARITY, f"unsupported content operator {operator}")
        require(len(operands) == ARITY[operator], f"wrong operand count for {operator}")
        if operator in PATH or operator in ("cm", "rg", "RG", "g", "G", "k", "K", "w", "J", "j", "M", "i", "Tm", "Td", "TD", "Tr", "Ts", "Tc", "Tw", "Tz", "TL"):
            for operand in operands:
                number(operand, operator)
        if operator in ("Do", "sh", "gs", "Tf"):
            category = {"Do": "/XObject", "sh": "/Shading", "gs": "/ExtGState", "Tf": "/Font"}[operator]
            self.resource(resources, category, operands[0])
        if operator == "Tf":
            number(operands[1], "font size")
        if operator in ("Tj", "'", '"'):
            require(isinstance(operands[-1], (TextStringObject, ByteStringObject)), "text paint operand must be a PDF string")
            if operator == '"':
                number(operands[0], "word spacing")
                number(operands[1], "character spacing")
        if operator == "TJ":
            require(isinstance(operands[0], ArrayObject), "TJ operand must be an array")
            for item in operands[0]:
                if not isinstance(item, (TextStringObject, ByteStringObject)):
                    number(item, "TJ adjustment")
        if operator == "d":
            require(isinstance(operands[0], ArrayObject), "dash pattern must be an array")
            values = [number(item, "dash") for item in operands[0]]
            require(all(item >= 0 for item in values) and (not values or any(values)), "invalid dash pattern")
            require(number(operands[1], "dash phase") >= 0, "negative dash phase")

    def validated_operations(self, content, resources):
        graphics, text_open, marked = 0, False, 0
        for operands, operator in self.content_operations(content):
            self.validate_operator(operands, operator, resources)
            if operator == "q":
                graphics += 1
                require(graphics <= MAX_DEPTH, "graphics state stack too deep")
            elif operator == "Q":
                graphics -= 1
                require(graphics >= 0, "graphics state stack underflow")
            elif operator == "BT":
                require(not text_open, "nested text object")
                text_open = True
            elif operator == "ET":
                require(text_open, "text object underflow")
                text_open = False
            elif operator in ("BMC", "BDC"):
                marked += 1
                require(marked <= MAX_DEPTH, "marked content too deep")
            elif operator == "EMC":
                marked -= 1
                require(marked >= 0, "marked content underflow")
            yield operands, operator
        require(graphics == 0 and not text_open and marked == 0, "unbalanced graphics/text/marked content state")

    @staticmethod
    def box(value, context):
        box = numbers(value, 4, context)
        require(box[2] > box[0] and box[3] > box[1], f"{context}: empty/reversed box")
        return box

    def execute(self, content, resources, state, report, active=None, depth=0):
        require(depth <= MAX_DEPTH, "content nesting exceeds inspection limit")
        active = set() if active is None else active
        stack, text_open, marked_depth = [], False, 0
        state = dict(state)
        for operands, operator in self.validated_operations(content, resources):
            report["operatorCounts"][operator] += 1
            if operator in PATH:
                report["counts"]["pathCommands"] += 1
            if operator in PAINT:
                report["counts"]["pathPaints"] += 1
            if operator in ("W", "W*"):
                report["counts"]["clips"] += 1
            if operator == "q":
                require(len(stack) < MAX_DEPTH, "graphics state stack too deep")
                stack.append(dict(state))
            elif operator == "Q":
                require(bool(stack), "graphics state stack underflow")
                state = stack.pop()
            elif operator == "cm":
                state["ctm"] = matrix_multiply(state["ctm"], numbers(operands, 6, "cm"))
                require(all(math.isfinite(value) for value in state["ctm"]), "nonfinite accumulated CTM")
            elif operator == "gs":
                gs = dictionary(self.resource(resources, "/ExtGState", operands[0]), "graphics state")
                self.scan_state(gs)
                for field, key in (("fillAlpha", "/ca"), ("strokeAlpha", "/CA"), ("blend", "/BM")):
                    if key in gs:
                        state[field] = str(gs[key]) if key == "/BM" else number(gs[key])
                report["counts"]["graphicsStateUses"] += 1
            elif operator == "sh":
                shading = self.resource(resources, "/Shading", operands[0])
                report["shadingPlacements"].append({"shading": self.label(resolve(shading)), "ctm": list(state["ctm"])})
                report["counts"]["shadingPaints"] += 1
            elif operator == "Do":
                obj = dictionary(self.resource(resources, "/XObject", operands[0]), "Do XObject")
                if obj.get("/Subtype") == "/Image":
                    image = self.scan_image(obj)
                    a, b, c, d, e, f = state["ctm"]
                    w, h = image["width"], image["height"]
                    pixel = (a/w, b/w, -c/h, -d/h, c+e, d+f)
                    report["imagePlacements"].append({"image": image["object"], "softMask": image["softMask"], "ctm": list(state["ctm"]), "pixelToPdfPt": list(pixel), "minimumDpi": effective_dpi(pixel), "fillAlpha": state["fillAlpha"], "blend": state["blend"]})
                    report["counts"]["imagePaints"] += 1
                else:
                    form = self.scan_form(obj)
                    key = object_key(obj)
                    require(key not in active, "cyclic Form invocation")
                    next_state = {**state, "ctm": matrix_multiply(state["ctm"], form["matrix"])}
                    report["formPlacements"].append({"form": form["object"], "ctm": list(next_state["ctm"]), "transparencyGroup": form["transparencyGroup"]})
                    report["counts"]["formPaints"] += 1
                    self.execute(obj, dictionary(obj.get("/Resources", DictionaryObject()), "Form Resources"), next_state, report, active | {key}, depth+1)
            elif operator == "BT":
                require(not text_open, "nested text object")
                text_open = True
            elif operator == "ET":
                require(text_open, "text object underflow")
                text_open = False
            elif operator == "Tf":
                state["font"] = self.label(resolve(self.resource(resources, "/Font", operands[0])))
                report["counts"]["fontSelections"] += 1
            elif operator in ("Tj", "TJ", "'", '"'):
                require(text_open and state.get("font"), "text paint without text object/font")
                report["counts"]["textPaints"] += 1
            elif operator in ("BMC", "BDC"):
                marked_depth += 1
                require(marked_depth <= MAX_DEPTH, "marked content too deep")
            elif operator == "EMC":
                marked_depth -= 1
                require(marked_depth >= 0, "marked content underflow")
        require(not stack and not text_open and marked_depth == 0, "unbalanced graphics/text/marked content state")

    def page_tree(self, root):
        pages, visited, active = [], set(), set()

        def visit(value, parent, inherited, depth):
            require(depth <= MAX_DEPTH, "page tree too deep")
            node = dictionary(value, "page tree node")
            key = object_key(node)
            require(key not in active and key not in visited, "cyclic/duplicate page tree node")
            visited.add(key)
            active.add(key)
            if parent is not None:
                require("/Parent" in node and object_key(resolve(node.raw_get("/Parent"))) == parent, "page tree Parent mismatch")
            else:
                require("/Parent" not in node, "root Pages must not have a Parent")
            inherited = {**inherited, **{key: node[key] for key in ("/Resources", "/MediaBox", "/CropBox", "/Rotate") if key in node}}
            if node.get("/Type") == "/Pages":
                children = resolve(node.get("/Kids"))
                require(isinstance(children, ArrayObject) and children, "Pages must have nonempty Kids")
                count = sum(visit(child, key, inherited, depth+1) for child in children)
                require(integer(node.get("/Count"), "Pages Count", 1, 20) == count, "page tree Count mismatch")
            else:
                require(node.get("/Type") == "/Page", "invalid page tree node type")
                pages.append((node, inherited))
                require(len(pages) <= 20, "page count exceeds writer profile")
                count = 1
            active.remove(key)
            return count

        visit(root, None, {}, 0)
        return pages

    def inspect_page(self, page, inherited, index):
        boxes = {}
        for key in ("/MediaBox", "/CropBox", "/TrimBox", "/BleedBox"):
            value = page.get(key, inherited.get(key))
            require(value is not None, f"page {index}: missing explicit {key}")
            boxes[key[1:]] = self.box(value, key)
        media, crop, trim, bleed = (boxes[key] for key in ("MediaBox", "CropBox", "TrimBox", "BleedBox"))
        require(media[2]-media[0] <= 14_400 and media[3]-media[1] <= 14_400, "MediaBox exceeds PDF 1.4 bounds")
        inside = lambda a, b: a[0] >= b[0]-1e-6 and a[1] >= b[1]-1e-6 and a[2] <= b[2]+1e-6 and a[3] <= b[3]+1e-6
        require(inside(crop, media) and inside(bleed, media) and inside(trim, bleed), "page boxes are not nested")
        rotate = integer(inherited.get("/Rotate", 0), "page Rotate", -36000, 36000)
        require(rotate % 90 == 0, "page Rotate is not a quarter turn")
        unit = number(page.get("/UserUnit", 1), "UserUnit")
        require(0 < unit <= 75_000, "invalid UserUnit")
        resources = self.scan_resources(inherited.get("/Resources", DictionaryObject()))
        row = {"page": index, "object": self.label(page), "boxesPt": {key: [item*unit for item in box] for key, box in boxes.items()}, "userUnit": unit,
               "rotate": rotate % 360, "transparencyGroup": self.group(page.get("/Group")), "operatorCounts": Counter(), "counts": Counter(),
               "imagePlacements": [], "formPlacements": [], "shadingPlacements": []}
        self.execute(page.get("/Contents"), resources, {"ctm": (unit, 0, 0, unit, 0, 0), "fillAlpha": 1, "strokeAlpha": 1, "blend": "/Normal"}, row)
        row["operatorCounts"] = dict(sorted(row["operatorCounts"].items()))
        row["counts"] = dict(sorted(row["counts"].items()))
        return row


class RejectPdfWarnings(logging.Handler):
    def emit(self, record):
        if record.levelno >= logging.WARNING:
            raise InspectionError("pypdf warning: " + record.getMessage())


def _inspect_bytes(data):
    require(pypdf.__version__ == "6.10.0" and PIL.__version__ == "12.3.0", "install the pinned tests/pdf/requirements.txt versions")
    require(0 < len(data) <= MAX_FILE_BYTES, "PDF input exceeds 16 MiB writer limit")
    require(data.startswith(b"%PDF-1.4"), "expected PDF 1.4 writer output")
    reader = PdfReader(io.BytesIO(data), strict=True)
    require(not reader.is_encrypted, "encrypted PDF is outside the writer profile")
    identities = validate_xref_offsets(reader, data)
    inspector = Inspector(reader)
    seen, visited, pending = set(), set(), []
    for object_id, generation in sorted(identities):
        pending.append((IndirectObject(object_id, generation, reader), 0))
    # Resolve every xref object and every nested reference, including unused
    # resources. Parent/backreferences are legitimate here; contextual walkers
    # separately reject cycles in the page tree, Form graph and SMask graph.
    while pending:
        value, depth = pending.pop()
        require(depth <= MAX_DEPTH, "object graph exceeds inspection depth")
        if isinstance(value, IndirectObject):
            identity = (value.idnum, value.generation)
            require(identity in identities, "reference is absent from xref")
            if identity in seen:
                continue
            seen.add(identity)
            value = resolve(value)
        if isinstance(value, (DictionaryObject, ArrayObject)):
            key = object_key(value)
            if key in visited:
                continue
            visited.add(key)
            if isinstance(value, StreamObject):
                inspector.stream_data(value)
            if isinstance(value, DictionaryObject):
                pending.extend((child, depth+1) for child in value.values())
                if value.get("/Subtype") == "/Image":
                    inspector.scan_image(value)
                elif value.get("/Subtype") == "/Form":
                    inspector.scan_form(value)
                elif value.get("/Type") == "/Font":
                    inspector.scan_font(value)
                elif "/ShadingType" in value:
                    inspector.scan_shading(value)
            else:
                pending.extend((child, depth+1) for child in value)
    catalog = dictionary(reader.trailer.raw_get("/Root"), "Catalog")
    require(catalog.get("/Type") == "/Catalog", "invalid Catalog")
    tree = inspector.page_tree(catalog.raw_get("/Pages"))
    require(len(reader.pages) == len(tree), "pypdf pages disagree with explicit page tree")
    pages = [inspector.inspect_page(page, inherited, index+1) for index, (page, inherited) in enumerate(tree)]
    counts = Counter(dict.fromkeys(("pathCommands", "pathPaints", "clips", "graphicsStateUses", "imagePaints", "formPaints", "shadingPaints", "fontSelections", "textPaints"), 0))
    for page in pages:
        counts.update(page["counts"])
    counts.update({"pages": len(pages), "xrefObjects": len(identities), "streams": len(inspector.streams), "imageResources": len(inspector.images), "formResources": len(inspector.forms), "fontResources": len(inspector.fonts), "shadingResources": len(inspector.shadings)})
    return {"status": "passed", "profile": "poster-pdf-1.4", "strictParse": True, "allXrefObjectsResolved": True, "allStreamsDecoded": True,
            "decodedStreamBytes": inspector.decoded_bytes, "counts": dict(sorted(counts.items())), "pages": pages,
            "images": list(inspector.images.values()), "forms": list(inspector.forms.values()), "fonts": list(inspector.fonts.values()),
            "shadings": list(inspector.shadings.values()), "functions": list(inspector.functions.values()), "graphicsStates": list(inspector.ext_states.values()),
            "text": {"fontResources": len(inspector.fonts), "textPaints": counts["textPaints"], "zeroFontsAllowedForOutlinedText": True,
                     "note": "Zero font resources is expected for outlined text; path counts alone do not prove text correctness or visual fidelity."},
            "coordinateConvention": "CTMs use unrotated PDF default-user-space points including UserUnit; source pixels have a top-left origin. Viewer Rotate does not change effective DPI."}


def inspect_bytes(data):
    handler = RejectPdfWarnings()
    logger = logging.getLogger("pypdf")
    logger.addHandler(handler)
    previous_truncation = ImageFile.LOAD_TRUNCATED_IMAGES
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            ImageFile.LOAD_TRUNCATED_IMAGES = False
            return _inspect_bytes(data)
    finally:
        ImageFile.LOAD_TRUNCATED_IMAGES = previous_truncation
        logger.removeHandler(handler)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("report", type=Path)
    args = parser.parse_args(argv)
    if args.report.suffix.lower() != ".json" or args.pdf.resolve() == args.report.resolve():
        parser.error("report must be a separate .json file")
    result = {"input": {"name": args.pdf.name}, "tools": {"python": platform.python_version(), "pypdf": pypdf.__version__, "Pillow": PIL.__version__}}
    try:
        require(args.pdf.stat().st_size <= MAX_FILE_BYTES, "PDF input exceeds 16 MiB writer limit")
        data = args.pdf.read_bytes()
        result["input"].update({"byteLength": len(data), "sha256": hashlib.sha256(data).hexdigest()})
        result.update(inspect_bytes(data))
    except Exception as error:
        result.update({"status": "failed", "error": {"type": type(error).__name__, "message": "input file could not be read" if isinstance(error, OSError) else str(error)}})
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(result, indent=2, ensure_ascii=False, sort_keys=True, allow_nan=False)+"\n", encoding="utf-8")
    print(json.dumps({"status": result["status"], "report": args.report.name, "counts": result.get("counts"), "error": result.get("error")}, ensure_ascii=False))
    return 0 if result["status"] == "passed" else 1


if __name__ == "__main__":
    sys.exit(main())
