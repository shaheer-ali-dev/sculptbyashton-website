/**
 * PATH: androidManifestPlugin.js  (project ROOT — same level as app.json)
 *
 * REQUIRED for Health Connect permissions modal to work on Android 13 and below.
 * Android 14+ handles this automatically, but this is needed for older devices.
 */
const { withAndroidManifest } = require("@expo/config-plugins");

module.exports = function androidManifestPlugin(config) {
  return withAndroidManifest(config, async (config) => {
    const androidManifest = config.modResults.manifest;
    const mainActivity = androidManifest.application?.[0]?.activity?.[0];

    if (!mainActivity) return config;

    // Avoid adding duplicate intent filters if prebuild is run multiple times
    const intentFilters = mainActivity["intent-filter"] ?? [];
    const alreadyAdded = intentFilters.some((f) =>
      f.action?.some(
        (a) => a.$?.["android:name"] === "androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE"
      )
    );

    if (!alreadyAdded) {
      intentFilters.push({
        action: [
          {
            $: {
              "android:name": "androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE",
            },
          },
        ],
      });
      mainActivity["intent-filter"] = intentFilters;
    }

    return config;
  });
};