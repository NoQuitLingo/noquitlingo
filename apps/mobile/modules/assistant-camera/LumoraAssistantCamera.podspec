Pod::Spec.new do |s|
  s.name = 'LumoraAssistantCamera'
  s.version = '0.1.0'
  s.summary = 'On-demand live camera frames for Assistant calls'
  s.license = { :type => 'AGPL-3.0-only' }
  s.author = 'LumoraLingo'
  s.homepage = 'https://github.com/ahggg/lumoralingo'
  s.source = { :git => 'https://github.com/ahggg/lumoralingo.git' }
  s.platforms = { :ios => '16.4' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVFoundation', 'CoreImage'
  s.source_files = 'ios/*.swift'
  s.swift_version = '5.0'
end
