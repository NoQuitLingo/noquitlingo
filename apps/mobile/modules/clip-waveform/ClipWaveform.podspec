Pod::Spec.new do |s|
  s.name = 'ClipWaveform'
  s.version = '0.1.0'
  s.summary = 'Read a bounded amplitude envelope from retained clip audio'
  s.license = { :type => 'AGPL-3.0-only' }
  s.author = 'LumoraLingo'
  s.homepage = 'https://github.com/ahggg/lumoralingo'
  s.source = { :git => 'https://github.com/ahggg/lumoralingo.git' }
  s.platforms = { :ios => '16.4' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVFoundation'
  s.source_files = 'ios/*.swift'
  s.swift_version = '5.0'
end
