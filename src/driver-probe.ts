// Runs in a separate Node process. Never instantiate drivers or start a session.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface DriverMetadata {
  installPath?: string;
  mainClass?: string;
  pkgName?: string;
}
export type LoadResult = 'loaded' | 'missingAppium' | 'failed' | 'unknown';

async function load({
  installPath,
  mainClass,
  pkgName,
}: DriverMetadata): Promise<LoadResult> {
  if (
    typeof installPath !== 'string' ||
    !isAbsolute(installPath) ||
    typeof mainClass !== 'string' ||
    !mainClass ||
    typeof pkgName !== 'string'
  )
    return 'unknown';
  try {
    const file = join(installPath, 'package.json');
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    if (manifest.name !== pkgName || manifest.appium?.mainClass !== mainClass)
      return 'unknown';
    const entry = createRequire(file).resolve(installPath);
    const driver = await import(pathToFileURL(entry).href);
    return typeof (driver[mainClass] ?? driver.default?.[mainClass]) ===
      'function'
      ? 'loaded'
      : 'failed';
  } catch (error) {
    return error instanceof Error &&
      /Cannot find (?:package|module) ['"]appium(?:\/[^'"]*)?['"]/.test(
        error.message,
      )
      ? 'missingAppium'
      : 'failed';
  }
}

async function main() {
  const drivers: DriverMetadata[] = JSON.parse(process.argv[2]);
  const results = await Promise.all(drivers.map(load));
  process.stdout.write(`\n${JSON.stringify(results)}`, () => process.exit(0));
}
void main();
