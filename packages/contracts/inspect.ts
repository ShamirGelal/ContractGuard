import { ContractError, loadContract } from './index.ts';

const [file, option, root, ...rest] = process.argv.slice(2);
if (!file || rest.length || (option !== undefined && (option !== '--root' || !root))) {
  console.error('Usage: npm run inspect -- <contract.json|yaml|yml> [--root <directory>]');
  process.exitCode = 2;
} else {
  try {
    console.log(JSON.stringify(await loadContract(file, { root }), null, 2));
  } catch (error) {
    console.error(error instanceof ContractError ? error.code + ': ' + error.message : String(error));
    process.exitCode = 2;
  }
}
