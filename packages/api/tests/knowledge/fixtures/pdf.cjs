function createPdf(pageCount = 1) {
  const content = [
    '0.03 0.38 0.31 rg 48 714 499 76 re f',
    '1 1 1 rg BT /F1 23 Tf 66 750 Td (Air Quality Knowledge) Tj ET',
    '0.12 0.18 0.23 rg BT /F1 12 Tf 48 668 Td',
    '(PDF preview verification - sample document) Tj',
    '0 -36 Td (1. Original pages and layout are preserved.) Tj',
    '0 -28 Td (2. Access follows the knowledge base management permissions.) Tj',
    '0 -28 Td (3. This document contains demonstration content only.) Tj',
    '0 -54 Td (Monitoring indicators) Tj',
    '0 -28 Td (PM2.5     PM10     O3     NO2     SO2     CO) Tj',
    '0 -54 Td (Sample file - not business data) Tj ET',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  if (pageCount === 2) {
    objects[1] = '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>';
    const second = content.replace('Air Quality Knowledge', 'Sources and Methods');
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>',
      `<< /Length ${Buffer.byteLength(second)} >>\nstream\n${second}\nendstream`,
    );
  }
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf);
}
module.exports = { createPdf };
