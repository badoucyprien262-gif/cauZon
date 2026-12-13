const { getDefaultConfig } = require('expo/metro-config');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Résolution forcée de tslib vers tslib.es6.js (contourne tslib/modules/index.js
// qui provoque "Cannot destructure property '__extends' of 'n.default' as it is undefined"
// avec pdf-lib sous Metro Web / package exports).
let tslibEs6Path = null;
try {
  tslibEs6Path = require.resolve('tslib/tslib.es6.js');
  config.resolver.extraNodeModules = {
    ...config.resolver.extraNodeModules,
    tslib: tslibEs6Path,
  };
} catch (_) {}

const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (
    tslibEs6Path &&
    (moduleName === 'tslib' ||
      moduleName === 'tslib/modules/index.js' ||
      moduleName === 'tslib/tslib.es6.mjs')
  ) {
    return {
      filePath: tslibEs6Path,
      type: 'sourceFile',
    };
  }
  if (typeof defaultResolveRequest === 'function') {
    return defaultResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
