import { numberedSupplierQuestions, supplierQuestionHistory, supplierQuestionLabel } from '../../../public/js/supplement-questions.js';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const book = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const facts = book.sheets['本品资料'];
const labels = new Map(facts.filter(row=>row.superseded).map(row=>[row.id,null]));
const batches = new Set(facts.map(row=>row.batch).filter(batch=>batch && batch !== book.project.batch));
for (const batch of batches) {
  const historical = {...book,project:{batch}};
  for (const {row} of supplierQuestionHistory(historical)) {
    if (row.batch === batch) labels.set(row.id,null);
  }
}
for (const item of numberedSupplierQuestions(book)) labels.set(item.row.id,supplierQuestionLabel(item));
process.stdout.write(JSON.stringify(Object.fromEntries(labels)));
