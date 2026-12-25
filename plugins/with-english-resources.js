const ANDROID_RESOURCES = /androidResources\s*\{/;
const LOCALE_FILTERS = "localeFilters += ['en']";

function withEnglishResources(config) {
  return require('expo/config-plugins').withAppBuildGradle(config, (buildGradleConfig) => {
    const { contents } = buildGradleConfig.modResults;

    if (!contents.includes(LOCALE_FILTERS)) {
      if (!ANDROID_RESOURCES.test(contents)) {
        throw new Error(
          'with-english-resources: could not find an androidResources block in app/build.gradle',
        );
      }
      buildGradleConfig.modResults.contents = contents.replace(
        ANDROID_RESOURCES,
        (match) => `${match}\n        ${LOCALE_FILTERS}`,
      );
    }

    return buildGradleConfig;
  });
}

module.exports = withEnglishResources;
