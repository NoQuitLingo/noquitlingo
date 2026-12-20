export function createTwoPagePdfBytes(
  paddingBytes = 0,
  nested = false,
  secondPage: "text" | "graphic" = "text",
) {
  const stream = (label: string | null) => {
    const paint =
      label === null
        ? "0.3 g 40 500 190 18 re f"
        : `BT /F1 18 Tf 40 500 Td (${label}) Tj ET`;
    const text = `${paint}\n${" ".repeat(paddingBytes)}`;
    return `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}endstream`;
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    nested
      ? "<< /Type /Pages /Kids [8 0 R 9 0 R] /Count 2 /MediaBox [0 0 400 600] /Resources << /Font << /F1 7 0 R >> >> >>"
      : "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    ...[5, 6].map((content, index) =>
      nested
        ? `<< /Type /Page /Parent ${index + 8} 0 R /Contents ${content} 0 R >>`
        : `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Resources << /Font << /F1 7 0 R >> >> /Contents ${content} 0 R >>`,
    ),
    stream("Cached PDF first page"),
    stream(secondPage === "text" ? "Cached PDF second page" : null),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...(nested
      ? [3, 4].map(
          (page) =>
            `<< /Type /Pages /Parent 2 0 R /Count 1 /Kids [${page} 0 R] >>`,
        )
      : []),
  ];
  let document = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(document));
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(document);
  document += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  document += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("");
  document += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(document);
}

// Independent 16×16 fixtures: a lossless green JPEG2000 image and a Group-4
// fax image with a black top half and white bottom half (generated with Pillow).
// Unlike the text-only fixture, both require PDF.js's external image decoders.
export function createScannedPdfBytes() {
  const jpx = Buffer.from(
    "ff4fff51002f000000000010000000100000000000000000000000100000001000000000000000000003070101070101070101ff52000c00000001000404040001ff5c00104040484850484850484850484850ff640025000143726561746564206279204f70656e4a5045472076657273696f6e20322e352e34ff90000a0000000000260001ff93df800807c7d40204c7d40208808080808080808080808080ffd9",
    "hex",
  );
  const fax = Buffer.from("ff26a0bfffe0020020", "hex");
  const stream = (dictionary: string, bytes: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dictionary} /Length ${bytes.length} >>\nstream\n`),
      bytes,
      Buffer.from("\nendstream"),
    ]);
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /Color 5 0 R /Fax 6 0 R >> >> /Contents 4 0 R >>",
    ),
    stream(
      "",
      Buffer.from(
        "q 50 0 0 100 0 0 cm /Color Do Q\nq 50 0 0 100 50 0 cm /Fax Do Q",
      ),
    ),
    stream(
      "/Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode",
      jpx,
    ),
    stream(
      "/Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 16 /Rows 16 /BlackIs1 true >>",
      fax,
    ),
  ];
  const parts = [Buffer.from("%PDF-1.4\n")];
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.concat(parts).length);
    parts.push(
      Buffer.from(`${index + 1} 0 obj\n`),
      object,
      Buffer.from("\nendobj\n"),
    );
  }
  const xref = Buffer.concat(parts).length;
  parts.push(
    Buffer.from(
      `xref\n0 ${offsets.length}\n0000000000 65535 f \n` +
        offsets
          .slice(1)
          .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
          .join("") +
        `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}
