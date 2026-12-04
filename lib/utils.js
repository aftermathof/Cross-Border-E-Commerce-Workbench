import { readFile } from 'node:fs/promises';

export const json = async file => JSON.parse(await readFile(file, 'utf8'));
export const countChars = text => [...text.normalize('NFC')].length;
export const oneLine = value => typeof value === 'string' ? value.normalize('NFC').replace(/\s+/gu, ' ').trim() : '';
export const normalized = value => oneLine(value).toLowerCase();
export function boundedText(value, max) {
  const prefix = typeof value === 'string' ? value.trim().slice(0, max) : '';
  return prefix.replace(/[\uD800-\uDBFF]$/u, '');
}

export function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function terms(value, limit = 35) {
  const entries = typeof value === 'string' ? value.split(/[\n,，;；、]+/u) : Array.isArray(value) ? value : [];
  const seen = new Set();
  return entries.map(oneLine).filter(entry => {
    const key = normalized(entry);
    if (!key || seen.has(key) || countChars(entry) > 200) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);
}
