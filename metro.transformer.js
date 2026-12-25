const path = require('node:path');

const uniwindTransformer = require(
  path.join(path.dirname(require.resolve('uniwind/metro')), 'transformer.cjs'),
);

/** Packages whose ES exports compile to plain properties instead of one getter function each. */
const PLAIN_EXPORTS = /(^|[\\/])node_modules[\\/](effect|culori|@tanstack[\\/]query-core)[\\/]/;
const REASSIGNABLE_EXPORT = /^export (let|var) /m;

module.exports = {
  ...uniwindTransformer,
  transform(config, projectRoot, filename, data, options) {
    const plain = PLAIN_EXPORTS.test(filename) && !REASSIGNABLE_EXPORT.test(data.toString());
    const customTransformOptions = plain
      ? { ...options.customTransformOptions, liveBindings: 'false' }
      : options.customTransformOptions;
    return uniwindTransformer.transform(config, projectRoot, filename, data, {
      ...options,
      customTransformOptions,
    });
  },
};
