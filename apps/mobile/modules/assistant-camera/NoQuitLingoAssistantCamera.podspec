Pod::Spec.new do |s|
  s.name = 'NoQuitLingoAssistantCamera'
  s.version = '0.1.0'
  s.summary = 'On-demand live camera frames for Assistant calls'
  s.license = { :type => 'AGPL-3.0-only' }
  s.author = 'NoQuitLingo'
  s.homepage = 'https://github.com/NoQuitLingo/noquitlingo'
  s.source = { :git => 'https://github.com/NoQuitLingo/noquitlingo.git' }
  s.platforms = { :ios => '16.4' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVFoundation', 'CoreImage'
  s.source_files = 'ios/*.swift'
  s.swift_version = '5.0'
end
