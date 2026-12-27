Pod::Spec.new do |s|
  s.name = 'ReadingEndAnchor'
  s.version = '0.1.0'
  s.summary = 'Keep the end of a reading section in view during iOS reflow'
  s.license = { :type => 'AGPL-3.0-only' }
  s.author = 'NoQuitLingo'
  s.homepage = 'https://github.com/NoQuitLingo/noquitlingo'
  s.source = { :git => 'https://github.com/NoQuitLingo/noquitlingo.git' }
  s.platforms = { :ios => '16.4' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = 'ios/*.swift'
  s.swift_version = '5.0'
end
