"""Parser guard tests use in-memory PDF objects; no PDF file is authored."""
from collections import Counter
import io
import math
from types import SimpleNamespace
import unittest
import zlib

from PIL import Image
from pypdf.generic import (
    ArrayObject, BooleanObject, DecodedStreamObject, DictionaryObject,
    EncodedStreamObject, FloatObject, NameObject, NumberObject,
)

from inspect_pdf import Inspector, InspectionError, IDENTITY, effective_dpi, validate_xref_offsets


def array(values):
    return ArrayObject([FloatObject(value) for value in values])


def dictionary(**values):
    return DictionaryObject({NameObject("/"+key): value for key, value in values.items()})


def stream(data=b"", **values):
    result = DecodedStreamObject()
    result.set_data(data)
    result.update(dictionary(**values))
    return result


def image(width=2, height=2, color="/DeviceRGB", data=None):
    components = {"/DeviceRGB": 3, "/DeviceGray": 1, "/DeviceCMYK": 4}[color]
    return stream(bytes(range(width*height*components)) if data is None else data,
                  Type=NameObject("/XObject"), Subtype=NameObject("/Image"),
                  Width=NumberObject(width), Height=NumberObject(height),
                  BitsPerComponent=NumberObject(8), ColorSpace=NameObject(color))


def form(data=b"q Q", resources=None, matrix=IDENTITY):
    return stream(data, Type=NameObject("/XObject"), Subtype=NameObject("/Form"),
                  FormType=NumberObject(1), BBox=array([0, 0, 100, 100]),
                  Matrix=array(matrix), Resources=resources or DictionaryObject())


def report():
    return {"counts": Counter(), "operatorCounts": Counter(), "imagePlacements": [], "formPlacements": [], "shadingPlacements": []}


def state():
    return {"ctm": IDENTITY, "fillAlpha": 1, "strokeAlpha": 1, "blend": "/Normal"}


class ImageValidationTests(unittest.TestCase):
    def test_decodes_all_rgb_and_soft_mask_samples(self):
        base, mask = image(), image(color="/DeviceGray", data=bytes([0, 64, 128, 255]))
        base[NameObject("/SMask")] = mask
        inspector = Inspector()
        row = inspector.scan_image(base)
        self.assertEqual(len(inspector.images), 2)
        self.assertEqual(row["decodedPixelBytes"], 12)
        self.assertEqual(row["softMask"], inspector.label(mask))
        self.assertTrue(all(item["fullyDecoded"] for item in inspector.images.values()))

    def test_rejects_mismatched_mask_dimensions(self):
        base = image()
        base[NameObject("/SMask")] = image(width=1, color="/DeviceGray")
        with self.assertRaisesRegex(InspectionError, "SMask dimensions"):
            Inspector().scan_image(base)

    def test_rejects_non_grayscale_soft_mask(self):
        base = image()
        base[NameObject("/SMask")] = image()
        with self.assertRaisesRegex(InspectionError, "grayscale"):
            Inspector().scan_image(base)

    def test_rejects_soft_mask_cycle(self):
        base = image(color="/DeviceGray")
        base[NameObject("/SMask")] = base
        with self.assertRaisesRegex(InspectionError, "cyclic"):
            Inspector().scan_image(base)

    def test_rejects_wrong_raw_sample_length(self):
        with self.assertRaisesRegex(InspectionError, "sample byte length"):
            Inspector().scan_image(image(data=b"short"))

    def test_jpeg_requires_complete_decode_and_matching_declared_color(self):
        encoded = io.BytesIO()
        with Image.new("RGB", (2, 2), (25, 100, 230)) as picture:
            picture.save(encoded, format="JPEG")
        base = EncodedStreamObject()
        base.update(image())
        base[NameObject("/Filter")] = NameObject("/DCTDecode")
        base._data = encoded.getvalue()
        self.assertEqual(Inspector().scan_image(base)["decodedPixelBytes"], 12)
        base[NameObject("/ColorSpace")] = NameObject("/DeviceGray")
        with self.assertRaisesRegex(InspectionError, "color components"):
            Inspector().scan_image(base)

    def test_rejects_truncated_flate_without_tolerant_recovery(self):
        encoded = EncodedStreamObject()
        encoded[NameObject("/Filter")] = NameObject("/FlateDecode")
        encoded._data = zlib.compress(b"q Q")[:-1]
        with self.assertRaisesRegex(InspectionError, "truncated"):
            Inspector().stream_data(encoded)


