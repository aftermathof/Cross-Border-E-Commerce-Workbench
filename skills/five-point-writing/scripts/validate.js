import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifySpecifications } from '../../../lib/listing-specifications.js';
export { verifySpecifications };
import { validateDescription } from '../engine.js';
import { identifierTerms } from '../../../public/js/listing-identifiers.js';

export function evaluate(raw, material = {}, {specificationsConfirmed = false} = {}) {
  const terms = material.identifiers || identifierTerms({project:material.product,sheets:{本品资料:material.facts}});
  const result = validateDescription(raw, undefined, material.market, terms);
  const allowed = new Set((material.facts || []).map((row) => row.id));
  const candidates =
    material.sellingCandidates && new Map(material.sellingCandidates.map((row) => [row.id, row]));
  const usedCandidates = new Set();
  const seen = new Set();
  const points = result.points.map((point, index) => {
    const key = point.text
      .toLowerCase()
      .normalize('NFC')
      .replace(/[\p{P}\s]/gu, '');
    if (seen.has(key)) throw Error('五点中出现重复正文，请改用不同的本品收益。');
    seen.add(key);
    const cited = raw.points[index].factIds;
    if (cited === undefined && !candidates) {
      if (material.facts && !specificationsConfirmed) verifySpecifications(point, { ...material, preserveUnits:true, checkTranslation:true });
      return point;
    }
    if (!Array.isArray(cited) || !cited.length || cited.some((id) => !allowed.has(id))) {
      throw Error('每条所引事实编号必须属于本次提供的已确认本品资料。');
    }
    if (!specificationsConfirmed) verifySpecifications(point, {
      ...material, preserveUnits:true, checkTranslation:true, citedFactIds:cited
    });
    if (!candidates) return { ...point, factIds: [...new Set(cited)] };
    const candidate = candidates.get(raw.points[index].candidateId);
    if (!candidate || usedCandidates.has(candidate.id))
      throw Error('每条五点必须引用一个不同的已入选卖点编号。');
    if (cited.some(id => candidates.has(id) && id !== candidate.id)) throw Error('只能引用当前卖点的用户确认。');
    if (cited.some(id => !candidate.factIds?.includes(id)))
      throw Error('本条事实编号须来自其入选卖点的支持证据。');
    usedCandidates.add(candidate.id);
    return {
      ...point,
      candidateId: candidate.id,
      candidateVersion: candidate.version,
      factIds: [...new Set(cited)]
    };
  });
  return { text: points.map((p) => p.text).join('\n'), zh: points.map((p) => p.zh).join('\n'), points };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const input = JSON.parse(
      Buffer.concat(chunks)
        .toString('utf8')
        .replace(/^\uFEFF/u, '')
    );
    console.log(JSON.stringify(evaluate(input.raw, input.material)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
