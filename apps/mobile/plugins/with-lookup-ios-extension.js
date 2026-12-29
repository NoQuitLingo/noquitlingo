const fs = require("node:fs/promises");
const path = require("node:path");
const plist = require("@expo/plist").default;
const {
  IOSConfig,
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} = require("@expo/config-plugins");
const writeResources = require("./lookup-ios-resources");
const TARGET = "NoQuitLingoLookup";
const unquote = (value) => String(value ?? "").replace(/^"|"$/g, "");
const UI_SOURCES = [
  "LookupViewController.swift",
  "LookupDictionarySession.swift",
  "LookupDictionaryPages.swift",
  "LookupStructuredEntry.swift",
  "LookupExplanation.swift",
  "LookupNetwork.swift",
  "LookupAppearance.swift",
  "LookupAccessProbeViewController.swift",
];
const CORE_SOURCES = [
  "DictionaryCatalog.swift",
  "DictionaryFileAccess.swift",
  "DictionaryReadEngine.swift",
  "DictionaryPublisherView.swift",
  "DictionarySupport.swift",
  "DictionaryPresentationPolicy.swift",
  "DictionarySharedGeneration.swift",
  "LookupSharedState.swift",
  "LookupInputPolicy.swift",
];
const RESOURCES = [
  "lookup-defaults.json",
  "Inter_400Regular.ttf",
  "Inter_700Bold.ttf",
];
// Both targets use fstat for files in the app or App Group container (C617.1)
// and dictionaries in folders the user chose in the document picker (3B52.1).
const lookupPrivacy = {
  NSPrivacyAccessedAPITypes: [
    {
      NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp",
      NSPrivacyAccessedAPITypeReasons: ["C617.1", "3B52.1"],
    },
  ],
};
const RUST = "../modules/local-dictionaries/build/MdictReader.xcframework";
const NOTICES = "../modules/local-dictionaries/build/THIRD_PARTY_NOTICES.md";

