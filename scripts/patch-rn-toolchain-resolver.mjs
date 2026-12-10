/**
 * Runs on install (`postinstall` in package.json).
 *
 * The work and the reason for it are in scripts/lib/patch-rn-toolchain-resolver.mjs,
 * which is also where the tests live. A failing patch has to fail the install:
 * the build it protects would otherwise turn red twenty seconds into Gradle
 * with an error that names a plugin rather than this repository.
 */
import { applyPatch } from './lib/patch-rn-toolchain-resolver.mjs';

try {
  applyPatch();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
