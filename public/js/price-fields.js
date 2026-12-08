// Project data can contain either column name, including rows edited in Excel.
export function recordedPrice(row) {
  const value = String(row.价格 ?? '').trim() ? row.价格 : row.折后价;
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

export function isPriceDimension(name) {
  return /价格|售价|折后价|成交价|到手价|性价比|价差|价位|报价|定价|促销力度|优惠力度|price|pricing|precio|preço/iu.test(String(name ?? ''));
}
