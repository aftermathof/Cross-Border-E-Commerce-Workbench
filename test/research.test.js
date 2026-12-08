import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseFile, parseSupplierFile } from '../skills/input-document/scripts/parser.js';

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
  assert.equal(await parseSupplierFile({name:'资料.DOCX',bytes:buffer.toString('base64')}),'参数：黑色');
});

test('供应商 XLSX 保留工作表、表头、同行问答及数值，TXT 接受 UTF-16', async () => {
  const zip = new Zip();
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>');
  zip.file('xl/workbook.xml','<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets><sheet name="产品规格" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="'+rel+'/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
  zip.file('xl/worksheets/sheet1.xml','<worksheet xmlns="'+ns+'"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>参数</t></is></c><c r="B1" t="inlineStr"><is><t>答复</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>线长（米）</t></is></c><c r="B2"><v>2.5</v></c></row></sheetData></worksheet>');
  assert.equal(await parseSupplierFile({name:'规格.xlsx',bytes:await zip.generateAsync({type:'base64'})}),
    '[产品规格]\n参数\t答复\n线长（米）\t2.5');
  const bytes = Buffer.from('\uFEFF插头：两脚','utf16le').toString('base64');
  assert.equal(await parseSupplierFile({name:'规格.txt',bytes}),'插头：两脚');
  await assert.rejects(parseSupplierFile({name:'规格.pdf',bytes}),{status:415});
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
