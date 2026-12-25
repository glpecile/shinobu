const MARKER = 'shinobu: unused runtime dependencies';

const EXCLUDES = `
// ${MARKER}
configurations.configureEach {
    if (name.endsWith('RuntimeClasspath')) {
        exclude group: 'androidx.media3'
        exclude group: 'com.google.firebase'
    }
}
`;

function withTrimmedAndroidDeps(config) {
  return require('expo/config-plugins').withAppBuildGradle(config, (buildGradleConfig) => {
    if (!buildGradleConfig.modResults.contents.includes(MARKER)) {
      buildGradleConfig.modResults.contents += EXCLUDES;
    }
    return buildGradleConfig;
  });
}

module.exports = withTrimmedAndroidDeps;
