# Local pods do not execute prepare_command. Generate the source-hashed artifact
# here, before CocoaPods resolves vendored framework slices. Keep the podspec at
# module root: CocoaPods file globs do not include artifacts outside that root.
build_script = File.expand_path('scripts/build_native_ios.py', __dir__)
unless system('python3', build_script)
  raise 'LocalDictionaries: Apple Rust build failed. Install Rust 1.98.1 and aarch64-apple-ios/aarch64-apple-ios-sim targets.'
end

Pod::Spec.new do |s|
  s.name = 'LocalDictionaries'
  s.version = '0.1.0'
  s.summary = 'Read-only linked MDict dictionaries for Expo'
  s.description = 'Device-only dictionaries with security-scoped Files access and bounded native rendering.'
  s.license = { :type => 'AGPL-3.0-only' }
  s.author = 'NoQuitLingo'
  s.homepage = 'https://github.com/NoQuitLingo/noquitlingo'
  s.platforms = { :ios => '16.4' }
  s.source = { :git => 'https://github.com/NoQuitLingo/noquitlingo.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = 'ios/*.swift', 'ios/Core/*.swift', 'build/include/MdictReader.h'
  s.public_header_files = 'build/include/MdictReader.h'
  s.swift_version = '5.0'
  s.vendored_frameworks = 'build/MdictReader.xcframework'
  s.resource_bundles = { 'LocalDictionaryNotices' => ['build/THIRD_PARTY_NOTICES.md'] }
  s.frameworks = 'WebKit', 'AVFoundation', 'ImageIO', 'UniformTypeIdentifiers', 'Security'
  s.libraries = 'c++', 'z', 'resolv', 'iconv'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.test_spec 'Tests' do |test|
    test.source_files = 'ios/Tests/*.swift'
    test.resources = 'build/test-fixtures/*'
    test.requires_app_host = true
  end
end
