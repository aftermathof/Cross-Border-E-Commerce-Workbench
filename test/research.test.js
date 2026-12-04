import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseFile } from '../skills/input-document/parser.js';

const require = createRequire(import.meta.url);
const Zip = createRequire(require.resolve('mammoth'))('jszip');

test('reads a Word document with Chinese text', async () => {
  const zip = new Zip();
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>参数：黑色</w:t></w:r></w:p></w:body></w:document>');
  const buffer = await zip.generateAsync({ type: 'nodebuffer' });
  const report = await parseFile({ originalname: '调研.docx', buffer });
  assert.equal(report.text, '参数：黑色');
});

test('reads text from a generated PDF', async () => {
  const stream = 'BT /F1 14 Tf 20 130 Td (Bluetooth headphones) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream'
  ];
  const offsets = [];
  let data = '%PDF-1.4\n';
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(data));
    data += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const xref = Buffer.byteLength(data);
  data += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  const report = await parseFile({ originalname: '调研.pdf', buffer: Buffer.from(data) });
  assert.equal(report.text, 'Bluetooth headphones');
});

test('rejects unsupported uploads and malformed PDF files', async () => {
  await assert.rejects(parseFile({ originalname: 'malformed.pdf', buffer: Buffer.from('bad PDF') }), { status: 422 });
  await assert.rejects(parseFile({ originalname: 'ignored.exe', buffer: Buffer.from('data') }), { status: 415 });
});
