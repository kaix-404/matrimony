/**
 * Removes the JDK toolchain resolver that React Native's Gradle plugin applies
 * to itself.
 *
 * `node_modules/@react-native/gradle-plugin/settings.gradle.kts` applies
 * `org.gradle.toolchains.foojay-resolver-convention`, which Gradle must fetch
 * from the plugin portal before it can configure anything. That download failed
 * on three runs in a row (16:40, 16:46 and 16:49 on 10 December 2026) while the
 * artifact itself answered 200, so the build now stops in 20 seconds with
 * "could not resolve plugin artifact" and says nothing about the app.
 *
 * The resolver only provisions a JDK on demand. Both build paths install their
 * own JDK before Gradle starts: GitHub Actions runs actions/setup-java with
 * temurin 17, and a developer machine builds with the JDK that runs the wrapper.
 * Nothing here needs a JDK that is not already present, so removing the plugin
 * removes the download without removing a capability the build uses.
 *
 * The file belongs to a dependency rather than to this repository, so it is
 * patched at install time (`postinstall`) instead of being committed. The patch
 * is idempotent, and it fails loudly when React Native changes the file, since
 * the failure it prevents would otherwise return as an unrelated-looking red
 * build.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER =
  '// Toolchain resolver removed by scripts/lib/patch-rn-toolchain-resolver.mjs';

const PLUGIN_LINE =
  /^plugins \{ id\("org\.gradle\.toolchains\.foojay-resolver-convention"\)\.version\("[^"]+"\) \}[ \t]*$/m;

const REPLACEMENT = `${MARKER}
//
// React Native applies the foojay toolchain resolver here so Gradle can download
// a JDK on demand. That plugin has to be fetched from the plugin portal before
// any task runs, and three CI runs in a row failed on that download alone. Every
// build installs the JDK it needs (setup-java 17 in CI, the JDK running the
// wrapper elsewhere), so on-demand provisioning is unused and the download is
// only a way for the build to fail.`;

/**
 * Returns `contents` with the plugin removed, or unchanged when the marker is
 * already there. Throws rather than guessing when the line has moved, because a
 * silent skip would put the build back behind that download.
 */
export function removeToolchainResolverPlugin(contents) {
  if (contents.includes(MARKER)) return contents;

  if (!PLUGIN_LINE.test(contents)) {
    throw new Error(
      'patch-rn-toolchain-resolver: @react-native/gradle-plugin/settings.gradle.kts no longer applies org.gradle.toolchains.foojay-resolver-convention in the form this patch knows. Re-check whether the build still needs the resolver, then delete this postinstall step rather than letting it patch a file it does not understand.',
    );
  }

  return contents.replace(PLUGIN_LINE, () => REPLACEMENT);
}

/** Path of the file to patch, resolved the way Gradle finds the plugin. */
export function findSettingsFile() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const require = createRequire(path.join(here, '..', '..', 'apps', 'mobile', 'package.json'));

  let reactNative;
  try {
    reactNative = require.resolve('react-native/package.json');
  } catch {
    return undefined;
  }

  return path.join(
    path.dirname(reactNative),
    '..',
    '@react-native',
    'gradle-plugin',
    'settings.gradle.kts',
  );
}

/** Applies the patch to the installed dependency. Called by the postinstall script. */
export function applyPatch() {
  const file = findSettingsFile();

  // A repository without react-native installed has no Gradle build to fix.
  if (file === undefined || !fs.existsSync(file)) {
    console.log(
      'patch-rn-toolchain-resolver: react-native is not installed, so there is nothing to patch.',
    );
    return;
  }

  const before = fs.readFileSync(file, 'utf8');
  const after = removeToolchainResolverPlugin(before);

  if (after === before) {
    console.log(`patch-rn-toolchain-resolver: already patched ${file}`);
    return;
  }

  fs.writeFileSync(file, after);
  console.log(`patch-rn-toolchain-resolver: removed the foojay toolchain resolver from ${file}`);
}
