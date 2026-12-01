import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTuiState, renderDashboardSnapshot, renderPublishSnapshot } from './tui-state.mjs';
import * as productionApi from './production-api.mjs';

const defaultServices = { ...productionApi, loadTuiState };

export const main = async ({ args = process.argv.slice(2), services = defaultServices, renderApp, stdout = process.stdout, signal } = {}) => {
  if (args[0] === '--snapshot') {
    const modeIndex = args.indexOf('--mode');
    const mode = modeIndex >= 0 ? args[modeIndex + 1] : 'dashboard';
    try {
      stdout.write(`${mode === 'publish' ? renderPublishSnapshot() : renderDashboardSnapshot(await services.loadTuiState())}\n`);
    } finally {
      await services.stopProductionRuntime().catch(() => {});
    }
    return;
  }
  if (args[0] === 'panel' && args.includes('--once')) {
    try {
      stdout.write(`${renderDashboardSnapshot(await services.loadTuiState())}\n`);
    } finally {
      await services.stopProductionRuntime().catch(() => {});
    }
    return;
  }
  if (args[0] === 'doctor') {
    try {
      const result = await services.runDoctor();
      process.exitCode = (services.doctorExitCode || productionApi.doctorExitCode)(result);
      stdout.write(args.includes('--json') ? `${JSON.stringify(result, null, 2)}\n` : `${JSON.stringify(result)}\n`);
    } finally {
      await services.stopProductionRuntime().catch(() => {});
    }
    return;
  }
  const existingRuntimePolicy = args.includes('--reuse-existing')
    ? 'reuse'
    : args.includes('--replace-existing')
      ? 'replace'
      : null;
  const unknownArgs = args.filter((argument) => !['--reuse-existing', '--replace-existing'].includes(argument));
  if (unknownArgs.length) throw new Error('The production tester exposes only TUI, panel --once, doctor, --snapshot, --reuse-existing, and --replace-existing commands.');
  const { runInteractiveTui } = await import('./app.mjs');
  return runInteractiveTui({ services, renderApp, stdout, signal, existingRuntimePolicy });
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
