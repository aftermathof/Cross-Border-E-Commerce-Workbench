import { extname } from 'node:path';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import { boundedText, fail } from '../../lib/utils.js';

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