module.exports = (config) => {
  const owner = config.ios?.bundleIdentifier;
  if (!owner)
    throw new Error(
      "Lookup extension requires the effective iOS bundle identifier",
    );
  const bundleIdentifier = `${owner}.lookup`;
  const group = `group.${bundleIdentifier}`;
  const entitlements = { "com.apple.security.application-groups": [group] };

  // EAS provisions the extension before prebuild creates its native target.
  const extra = (config.extra ??= {});
  const eas = (extra.eas ??= {});
  const build = (eas.build ??= {});
  const experimental = (build.experimental ??= {});
  const ios = (experimental.ios ??= {});
  ios.appExtensions = [
    ...(ios.appExtensions ?? []).filter((ext) => ext.targetName !== TARGET),
    { targetName: TARGET, bundleIdentifier, entitlements },
  ];

  config.ios.privacyManifests = IOSConfig.PrivacyInfo.mergePrivacyInfo(
    config.ios.privacyManifests ?? {},
    lookupPrivacy,
  );
  const probe = config.extra?.standaloneLookupFeasibility === true;
  config = withInfoPlist(config, (mod) => {
    mod.modResults.NoQuitLingoStandaloneLookupProbe = probe;
    mod.modResults.NoQuitLingoStandaloneLookupAppGroup = group;
    return mod;
  });
  config = withEntitlementsPlist(config, (mod) => {
    mod.modResults["com.apple.security.application-groups"] = [
      ...new Set([
        ...(mod.modResults["com.apple.security.application-groups"] ?? []),
        group,
      ]),
    ];
    return mod;
  });
  config = withDangerousMod(config, [
    "ios",
    async (mod) => {
      const root = mod.modRequest.projectRoot;
      const directory = path.join(mod.modRequest.platformProjectRoot, TARGET);
      await fs.mkdir(path.join(directory, "Core"), { recursive: true });
      for (const file of UI_SOURCES)
        await fs.copyFile(
          path.join(root, "modules/standalone-lookup/ios-extension", file),
          path.join(directory, file),
        );
      for (const file of CORE_SOURCES)
        await fs.copyFile(
          path.join(root, "modules/local-dictionaries/ios/Core", file),
          path.join(directory, "Core", file),
        );
      await fs.writeFile(
        path.join(directory, "MdictReader-Bridging.h"),
        '#include "MdictReader.h"\n',
      );
      await writeResources(root, directory);
      await fs.writeFile(
        path.join(directory, "PrivacyInfo.xcprivacy"),
        plist.build(lookupPrivacy),
      );
      await fs.writeFile(
        path.join(directory, `${TARGET}.entitlements`),
        plist.build(entitlements),
      );
      await fs.writeFile(
        path.join(directory, `${TARGET}-Info.plist`),
        plist.build({
          CFBundleDisplayName: config.name,
          CFBundleExecutable: "$(EXECUTABLE_NAME)",
          CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
          CFBundleInfoDictionaryVersion: "6.0",
          CFBundleName: "$(PRODUCT_NAME)",
          CFBundlePackageType: "XPC!",
          CFBundleShortVersionString: "$(MARKETING_VERSION)",
          CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
          CFBundleAllowMixedLocalizations: true,
          CFBundleLocalizations: [
            "en",
            "zh-Hans",
            "zh-Hant",
            "ja",
            "ko",
            "es-419",
            "pt-BR",
            "fr",
            "de",
            "ru",
            "ar",
            "hi",
            "id",
            "vi",
            "th",
          ],
          NoQuitLingoStandaloneLookupAppGroup: group,
          NoQuitLingoContainingBundleIdentifier: owner,
          NoQuitLingoLinkedDictionariesEnabled:
            config.extra?.linkedDictionariesEnabled !== false,
          NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
          NSExtension: {
            NSExtensionPointIdentifier: "com.apple.share-services",
            NSExtensionPrincipalClass: `$(PRODUCT_MODULE_NAME).${probe ? "LookupAccessProbeViewController" : "LookupViewController"}`,
            NSExtensionAttributes: {
              NSExtensionActivationRule: {
                NSExtensionActivationSupportsText: true,
              },
            },
          },
        }),
      );
      return mod;
    },
  ]);
  return withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    const targets = project.pbxNativeTargetSection();
    const mainEntry = Object.entries(targets).find(
      ([id, target]) =>
        !id.endsWith("_comment") &&
        unquote(target.productType) === "com.apple.product-type.application",
    );
    if (!mainEntry)
      throw new Error("Lookup extension requires a containing app target");
    const [mainId, main] = mainEntry;
    let targetId = Object.entries(targets).find(
      ([id, target]) =>
        !id.endsWith("_comment") && unquote(target.name) === TARGET,
    )?.[0];
    if (!targetId) {
      targetId = project.addTarget(
        TARGET,
        "app_extension",
        TARGET,
        bundleIdentifier,
      ).uuid;
      for (const [type, name] of [
        ["PBXSourcesBuildPhase", "Sources"],
        ["PBXFrameworksBuildPhase", "Frameworks"],
        ["PBXResourcesBuildPhase", "Resources"],
      ])
        project.addBuildPhase([], type, name, targetId);
    }
    let groupId = Object.entries(project.hash.project.objects.PBXGroup).find(
      ([id, item]) => !id.endsWith("_comment") && unquote(item.path) === TARGET,
    )?.[0];
    if (!groupId) {
      const added = project.addPbxGroup([], TARGET, TARGET);
      groupId = added.uuid;
      project.addToPbxGroup(
        { fileRef: groupId, basename: TARGET },
        project.getFirstProject().firstProject.mainGroup,
      );
    }
    for (const file of [
      ...UI_SOURCES,
      ...CORE_SOURCES.map((file) => `Core/${file}`),
    ]) {
      if (!project.hasFile(file))
        project.addSourceFile(file, { target: targetId }, groupId);
    }
    for (const file of RESOURCES)
      if (!project.hasFile(file))
        project.addResourceFile(file, { target: targetId }, groupId);
    // The app has a manifest with the same basename. Check for duplicates
    // within the extension group, not across the entire Xcode project.
    IOSConfig.XcodeUtils.addResourceFileToGroup({
      filepath: "PrivacyInfo.xcprivacy",
      groupName: TARGET,
      isBuildFile: true,
      project,
      targetUuid: targetId,
    });
    // The existing podspec builds both static Rust XCFramework slices before
    // Xcode runs. Link the SDK-selected archive below, not a PBX XCFramework
    // build file: ProcessXCFramework otherwise publishes a second MdictReader
    // module into the shared products/include, conflicting with the app pod's
    // isolated XCFrameworkIntermediates headers. Nothing is embedded/copied.
    if (!project.hasFile(NOTICES))
      project.addResourceFile(NOTICES, { target: targetId });
    const target = project.pbxNativeTargetSection()[targetId];
    const objects = project.hash.project.objects;
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};
    if (
      !main.dependencies.some(
        (item) => objects.PBXTargetDependency[item.value]?.target === targetId,
      )
    )
      project.addTargetDependency(mainId, [targetId]);
    const lists = project.pbxXCConfigurationList(),
      configurations = project.pbxXCBuildConfigurationSection();
    const mainSettings =
      configurations[
        lists[main.buildConfigurationList].buildConfigurations[0].value
      ].buildSettings;
    for (const item of lists[target.buildConfigurationList]
      .buildConfigurations) {
      Object.assign(configurations[item.value].buildSettings, {
        APPLICATION_EXTENSION_API_ONLY: "YES",
        CLANG_ENABLE_MODULES: "YES",
        CODE_SIGN_STYLE: "Automatic",
        CODE_SIGN_ENTITLEMENTS: `"${TARGET}/${TARGET}.entitlements"`,
        CURRENT_PROJECT_VERSION:
          mainSettings.CURRENT_PROJECT_VERSION ??
          config.ios?.buildNumber ??
          "1",
        MARKETING_VERSION:
          config.version ?? mainSettings.MARKETING_VERSION ?? "1.0.0",
        IPHONEOS_DEPLOYMENT_TARGET: "18.4",
        PRODUCT_BUNDLE_IDENTIFIER: `"${bundleIdentifier}"`,
        PRODUCT_NAME: `"${TARGET}"`,
        SKIP_INSTALL: "YES",
        SWIFT_VERSION: "5.0",
        TARGETED_DEVICE_FAMILY: '"1,2"',
        SWIFT_OBJC_BRIDGING_HEADER: `"${TARGET}/MdictReader-Bridging.h"`,
        HEADER_SEARCH_PATHS: [
          '"$(inherited)"',
          '"$(SRCROOT)/../modules/local-dictionaries/build/include"',
        ],
        '"LIBRARY_SEARCH_PATHS[sdk=iphoneos*]"': [
          '"$(inherited)"',
          `"$(SRCROOT)/${RUST}/ios-arm64"`,
        ],
        '"LIBRARY_SEARCH_PATHS[sdk=iphonesimulator*]"': [
          '"$(inherited)"',
          `"$(SRCROOT)/${RUST}/ios-arm64-simulator"`,
        ],
        OTHER_LDFLAGS: [
          '"$(inherited)"',
          '"-lnoquitlingo_mdict_reader"',
          '"-lc++"',
          '"-lz"',
          '"-lresolv"',
          '"-liconv"',
        ],
      });
      if (mainSettings.DEVELOPMENT_TEAM)
        configurations[item.value].buildSettings.DEVELOPMENT_TEAM =
          mainSettings.DEVELOPMENT_TEAM;
    }
    return mod;
  });
};
