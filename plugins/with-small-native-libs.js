const MARKER = 'android-native-size/size.cmake';
const ROOT_PLUGINS = 'apply plugin: "expo-root-project"';

const GRADLE_BLOCK = `subprojects {
  ['com.android.application', 'com.android.library'].each { id ->
    pluginManager.withPlugin(id) {
      android.defaultConfig.externalNativeBuild.cmake {
        arguments "-DCMAKE_PROJECT_INCLUDE=\${rootDir.parent}/plugins/${MARKER}"
      }
    }
  }
}

`;

/**
 * Adds the compiler and linker flags in `android-native-size` to every CMake build.
 * The block goes above the root plugins, which configure `:app` when they apply.
 */
function withSmallNativeLibs(config) {
  return require('expo/config-plugins').withProjectBuildGradle(config, (buildGradleConfig) => {
    const { contents } = buildGradleConfig.modResults;
    if (!contents.includes(MARKER)) {
      if (!contents.includes(ROOT_PLUGINS)) {
        throw new Error(
          'with-small-native-libs: could not find the expo-root-project plugin in build.gradle',
        );
      }
      buildGradleConfig.modResults.contents = contents.replace(
        ROOT_PLUGINS,
        () => GRADLE_BLOCK + ROOT_PLUGINS,
      );
    }
    return buildGradleConfig;
  });
}

module.exports = withSmallNativeLibs;
