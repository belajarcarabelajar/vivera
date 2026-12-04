import { readFileSync, writeFileSync } from 'node:fs';
import { average } from './stats.mjs';

const scores = JSON.parse(readFileSync(new URL('./scores.json', import.meta.url), 'utf8'));
const lines = [`Scores: ${scores.length}`, `Average score: ${average(scores).toFixed(1)}`];
writeFileSync(new URL('./report.txt', import.meta.url), lines.join('\n') + '\n');
