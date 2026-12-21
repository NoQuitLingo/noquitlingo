Pod::Spec.new do |s|
  s.name = 'LumoraAssistantAudio'
  s.version = '0.1.0'
  s.summary = 'Full-duplex voice processing for live Assistant calls'
  s.license = { :type => 'AGPL-3.0-only' }
  s.author = 'LumoraLingo'
  s.homepage = 'https://github.com/ahggg/lumoralingo'
  s.source = { :git => 'https://github.com/ahggg/lumoralingo.git' }
  s.platforms = { :ios => '16.4' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVFoundation', 'Accelerate'
  s.source_files = 'ios/*.{swift,h,m}'
  s.swift_version = '5.0'
end