class StructureValidationTests(unittest.TestCase):
    def test_xref_offset_must_identify_the_exact_object_header(self):
        # Header/table fragments exercise the offset validator, not a generated PDF.
        data = b"1 0 obj\nxref\n"
        reader = SimpleNamespace(xref_objStm={}, trailer={"/Size": 2}, xref={0: {1: 0}}, _startxref=8)
        self.assertEqual(validate_xref_offsets(reader, data), {(1, 0)})
        reader.xref[0][1] = 1
        with self.assertRaisesRegex(InspectionError, "offset/header mismatch"):
            validate_xref_offsets(reader, data)

    def test_xref_rejects_wrong_generation_and_startxref(self):
        data = b"1 0 obj\nxref\n"
        reader = SimpleNamespace(xref_objStm={}, trailer={"/Size": 2}, xref={1: {1: 0}}, _startxref=8)
        with self.assertRaisesRegex(InspectionError, "offset/header mismatch"):
            validate_xref_offsets(reader, data)
        reader._startxref = 9
        with self.assertRaisesRegex(InspectionError, "startxref"):
            validate_xref_offsets(reader, data)

    def test_rejects_recursive_form_resources_even_if_never_invoked(self):
        recursive = form()
        recursive[NameObject("/Resources")] = dictionary(XObject=dictionary(Self=recursive))
        with self.assertRaisesRegex(InspectionError, "cyclic/deep Form"):
            Inspector().scan_form(recursive)

    def test_rejects_deep_form_resource_graph(self):
        nested = form()
        for _ in range(65):
            nested = form(resources=dictionary(XObject=dictionary(Child=nested)))
        with self.assertRaisesRegex(InspectionError, "deep|nesting"):
            Inspector().scan_form(nested)

    def test_rejects_unbalanced_unused_form(self):
        with self.assertRaisesRegex(InspectionError, "underflow"):
            Inspector().scan_form(form(b"Q"))

    def test_rejects_missing_xobject_and_bad_operator_arity(self):
        for data, message in [(b"/Missing Do", "missing /XObject"), (b"1 2 cm", "operand count"), (b"1 invented", "unsupported content")]:
            with self.subTest(data=data), self.assertRaisesRegex(InspectionError, message):
                Inspector().scan_form(form(data))

    def test_rejects_recursive_contents_array(self):
        content = ArrayObject()
        content.append(content)
        with self.assertRaisesRegex(InspectionError, "recursive/nested"):
            list(Inspector().content_operations(content))

    def test_page_tree_rejects_wrong_count_parent_duplicate_and_cycle(self):
        root = dictionary(Type=NameObject("/Pages"), Count=NumberObject(1), Kids=ArrayObject())
        page = dictionary(Type=NameObject("/Page"), Parent=root)
        root[NameObject("/Kids")] = ArrayObject([page])
        self.assertEqual(len(Inspector().page_tree(root)), 1)
        root[NameObject("/Count")] = NumberObject(2)
        with self.assertRaisesRegex(InspectionError, "Count mismatch"):
            Inspector().page_tree(root)
        root[NameObject("/Kids")] = ArrayObject([page, page])
        with self.assertRaisesRegex(InspectionError, "duplicate"):
            Inspector().page_tree(root)
        root[NameObject("/Kids")] = ArrayObject([root])
        with self.assertRaisesRegex(InspectionError, "cyclic"):
            Inspector().page_tree(root)
        root[NameObject("/Kids")] = ArrayObject([page])
        page[NameObject("/Parent")] = DictionaryObject()
        with self.assertRaisesRegex(InspectionError, "Parent mismatch"):
            Inspector().page_tree(root)


class PlacementValidationTests(unittest.TestCase):
    def test_nested_form_uses_accumulated_ctm_and_top_left_pixel_matrix(self):
        inspector = Inspector()
        picture = image(width=8, height=15, data=bytes(8*15*3))
        child = form(b"q 4 0 0 5 0 0 cm /Picture Do Q", dictionary(XObject=dictionary(Picture=picture)), (2, 0, 0, 3, 10, 20))
        resources = dictionary(XObject=dictionary(Child=child))
        inspector.scan_resources(resources)
        output = report()
        inspector.execute(stream(b"q 72 0 0 72 0 0 cm /Child Do Q /Child Do"), resources, state(), output)
        self.assertEqual(output["counts"]["imagePaints"], 2)
        self.assertEqual(len(inspector.images), 1)
        first, second = output["imagePlacements"]
        self.assertEqual(first["ctm"], [576, 0, 0, 1080, 720, 1440])
        self.assertEqual(first["pixelToPdfPt"], [72, 0, 0, -72, 720, 2520])
        self.assertAlmostEqual(first["minimumDpi"], 1)
        self.assertAlmostEqual(second["minimumDpi"], 72)

    def test_dpi_uses_singular_value_for_shear_and_allows_reflection(self):
        self.assertAlmostEqual(effective_dpi((1, 0, 1, 1, 0, 0)), 72/((1+math.sqrt(5))/2))
        self.assertAlmostEqual(effective_dpi((-.24, 0, 0, .24, 0, 0)), 300)
        with self.assertRaisesRegex(InspectionError, "degenerate"):
            effective_dpi((1, 1, 1, 1, 0, 0))

    def test_counts_paths_inside_each_form_invocation_and_records_isolation(self):
        child = form(b"0 0 m 10 0 l 10 10 l h f")
        child[NameObject("/Group")] = dictionary(S=NameObject("/Transparency"), I=BooleanObject(True), K=BooleanObject(False), CS=NameObject("/DeviceRGB"))
        resources = dictionary(XObject=dictionary(Child=child))
        inspector = Inspector()
        inspector.scan_resources(resources)
        output = report()
        inspector.execute(stream(b"/Child Do /Child Do"), resources, state(), output)
        self.assertEqual(output["counts"]["pathCommands"], 8)
        self.assertEqual(output["counts"]["pathPaints"], 2)
        self.assertTrue(output["formPlacements"][0]["transparencyGroup"]["isolated"])


if __name__ == "__main__":
    unittest.main()
