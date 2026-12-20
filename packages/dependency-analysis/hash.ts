import { hash, sourceText, RegistrationError } from './registration.ts';
import { pinImports } from './pins.ts';

const files = process.argv.slice(2);
const expand = files[0] === '--include-imports';
if (expand) files.shift();
if (!files.length || files.some(f => !/\.tsx?$/.test(f))) {
  console.error('Supply [--include-imports] followed by one or more reviewed .ts or .tsx files.');
  process.exitCode = 2;
} else {
  try {
    const pins = expand ? pinImports(process.cwd(),files) :
      Object.fromEntries(files.map(f => [f.replaceAll('\\','/').replace(/^\.\//,''),hash(sourceText(f))]));
    console.log(JSON.stringify(pins,null,2));
  } catch (e) {
    console.error(e instanceof RegistrationError
      ? e.message : 'Could not read one or more source files within the snapshot limits.');
    process.exitCode = 2;
  }
}
