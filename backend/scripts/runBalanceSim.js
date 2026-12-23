import {
  simulateMatch,
  runBalanceSimulation,
  formatBalanceReport,
} from '../services/engine/index.js';

const rawCount = process.argv[2];
const matchesCount = rawCount ? Number(rawCount) : 500;

if (!Number.isInteger(matchesCount) || matchesCount <= 0) {
  console.error('Usage: node backend/scripts/runBalanceSim.js [matchesCount]');
  process.exit(1);
}

const report = runBalanceSimulation({
  simulateMatchFn: simulateMatch,
  matchesCount,
});

console.log(formatBalanceReport(report));
