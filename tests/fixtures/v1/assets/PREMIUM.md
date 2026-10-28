# Premium template imagery

All three templates use independent source media. Headlines, copy, rules, and
background panels remain editable Poster elements. There is no runtime AI or
remote media request. The manifest pins the exact JPEG bytes; build and sandbox
loading validate the file format, dimensions, length, and SHA-256 before use.

## Photography magazine — atelier-still-life.jpg

- Generated for this project with the Canva image-generation connector on 2026-10-26.
- [Open generated image](https://www.canva.com/M/MAHZHtUyT-8?utm_source=OC-AaBlKrqBJJNF&utm_campaign=agent_connector_create_image_asset_opened)
- Original: 1088 × 1456 PNG (Canva's download filename has a `.jpg` suffix).
- Composition: olive branch, ceramic vase, pear, linen, directional window light.
- This is AI-generated imagery, not a captured photograph or stock photo. The
  generation service's applicable terms apply; no exclusive ownership is claimed.

## Product campaign — coffee-still-life.jpg

- Generated for this project with the Canva image-generation connector on 2026-10-26.
- [Open generated image](https://www.canva.com/M/MAHZHsdQAgw?utm_source=OC-AaBlKrqBJJNF&utm_campaign=agent_connector_create_image_asset_opened)
- Original: 1088 × 1456 PNG (Canva's download filename has a `.jpg` suffix).
- Composition: terracotta dripper, glass carafe, matching cup, warm yellow backdrop.
- AI-generated imagery under the generation service's applicable terms.
- The template is an editable concept campaign; it does not advertise an actual
  brand, make product performance claims, or invent a price or checkout link.

The exact successful prompts are retained in `premium-prompts.json`.

## Cultural exhibition — anna-atkins-ferns.jpg

- Anna Atkins (1799–1871), *Ferns. Specimen of Cyanotype*, 1840s.
- National Gallery of Art, Washington, D.C., accession 2007.15.1;
  R. K. Mellon Family Foundation.
- [Institution record](https://purl.org/nga/collection/artobject/136477)
- [Source and license](https://commons.wikimedia.org/wiki/File:Anna_Atkins,_Ferns._Specimen_of_Cyanotype,_1840s,_NGA_136477.jpg)
- [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)
- Original: 3101 × 4000 JPEG, 9,821,189 bytes; SHA-256
  `6634f46a691a9890eb38539bfce0daae9b934b425f2b8bfc6a71c3c48ad47541`.
- The museum donated the image under its open-access project. The Commons file
  description and imageinfo metadata both explicitly identify CC0.
- Bundled derivative: 1200 × 1548 JPEG. Original color and composition retained;
  historical handwritten captions remain part of the source artwork. The template
  adds separate editable Chinese/English typography. It is an exhibition concept,
  not an announcement of an actual museum event or institutional endorsement.

## Processing and limits

`premium-provenance.json` records original and derived file digests, dimensions,
byte counts, tool versions, and transform settings. Images were normalized to
sRGB without enlargement, then encoded with Sharp JPEG quality 80, 4:4:4 chroma,
and mozjpeg. No crop, recoloring, or generated text was baked into the images.
The generated photographs retain their source dimensions; a 1200 × 1600 canvas
or a 2× export does not add source detail. These are screen-oriented templates,
not a claim of print-ready photography or CMYK output.
