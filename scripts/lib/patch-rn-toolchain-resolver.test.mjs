/**
 * Tests for the install-time patch that keeps the Android build off the plugin
 * portal.
 *
 * The patch edits a file inside a dependency, so the two ways it can go wrong are
 * both quiet: it edits nothing and the build fails on a download again, or it
 * edits the wrong shape of file and the failure looks like a Gradle fault.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { MARKER, removeToolchainResolverPlugin } from './patch-rn-toolchain-resolver.mjs';

const SETTINGS = `pluginManagement {
  repositories {
    mavenCentral()
    google()
    gradlePluginPortal()
  }
}

plugins { id("org.gradle.toolchains.foojay-resolver-convention").version("1.0.0") }

include(
    ":react-native-gradle-plugin",
    ":settings-plugin",
)
`;

describe('removeToolchainResolverPlugin', () => {
  test('removes the resolver and leaves the rest of the settings file alone', () => {
    const patched = removeToolchainResolverPlugin(SETTINGS);

    assert.equal(patched.includes('foojay-resolver-convention").version'), false);
    assert.match(patched, /^pluginManagement \{/m);
    assert.match(patched, /^include\(/m);
    assert.match(patched, /^    ":settings-plugin",$/m);
    assert.ok(patched.includes(MARKER));
  });

  test('accepts any version the template pins', () => {
    const next = SETTINGS.replace('version("1.0.0")', 'version("1.2.0")');
    assert.equal(removeToolchainResolverPlugin(next).includes(MARKER), true);
  });

  test('is idempotent, so a second install does not fail or duplicate the note', () => {
    const once = removeToolchainResolverPlugin(SETTINGS);
    const twice = removeToolchainResolverPlugin(once);

    assert.equal(twice, once);
    assert.equal(twice.split(MARKER).length - 1, 1);
  });

  test('refuses a file it does not recognise instead of skipping quietly', () => {
    const moved = SETTINGS.replace(
      'plugins { id("org.gradle.toolchains.foojay-resolver-convention").version("1.0.0") }\n',
      'plugins {\n  id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0"\n}\n',
    );

    assert.throws(() => removeToolchainResolverPlugin(moved), /no longer applies/);
  });
});
