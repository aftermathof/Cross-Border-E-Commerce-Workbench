import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import { boundedText, fail } from '../../../lib/utils.js';
import { runWorkbookPython } from '../../../lib/project-workbook.js';

function decodeSupplierText(buffer) {
  if (buffer[0]===0xff && buffer[1]===0xfe) return new TextDecoder('utf-16le').decode(buffer);
  if (buffer[0]===0xfe && buffer[1]===0xff) return new TextDecoder('utf-16be').decode(buffer);
  try { return new TextDecoder('utf-8',{fatal:true}).decode(buffer); }
  catch { return new TextDecoder('gb18030',{fatal:true}).decode(buffer); }
}

export async function parseSupplierFile(upload) {
  const ext = extname(upload?.name || '').toLowerCase();
  if (!['.docx','.xlsx','.txt'].includes(ext)) fail(415,'请选择 DOCX、XLSX 或 TXT 格式的供应商回复。');
  let text;
  try {
    if (ext === '.xlsx') {
      const script = fileURLToPath(new URL('./read-supplier-xlsx.py',import.meta.url));
      text = await runWorkbookPython(script,[],{bytes:upload.bytes});
    } else {
      const buffer = Buffer.from(upload.bytes,'base64');
      text = ext === '.docx' ? (await mammoth.extractRawText({buffer})).value : decodeSupplierText(buffer);
    }
  } catch {
    fail(422,'无法读取供应商回复，请检查文件格式、编码或加密状态。');
  }
  if (!text.trim() || /[\u0000-\u0008]/u.test(text)) fail(422,'文件中没有可读取的供应商回复正文。');
  return text.replace(/\r\n?/gu,'\n').trim();
}

export async function parseFile(file) {
  const ext = extname(file.originalname).toLowerCase();
  if (!['.docx', '.pdf', '.md', '.txt'].includes(ext)) fail(415, '请选择 DOCX、PDF、Markdown 或 TXT 文件。');
  let result;
  try {
    if (ext === '.docx') {
      result = (await mammoth.extractRawText({ buffer: file.buffer })).value;
    } else if (ext === '.pdf') {
      const parser = new PDFParse({ data: Uint8Array.from(file.buffer) });
      try { result = (await parser.getText()).text; } finally { await parser.destroy(); }
      result = result.replace(/--\s*\d+\s+of\s+\d+\s*--/giu, '');
    } else {
      result = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
    }
  } catch {
    fail(422, '无法读取所选文件。请检查文件格式、编码或加密状态。');
  }
  if (!result.trim()) fail(422, '报告没有可提取的文字，请粘贴文字或上传含文字层的文件。');
  return { ext, text: boundedText(result, 30000), truncated: result.trim().length > 30000 };
}

