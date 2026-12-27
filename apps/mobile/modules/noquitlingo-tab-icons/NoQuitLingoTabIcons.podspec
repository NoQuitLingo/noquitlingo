Pod::Spec.new do |s|
  s.name = 'NoQuitLingoTabIcons'
  s.version = '0.1.0'
  s.summary = 'Original navigation icon motion inside UIKit native tabs'
  s.description = 'Native image ownership and selection animation, without replacing the tab bar.'
  s.license = { :type => 'AGPL-3.0-only' }
  s.author = 'NoQuitLingo'
  s.homepage = 'https://github.com/NoQuitLingo/noquitlingo'
  s.source = { :git => 'https://github.com/NoQuitLingo/noquitlingo.git' }
  s.platforms = { :ios => '16.4' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'RNScreens'
  s.dependency 'RNSVG'
  s.source_files = 'ios/*.{h,m,swift}'
  s.public_header_files = 'ios/NoQuitLingoTabIconProvider.h'
  s.resource_bundles = { 'NoQuitLingoTabIcons' => ['assets/navigation-icon-motion.json'] }
  s.frameworks = 'UIKit', 'QuartzCore'
  s.swift_version = '5.0'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
