export function createTwoPagePdfBytes(paddingBytes = 0, nested = false) {
  const stream = (label: string) => {
    const text = `BT /F1 18 Tf 40 500 Td (${label}) Tj ET\n${" ".repeat(paddingBytes)}`;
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
    stream("Cached PDF second page"),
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
